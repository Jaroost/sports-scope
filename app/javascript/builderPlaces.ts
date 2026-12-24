import { toRaw } from 'vue'
import { routeStore } from './stores/routeStore'
import { placesStore } from './stores/placesStore'
import { POI_CATEGORIES, isPointType } from './poiCategories'
import { SUPPLY_CATEGORY_KEYS } from './resupply'
import { geometrySignature } from './routeHelpers'
import { haversine, buildDistancesM, buildVertexGrid } from './routeHelpers'

// Recherche des lieux le long du tracé.
// ─── Places fetch ─────────────────────────────────────────────────────────────

export async function fetchImportantPlaces() {
  const token = ++placesStore.token
  // Tableau brut, pas le proxy réactif : la boucle de proximité plus bas lit des milliers
  // de sommets par lieu, et chaque `geom[i][0]` à travers le proxy passe par un piège
  // `get` de Vue — plusieurs secondes de page figée sur un long tracé.
  const geom = toRaw(routeStore.geometry.value)
  if (geom.length < 2) { placesStore.isFetchingPlaces.value = false; return }

  // On ne recherche que les catégories cochées dans le profil — sauf les localités,
  // toujours interrogées : le nom par défaut d'un col (RouteBuilderStats, « lieu
  // d'arrivée ») en dépend même si l'utilisateur n'a pas activé cet affichage. Ce
  // réglage ne pilote alors plus que leur AFFICHAGE dans le panneau Lieux (cf.
  // placesStore.relevantPlaces/presentCategories/filteredPlaces), pas leur recherche.
  const types = POI_CATEGORIES.filter((c) => placesStore.search[c.key]).map((c) => c.key)
  if (!types.includes('localities')) types.push('localities')
  // Idem pour le ravitaillement (eau, commerces) : l'analyse des trous (supplyStore) en a
  // besoin même si l'affichage de ces catégories est coupé dans le profil.
  for (const key of SUPPLY_CATEGORY_KEYS) if (!types.includes(key)) types.push(key)
  placesStore.isFetchingPlaces.value = true
  placesStore.placesFetchFailed.value = false

  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity
  for (const [lng, lat] of geom) {
    if (lat < south) south = lat
    if (lat > north) north = lat
    if (lng < west) west = lng
    if (lng > east) east = lng
  }
  // La bbox doit englober le rayon de détection configurable, sinon les POI
  // au-delà de ~2 km ne seraient pas remontés par Overpass.
  const BUFFER = Math.max(0.02, (placesStore.placeRadiusM.value + 200) / 111000)
  south -= BUFFER; north += BUFFER; west -= BUFFER; east += BUFFER

  try {
    const res = await fetch(`/api/geocode/places?south=${south}&west=${west}&north=${north}&east=${east}&types=${types.join(',')}`)
    if (token !== placesStore.token) return
    if (!res.ok) { placesStore.placesFetchFailed.value = true; placesStore.isFetchingPlaces.value = false; return }

    const nodes = await res.json()
    if (token !== placesStore.token) return

    const distancesM = buildDistancesM(geom)
    const THRESHOLD_M = 2000
    const seen = new Set<string>()
    const results: any[] = []

    // POI ponctuels (eau, boulangeries, cimetières…) : filtrés par le rayon
    // configurable, marqueur posé sur le lieu. Localités : accrochées au point le
    // plus proche du tracé.
    const radiusM = placesStore.placeRadiusM.value
    // Sommet le plus proche par grille plutôt que par balayage du tracé entier : la bbox
    // d'un long tracé ramène des milliers de lieux, dont la plupart loin du tracé, et le
    // balayage coûtait lieux × sommets (~35 M d'itérations sur 250 km). La marge couvre
    // l'écart entre l'approximation plane de la grille et le haversine du seuil.
    const grid = buildVertexGrid(geom, Math.max(radiusM, THRESHOLD_M) * 1.05)
    for (const node of nodes) {
      const isPoi = isPointType(node.type)
      const seenKey = isPoi
        ? `${node.type}:${node.lat.toFixed(3)}:${node.lng.toFixed(3)}`
        : `${node.type ?? ''}:${node.name}`
      if (seen.has(seenKey)) continue
      const nearestIdx = grid.nearest(node.lng, node.lat)
      if (nearestIdx == null) continue
      const threshold = isPoi ? radiusM : THRESHOLD_M
      const dist = haversine(geom[nearestIdx], [node.lng, node.lat])
      if (dist > threshold) continue
      seen.add(seenKey)
      results.push({
        name: node.name,
        type: node.type,
        distanceM: distancesM[nearestIdx],
        distFromRouteM: isPoi ? dist : 0,
        lng: node.lng,
        lat: node.lat,
        markerLng: isPoi ? node.lng : geom[nearestIdx][0],
        markerLat: isPoi ? node.lat : geom[nearestIdx][1],
        openingHours: node.opening_hours ?? null,
      })
    }
    results.sort((a, b) => a.distanceM - b.distanceM)
    if (token !== placesStore.token) return
    placesStore.importantPlaces.value = results
    placesStore.loadedFor.value = geometrySignature(geom)
  } catch {
    if (token !== placesStore.token) return
    placesStore.placesFetchFailed.value = true
  }

  if (token !== placesStore.token) return
  placesStore.isFetchingPlaces.value = false
}
