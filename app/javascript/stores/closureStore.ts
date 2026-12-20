import { ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { sunStore } from './sunStore'
import { fetchClosures, matchClosures } from '../roadClosures'
import type { ClosureHit } from '../roadClosures'

// Fermetures saisonnières rencontrées par le tracé du créateur à la date de départ choisie
// (cf. roadClosures.ts), pour la carte de statistiques, la carte et le graphique d'altitude.

const DEBOUNCE_MS = 800

class ClosureStore {
  // null tant que rien n'est calculé pour le tracé courant : on ne dit pas « aucune fermeture »
  // d'un tracé qu'on n'a pas encore regardé.
  readonly hits = shallowRef<ClosureHit[] | null>(null)
  readonly unavailable = ref(false)

  private timer: ReturnType<typeof setTimeout> | null = null
  private abort: AbortController | null = null

  constructor() {
    watch(
      [routeStore.geometry, sunStore.departure, routeStore.sport],
      () => {
        this.hits.value = null
        if (this.timer) clearTimeout(this.timer)
        this.abort?.abort()
        this.unavailable.value = false
        if (routeStore.geometry.value.length < 2) return
        this.timer = setTimeout(() => this.compute(), DEBOUNCE_MS)
      },
    )
  }

  private async compute() {
    const abort = (this.abort = new AbortController())
    const geom = routeStore.geometry.value
    try {
      const closures = await fetchClosures(geom, abort.signal)
      if (abort.signal.aborted) return
      if (!closures) { this.unavailable.value = true; return }
      this.hits.value = matchClosures(geom, closures, sunStore.departure.value, routeStore.sport.value)
    } catch (e: any) {
      if (e?.name !== 'AbortError') this.unavailable.value = true
    }
  }
}

export const closureStore = new ClosureStore()
