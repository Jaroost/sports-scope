import { ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { sunStore } from './sunStore'
import { fetchClosures, matchClosures } from '../roadClosures'
import type { ClosureHit } from '../roadClosures'
import { fetchTrailClosures } from '../trailClosures'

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
      const sport = routeStore.sport.value
      const [seasonal, temporary] = await Promise.all([
        fetchClosures(geom, abort.signal), fetchTrailClosures(geom, sport, abort.signal),
      ])
      if (abort.signal.aborted) return
      // Une source en panne n'efface pas ce que dit l'autre, mais se signale.
      this.unavailable.value = !seasonal || !temporary
      if (!seasonal && !temporary) return
      this.hits.value = matchClosures(geom, [...(seasonal ?? []), ...(temporary ?? [])], sunStore.departure.value, sport)
    } catch (e: any) {
      if (e?.name !== 'AbortError') this.unavailable.value = true
    }
  }
}

export const closureStore = new ClosureStore()
