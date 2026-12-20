// Suivi des itinéraires à skis de swisstopo : le réseau autour des deux points est servi par
// Rails (`/api/ski_network`, importé par poi-sync) et parcouru dans le navigateur avec le
// graphe de swissPaths.ts. Les sens de montée / descente ne sont que recommandés : les
// prendre à rebours allonge le trajet sans l'interdire.
import { Graph } from './swissPaths'
import type { Fork } from './swissPaths'
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'

// Marge autour des deux points : un itinéraire contourne souvent un relief.
const MIN_MARGIN_M = 1500
// Distance maximale entre un point d'étape et l'itinéraire auquel on le raccroche.
const MAX_SNAP_M = 150
const AGAINST_PENALTY = 1.5
// Au-delà, l'API refuse (SkiNetworkController::MAX_SPAN_DEG) : le tronçon reste droit.
const MAX_SPAN_DEG = 1

type Segment = [direction: number, coords: LngLat[]]

/**
 * Tracé de `from` à `to` (extrémités comprises) le long du réseau à skis, ou null si le
 * réseau ne les relie pas. Rejette si le réseau ne peut pas être chargé.
 */
export async function followSkiPath(
  from: LngLat,
  to: LngLat,
  signal?: AbortSignal,
  kind: 'ski' | 'snowshoe' | 'nordic' = 'ski',
): Promise<{ path: LngLat[]; forks: Fork[] } | null> {
  const mPerLat = 111_320
  const mPerLng = mPerLat * Math.cos((from[1] * Math.PI) / 180)
  const local = (p: LngLat): [number, number] => [(p[0] - from[0]) * mPerLng, (p[1] - from[1]) * mPerLat]
  const geo = (p: [number, number]): LngLat => [from[0] + p[0] / mPerLng, from[1] + p[1] / mPerLat]

  const margin = Math.max(MIN_MARGIN_M, haversine(from, to) / 2)
  const south = Math.min(from[1], to[1]) - margin / mPerLat
  const north = Math.max(from[1], to[1]) + margin / mPerLat
  const west = Math.min(from[0], to[0]) - margin / mPerLng
  const east = Math.max(from[0], to[0]) + margin / mPerLng
  if (north - south > MAX_SPAN_DEG || east - west > MAX_SPAN_DEG) return null

  const res = await fetch(`/api/ski_network?kind=${kind}&bbox=${[south, west, north, east].map((v) => v.toFixed(5)).join(',')}`, {
    headers: { Accept: 'application/json' },
    signal,
  })
  if (!res.ok) throw new Error(`ski network HTTP ${res.status}`)
  const { segments } = (await res.json()) as { segments: Segment[] }

  const graph = new Graph()
  for (const [direction, coords] of segments) {
    // La ligne va de la vallée vers le sommet ; 1x = montée, 2x = descente.
    const up = direction === 1 || direction === 10
    const down = direction === 2 || direction === 20
    for (let i = 1; i < coords.length; i++) {
      graph.edge(
        graph.node(local(coords[i - 1])),
        graph.node(local(coords[i])),
        down ? AGAINST_PENALTY : 1,
        up ? AGAINST_PENALTY : 1,
      )
    }
  }
  graph.joinDeadEnds()

  const snap = (p: LngLat): number | null => {
    const hit = graph.nearest(local(p), MAX_SNAP_M)
    return hit ? graph.split(hit.edge, hit.point) : null
  }
  const start = snap(from)
  const end = snap(to)
  if (start === null || end === null) return null
  const path = graph.shortest(start, end)
  if (!path) return null
  return {
    path: [from, ...path.map((n) => geo(graph.nodes[n])), to],
    forks: graph.forks(path).map((f) => [...geo(f.point), ...f.bearings]),
  }
}
