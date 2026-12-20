import { computed, ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { routeLegs } from '../brouterLegs'
import { classifyEdges, comfortOf, shares } from '../surfaces'
import type { EdgeClass } from '../surfaces'

// Revêtements et types de voie du tracé du créateur, partagés entre les statistiques et la
// carte. Les tronçons sortent du cache de brouterLegs après un routage : pas de requête en
// plus, sauf à l'ouverture d'un itinéraire enregistré (dont le tracé n'a pas été recalculé).

const DEBOUNCE_MS = 300

class SurfaceStore {
  // Une classe par arête de routeStore.geometry ; null tant que rien n'est calculé pour le
  // tracé courant.
  readonly classes = shallowRef<EdgeClass[] | null>(null)

  // Bande au pied du profil d'altitude.
  readonly chartBand = ref(true)
  // Bande des types de voie (route, rue, piste cyclable, chemin, sentier), à côté de celle du revêtement.
  readonly wayBand = ref(false)

  readonly surfaceShares = computed(() => this.sharesOf((c) => c.surface))
  readonly wayShares = computed(() => this.sharesOf((c) => c.way))
  readonly comfort = computed(() => {
    const classes = this.classes.value
    const geom = routeStore.geometry.value
    return classes && classes.length === geom.length - 1 ? comfortOf(geom, classes) : null
  })

  private timer: ReturnType<typeof setTimeout> | null = null
  private abort: AbortController | null = null

  constructor() {
    watch(routeStore.geometry, (geom) => {
      this.classes.value = null
      if (this.timer) clearTimeout(this.timer)
      this.abort?.abort()
      if (geom.length < 2 || routeStore.waypoints.value.length < 2) return
      this.timer = setTimeout(() => this.compute(), DEBOUNCE_MS)
    })
  }

  private sharesOf<K extends string>(key: (c: EdgeClass) => K) {
    const classes = this.classes.value
    const geom = routeStore.geometry.value
    return classes && classes.length === geom.length - 1 ? shares(geom, classes, key) : []
  }

  private async compute() {
    const abort = (this.abort = new AbortController())
    const geom = routeStore.geometry.value
    try {
      const { ways } = await routeLegs(routeStore.waypoints.value, routeStore.profile.value, abort.signal)
      if (!abort.signal.aborted) this.classes.value = classifyEdges(geom, ways)
    } catch {
      // Tronçon non routable ou BRouter injoignable : le routage du tracé le signale déjà.
    }
  }
}

export const surfaceStore = new SurfaceStore()
