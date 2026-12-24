// Feuille de route : les points qui comptent le long d'un itinéraire, dans l'ordre, avec
// l'heure à laquelle on y passe. Calcul pur ; l'affichage est dans RouteRoadbookDialog.vue.
import { sunPosition } from './sunExposure'
import { computeGainLoss, haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'

export type RoadbookKind =
  'start' | 'finish' | 'climb' | 'summit' | 'supply' | 'gap' | 'closure' | 'locality' | 'sunrise' | 'sunset'

export interface RoadbookEvent {
  distM: number
  kind: RoadbookKind
  label: string
  detail?: string
}

export interface RoadbookRow extends RoadbookEvent {
  /** Secondes depuis le départ. */
  timeS: number
  /** Dénivelé positif cumulé (m). */
  gainM: number
  /** Index du sommet du tracé le plus proche le long du parcours. */
  idx: number
}

/** Ravitaillements de même type à moins de cette distance : un seul suffit sur la feuille. */
const SUPPLY_THIN_M = 2000
/** Hauteur du centre du soleil au lever et au coucher (réfraction comprise). */
const HORIZON_RAD = (-0.833 * Math.PI) / 180

export function cumulativeM(geom: Coord[]): number[] {
  const cum = [0]
  for (let i = 1; i < geom.length; i++) cum.push(cum[i - 1] + haversine(geom[i - 1], geom[i]))
  return cum
}

/** Premier sommet à la distance `distM` ou au-delà. */
function indexAt(cum: number[], distM: number): number {
  let lo = 0
  let hi = cum.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cum[mid] < distM) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** Levers et couchers du soleil rencontrés en route, à l'endroit où l'on est alors. */
export function sunEvents(
  geom: Coord[], cum: number[], times: number[], departure: Date,
): Array<{ distM: number; kind: 'sunrise' | 'sunset' }> {
  const out: Array<{ distM: number; kind: 'sunrise' | 'sunset' }> = []
  let up: boolean | null = null
  let last = -Infinity
  for (let i = 0; i < geom.length; i++) {
    // Un calcul par minute de route suffit.
    if (i !== geom.length - 1 && times[i] - last < 60) continue
    last = times[i]
    const at = new Date(departure.valueOf() + times[i] * 1000)
    const isUp = sunPosition(at, geom[i][0], geom[i][1]).altitude > HORIZON_RAD
    if (up != null && isUp !== up) out.push({ distM: cum[i], kind: isUp ? 'sunrise' : 'sunset' })
    up = isUp
  }
  return out
}

export function thinSupply<T extends { distM: number; type: string }>(stops: T[]): T[] {
  const lastByType = new Map<string, number>()
  return [...stops]
    .sort((a, b) => a.distM - b.distM)
    .filter((s) => {
      const prev = lastByType.get(s.type)
      if (prev != null && s.distM - prev < SUPPLY_THIN_M) return false
      lastByType.set(s.type, s.distM)
      return true
    })
}

/** Ordre des lignes au même endroit. */
const RANK: Record<RoadbookKind, number> = {
  start: 0, closure: 1, gap: 2, sunrise: 3, sunset: 3, locality: 4, supply: 5, climb: 6, summit: 7, finish: 8,
}

export function buildRoadbook(geom: Coord[], times: number[], events: RoadbookEvent[]): RoadbookRow[] {
  if (geom.length < 2 || times.length !== geom.length) return []
  const cum = cumulativeM(geom)
  const total = cum[cum.length - 1]
  return [...events]
    .map((e) => ({ ...e, distM: Math.min(total, Math.max(0, e.distM)) }))
    .sort((a, b) => a.distM - b.distM || RANK[a.kind] - RANK[b.kind])
    .map((e) => {
      const idx = indexAt(cum, e.distM)
      return { ...e, idx, timeS: times[idx], gainM: Math.round(computeGainLoss(geom.slice(0, idx + 1)).gain) }
    })
}
