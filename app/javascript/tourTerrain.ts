// Terrain sous la trace d'une sortie à ski de randonnée : pente et orientation du versant
// (lues sur les tuiles d'altitude, pas sur la trace) et soleil à l'heure du passage.
// Indicatif : le modèle de terrain (~30 m) lisse les ruptures et les couloirs étroits.
import { haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'
import { loadTerrainTiles, smoothElevationAt, tileKeyAt } from './terrainTiles'
import { computeSunExposure } from './sunExposure'
import type { SunState } from './sunExposure'
import type { TourLeg } from './tourReport'

const Z = 12
const SAMPLE_M = 40
const HALF_SPAN_M = 30
const M_PER_DEG = 111_320
/** En deçà, le versant n'a pas d'orientation qui compte. */
const ASPECT_MIN_SLOPE = 10

/** Bornes basses des tranches de pente (degrés). */
export const SLOPE_CLASSES = [0, 25, 30, 35, 40] as const
export const SLOPE_COLORS = ['#9ca3af', '#f5d000', '#f08c00', '#e03131', '#7b2cbf']
export const ASPECTS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const

export interface TerrainSample {
  idx: number
  dist: number            // m couverts par cet échantillon
  slope: number           // degrés
  aspect: number | null   // indice dans ASPECTS
  sun: SunState
}

export interface LegTerrain {
  maxSlope: number | null
  aspect: number | null   // orientation dominante
  sunPct: number | null   // part au soleil, de jour
}

export function slopeAspect(dzdx: number, dzdy: number): { slope: number; aspect: number | null } {
  const slope = (Math.atan(Math.hypot(dzdx, dzdy)) * 180) / Math.PI
  if (slope < ASPECT_MIN_SLOPE) return { slope, aspect: null }
  // Le versant regarde vers le bas : l'opposé du gradient.
  const bearing = ((Math.atan2(-dzdx, -dzdy) * 180) / Math.PI + 360) % 360
  return { slope, aspect: Math.round(bearing / 45) % 8 }
}

/** Un échantillon tous les SAMPLE_M le long du tracé (`latlng` au format Strava). */
export async function computeTerrain(
  latlng: [number, number][], time: number[], departure: Date | null,
): Promise<TerrainSample[]> {
  const coords: Coord[] = []
  const idx: number[] = []
  const dist: number[] = []
  let last: Coord | null = null
  for (let i = 0; i < latlng.length; i++) {
    const p = latlng[i]
    if (!p || p[0] == null || p[1] == null) continue
    const here: Coord = [p[1], p[0], 0]
    const d = last ? haversine(last, here) : 0
    if (last && d < SAMPLE_M) continue
    coords.push(here)
    idx.push(i)
    dist.push(d)
    last = here
  }
  if (coords.length < 2) return []

  const around = ([lng, lat]: Coord) => {
    const dLat = HALF_SPAN_M / M_PER_DEG
    const dLng = dLat / Math.cos((lat * Math.PI) / 180)
    return [[lng + dLng, lat], [lng - dLng, lat], [lng, lat + dLat], [lng, lat - dLat]] as const
  }
  const keys = new Set(coords.flatMap((c) => around(c).map(([lng, lat]) => tileKeyAt(Z, lng, lat))))
  const tiles = await loadTerrainTiles(keys)
  if (tiles.size < keys.size) throw new Error('terrain tiles unavailable')

  const sun = departure && time.length
    ? (await computeSunExposure(coords, departure, 1, idx.map((i) => time[i] ?? 0))).states
    : null

  return coords.map((c, k) => {
    const [e, w, n, s] = around(c).map(([lng, lat]) => smoothElevationAt(tiles, Z, lng, lat) as number)
    return {
      idx: idx[k], dist: dist[k], sun: sun?.[k] ?? 'unknown',
      ...slopeAspect((e - w) / (2 * HALF_SPAN_M), (n - s) / (2 * HALF_SPAN_M)),
    }
  })
}

const inLegs = (samples: TerrainSample[], legs: TourLeg[]) =>
  samples.filter((s) => legs.some((l) => s.idx > l.startIdx && s.idx <= l.endIdx))

/** Distance (m) par tranche de pente. */
export function slopeDistances(samples: TerrainSample[], legs: TourLeg[]): number[] {
  const out: number[] = SLOPE_CLASSES.map(() => 0)
  for (const s of inLegs(samples, legs)) {
    let k = SLOPE_CLASSES.length - 1
    while (s.slope < SLOPE_CLASSES[k]) k--
    out[k] += s.dist
  }
  return out
}

/** Distance (m) par orientation du versant. */
export function aspectDistances(samples: TerrainSample[], legs: TourLeg[]): number[] {
  const out: number[] = ASPECTS.map(() => 0)
  for (const s of inLegs(samples, legs)) if (s.aspect != null) out[s.aspect] += s.dist
  return out
}

export function legTerrain(samples: TerrainSample[], leg: TourLeg): LegTerrain {
  const mine = inLegs(samples, [leg])
  const aspects = aspectDistances(samples, [leg])
  const best = Math.max(...aspects)
  const lit = mine.filter((s) => s.sun !== 'unknown' && s.sun !== 'night')
  return {
    maxSlope: mine.length ? Math.round(Math.max(...mine.map((s) => s.slope))) : null,
    aspect: best > 0 ? aspects.indexOf(best) : null,
    sunPct: lit.length ? Math.round((lit.filter((s) => s.sun === 'sun').length / lit.length) * 100) : null,
  }
}
