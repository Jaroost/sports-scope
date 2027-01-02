// La piste de ski alpin où l'on se trouve et ce qu'il en reste jusqu'en bas (bloc
// `ski_piste` de l'appli compagnon). Pur : les altitudes viennent de l'appelant.
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'

export interface PisteWay {
  difficulty: string
  name: string | null
  ref: string | null
  coords: LngLat[]
}

/** Au-delà, on n'est sur aucune piste. */
export const ON_PISTE_M = 40
/** Deux tronçons d'une même piste se raccordent à moins de cette distance. */
const JOINT_M = 30

export interface PisteMatch {
  way: PisteWay
  /** Distance restante jusqu'au bas de la piste (m). */
  distM: number
  /** Bas de la piste. */
  end: LngLat
}

function project(p: LngLat, a: LngLat, b: LngLat): { point: LngLat, distM: number } {
  const k = Math.cos((p[1] * Math.PI) / 180)
  const dx = (b[0] - a[0]) * k
  const dy = b[1] - a[1]
  const len = dx * dx + dy * dy
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * k * dx + (p[1] - a[1]) * dy) / len)) : 0
  const point: LngLat = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]
  return { point, distM: haversine(p, point) }
}

function lengthOf(coords: LngLat[]): number {
  let total = 0
  for (let i = 1; i < coords.length; i++) total += haversine(coords[i - 1], coords[i])
  return total
}

const sameName = (a: PisteWay, b: PisteWay) =>
  (a.name !== null || a.ref !== null) && a.name === b.name && a.ref === b.ref

/** OSM trace les pistes de descente dans le sens de la pente : le bas est au bout. */
export function matchPiste(here: LngLat, ways: PisteWay[]): PisteMatch | null {
  let best: { way: PisteWay, seg: number, point: LngLat, distM: number } | null = null
  for (const way of ways) {
    for (let i = 1; i < way.coords.length; i++) {
      const hit = project(here, way.coords[i - 1], way.coords[i])
      if (hit.distM <= ON_PISTE_M && (!best || hit.distM < best.distM)) best = { way, seg: i, ...hit }
    }
  }
  if (!best) return null

  let distM = lengthOf([best.point, ...best.way.coords.slice(best.seg)])
  let end = best.way.coords[best.way.coords.length - 1]
  const used = new Set([best.way])
  for (;;) {
    const next = ways.find((w) => !used.has(w) && sameName(w, best.way) && haversine(w.coords[0], end) <= JOINT_M)
    if (!next) break
    used.add(next)
    distM += lengthOf(next.coords)
    end = next.coords[next.coords.length - 1]
  }
  return { way: best.way, distM: Math.round(distM), end }
}
