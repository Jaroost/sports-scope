import { ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { csrfToken } from '../csrf'

// Tronçons du tracé du créateur jamais roulés (même règle que « Nouvelles routes » d'une
// activité), pour le mode de coloration « nouvelles routes ». Le calcul est côté serveur
// (historique du compte) ; ne tourne que lorsque le mode est actif.

const DEBOUNCE_MS = 700

class ExploredStore {
  readonly active = ref(false)
  readonly loading = ref(false)
  readonly unavailable = ref(false)
  // Un drapeau par arête de routeStore.geometry (1 = nouveau) ; null tant que périmé.
  readonly flags = shallowRef<number[] | null>(null)

  private timer: ReturnType<typeof setTimeout> | null = null
  private abort: AbortController | null = null

  constructor() {
    watch(
      [this.active, routeStore.geometry, routeStore.sport],
      ([active, geom]) => {
        this.flags.value = null
        if (this.timer) clearTimeout(this.timer)
        this.abort?.abort()
        this.unavailable.value = false
        if (!active || geom.length < 2) { this.loading.value = false; return }
        this.loading.value = true
        this.timer = setTimeout(() => this.recompute(), DEBOUNCE_MS)
      },
    )
  }

  private async recompute() {
    const abort = (this.abort = new AbortController())
    const geom = routeStore.geometry.value
    try {
      const res = await fetch('/api/explored_share/edges', {
        method: 'POST',
        signal: abort.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
        body: JSON.stringify({ sport: routeStore.sport.value, track: geom.map((c) => [c[0], c[1]]) }),
      })
      if (abort.signal.aborted) return
      if (!res.ok) { this.unavailable.value = true } else {
        const flags: number[] = (await res.json()).flags
        if (flags.length === geom.length - 1) this.flags.value = flags
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') this.unavailable.value = true
    }
    if (!abort.signal.aborted) this.loading.value = false
  }

  setActive(on: boolean) {
    this.active.value = on
  }
}

export const exploredStore = new ExploredStore()
