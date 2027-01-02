// Pente et orientation du terrain en un point, lues sur les tuiles de relief (bloc
// `tour_slope` de l'appli compagnon). Indicatif : le modèle a une résolution de quelques
// dizaines de mètres et lisse les ruptures de pente.
import { elevationAt, loadTerrainTiles, smoothElevationAt, tileKeyAt } from './terrainTiles'
import type { LngLat } from './routeHelpers'

const Z = 13
const STEP_M = 25
const M_PER_DEG = 111_320

export interface Slope {
  slopeDeg: number
  /** Direction vers laquelle la pente regarde (vers le bas), 0 = nord. */
  aspectDeg: number
  altitudeM: number
}

/** Les quatre points de mesure : est, ouest, nord, sud. */
export function slopeSamples([lng, lat]: LngLat): LngLat[] {
  const dLat = STEP_M / M_PER_DEG
  const dLng = dLat / Math.cos((lat * Math.PI) / 180)
  return [[lng + dLng, lat], [lng - dLng, lat], [lng, lat + dLat], [lng, lat - dLat]]
}

export function slopeFrom(east: number, west: number, north: number, south: number, altitudeM: number): Slope {
  const dx = (east - west) / (2 * STEP_M)
  const dy = (north - south) / (2 * STEP_M)
  return {
    slopeDeg: Math.round((Math.atan(Math.hypot(dx, dy)) * 180) / Math.PI),
    aspectDeg: Math.round(((Math.atan2(-dx, -dy) * 180) / Math.PI + 360) % 360),
    altitudeM: Math.round(altitudeM),
  }
}

export async function terrainSlope(here: LngLat): Promise<Slope | null> {
  const points = [here, ...slopeSamples(here)]
  const tiles = await loadTerrainTiles(new Set(points.map((p) => tileKeyAt(Z, p[0], p[1]))))
  const ele = points.map((p) => smoothElevationAt(tiles, Z, p[0], p[1]))
  if (ele.some((e) => e === null)) return null
  const [alt, e, w, n, s] = ele as number[]
  return slopeFrom(e, w, n, s, alt)
}

/** Altitudes de deux points, pour le D− restant d'une piste. */
export async function terrainDrop(from: LngLat, to: LngLat): Promise<number | null> {
  const tiles = await loadTerrainTiles(new Set([from, to].map((p) => tileKeyAt(Z, p[0], p[1]))))
  const a = elevationAt(tiles, Z, from[0], from[1])
  const b = elevationAt(tiles, Z, to[0], to[1])
  return a === null || b === null ? null : Math.max(0, Math.round(a - b))
}
