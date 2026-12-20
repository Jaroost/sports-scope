import { computed } from 'vue'
import { routeStore } from './routeStore'
import { placesStore } from './placesStore'
import { analyseSupply, supplyGapThresholdM } from '../resupply'
import { haversine, geometrySignature } from '../routeHelpers'

// Trous de ravitaillement du tracé du créateur, partagés entre la carte de statistiques et
// le graphique d'altitude (bandeau d'alerte). null tant que les lieux ne sont pas là : un
// tracé dont la recherche a échoué ne doit pas passer pour « sans aucun trou ».
class SupplyStore {
  readonly analysis = computed(() => {
    const geom = routeStore.geometry.value
    if (geom.length < 2 || placesStore.isFetchingPlaces.value || placesStore.placesFetchFailed.value) return null
    if (placesStore.loadedFor.value !== geometrySignature(geom)) return null
    let total = 0
    for (let i = 1; i < geom.length; i++) total += haversine(geom[i - 1], geom[i])
    return analyseSupply(placesStore.importantPlaces.value, total, supplyGapThresholdM(routeStore.sport.value))
  })
}

export const supplyStore = new SupplyStore()
