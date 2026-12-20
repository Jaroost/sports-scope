import { ref, shallowRef } from 'vue'
import { routeStore } from './routeStore'

// Carte de chaleur de ses propres sorties (surcouche « Mes sorties » de la carte du créateur) :
// les cellules déjà roulées du sport courant, comptées par passage (/api/heatmap, côté serveur).
// Ne charge que l'emprise vue, et seulement quand la surcouche est active.

/** En dessous, l'emprise est trop large pour une carte lisible : on n'interroge pas. */
export const HEATMAP_MIN_ZOOM = 9
// Mêmes pas que TrackFingerprint (LAT_STEP / LNG_STEP).
const LAT_STEP = 0.00054
const LNG_STEP = 0.0008
const DEBOUNCE_MS = 400

export interface HeatPoint { lng: number; lat: number; n: number }

class HeatmapStore {
  readonly active = ref(false)
  readonly loading = ref(false)
  readonly unavailable = ref(false)
  /** Vrai quand la carte est trop dézoomée pour interroger. */
  readonly tooFar = ref(false)
  readonly points = shallowRef<HeatPoint[]>([])

  private timer: ReturnType<typeof setTimeout> | null = null
  private abort: AbortController | null = null
  private last = ''

  setActive(on: boolean) {
    this.active.value = on
    if (!on) {
      this.abort?.abort()
      if (this.timer) clearTimeout(this.timer)
      this.points.value = []
      this.last = ''
      this.unavailable.value = false
      this.tooFar.value = false
      this.loading.value = false
    }
  }

  /** À appeler à chaque fin de déplacement de la carte. */
  refresh(bounds: [number, number, number, number], zoom: number) {
    if (!this.active.value) return
    if (this.timer) clearTimeout(this.timer)
    this.tooFar.value = zoom < HEATMAP_MIN_ZOOM
    if (this.tooFar.value) { this.points.value = []; this.last = ''; return }
    this.timer = setTimeout(() => this.load(bounds), DEBOUNCE_MS)
  }

  /** Force un nouveau chargement (changement de sport). */
  invalidate() {
    this.last = ''
  }

  private async load([west, south, east, north]: [number, number, number, number]) {
    const bbox = [south, west, north, east].map((v) => v.toFixed(3)).join(',')
    const sport = routeStore.sport.value
    const key = `${sport}|${bbox}`
    if (key === this.last) return
    this.abort?.abort()
    const abort = (this.abort = new AbortController())
    this.loading.value = true
    this.unavailable.value = false
    try {
      const res = await fetch(`/api/heatmap?sport=${sport}&bbox=${bbox}`, {
        signal: abort.signal, headers: { Accept: 'application/json' }, credentials: 'same-origin',
      })
      if (abort.signal.aborted) return
      if (!res.ok) { this.unavailable.value = true; this.points.value = []; return }
      const { step, cells } = (await res.json()) as { step: number; cells: Array<[number, number, number]> }
      this.points.value = cells.map(([i, j, n]) => ({
        lat: (i + 0.5) * LAT_STEP * step,
        lng: (j + 0.5) * LNG_STEP * step,
        n,
      }))
      this.last = key
    } catch (e: any) {
      if (e?.name !== 'AbortError') this.unavailable.value = true
    }
    if (!abort.signal.aborted) this.loading.value = false
  }
}

export const heatmapStore = new HeatmapStore()
