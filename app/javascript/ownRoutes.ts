// « Mes itinéraires » du générateur de boucles : les itinéraires enregistrés qui répondent à
// la même demande (sport, départ, distance, direction).
import { haversine, simplifyTrack } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'
import { MAX_WAYPOINTS } from './stores/routeStore'

/** Distance maximale entre le départ demandé et le tracé. */
const NEAR_M = 2_000
const DISTANCE_TOLERANCE = 0.25
const MAX_OWN = 5

export interface OwnRoute {
  id: number
  name: string
  distanceM: number
  gainM: number
  /** Distance (m) du départ au point le plus proche du tracé. */
  awayM: number
}

interface Query {
  start: LngLat
  targetM: number
  targetGainM: number | null
  bearing: number | null
  sport: string
  /** Itinéraire en cours d'édition, à ne pas proposer. */
  excludeId: number | null
}

export async function findOwnRoutes(q: Query, signal: AbortSignal): Promise<OwnRoute[]> {
  let routes: any[]
  try {
    const res = await fetch('/api/routes?map=1', { signal, headers: { Accept: 'application/json' } })
    if (!res.ok) return []
    routes = (await res.json()).routes
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e
    return []
  }

  const scored: Array<OwnRoute & { score: number }> = []
  for (const r of routes) {
    const line: LngLat[] = r.map_polyline ?? []
    const distanceM = Number(r.distance_m) || 0
    const error = Math.abs(distanceM - q.targetM) / q.targetM
    if (r.id === q.excludeId || r.activity !== q.sport || line.length < 2 || error > DISTANCE_TOLERANCE) continue
    const awayM = line.reduce((min, p) => Math.min(min, haversine(q.start, p)), Infinity)
    if (awayM > NEAR_M) continue
    if (q.bearing != null) {
      // Le tracé doit s'étendre du côté demandé : cap du départ vers son barycentre.
      const lng = line.reduce((s, p) => s + p[0], 0) / line.length
      const lat = line.reduce((s, p) => s + p[1], 0) / line.length
      const heading = (Math.atan2((lng - q.start[0]) * Math.cos((lat * Math.PI) / 180), lat - q.start[1]) * 180) / Math.PI
      if (Math.abs(((heading - q.bearing + 540) % 360) - 180) > 67) continue
    }
    const gainM = Number(r.elevation_gain_m) || 0
    let score = error * 2 + awayM / NEAR_M
    if (q.targetGainM != null) score += Math.min(1, Math.abs(gainM - q.targetGainM) / Math.max(200, q.targetGainM))
    scored.push({ id: r.id, name: r.name, distanceM, gainM, awayM, score })
  }
  return scored.sort((a, b) => a.score - b.score).slice(0, MAX_OWN)
}

/** Points d'étape, tracé et profil d'un itinéraire enregistré, pour le poser dans le créateur. */
export async function loadOwnRoute(id: number): Promise<{
  waypoints: Array<{ lng: number; lat: number }>
  geometry: Coord[]
  profile: string
} | null> {
  const res = await fetch(`/api/routes/${id}`, { headers: { Accept: 'application/json' } })
  if (!res.ok) return null
  const { route } = await res.json()
  const geometry: Coord[] = route.geometry ?? []
  // Les points d'étape tels quels (points libres et chemins suivis compris) ; à défaut,
  // ils sont tirés du tracé.
  const waypoints = route.waypoints?.length > 1
    ? route.waypoints
    : simplifyTrack(geometry, 25, MAX_WAYPOINTS).map((c) => ({ lng: c[0], lat: c[1] }))
  return waypoints.length > 1 ? { waypoints, geometry, profile: route.profile } : null
}
