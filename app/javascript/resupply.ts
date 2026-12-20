// Trous de ravitaillement : les longs tronçons sans eau, sans commerce ni restauration à
// portée du tracé. Calculé sur les POI déjà ramenés pour le créateur (placesStore), donc
// sans requête de plus ; la portée est le rayon de détection des POI du profil.
import type { Sport } from './userPreferences'

/** Types de POI (champ `type` du serveur) qui comptent comme un ravitaillement. */
export const SUPPLY_TYPES: readonly string[] = ['water', 'food', 'bakery', 'supermarket', 'fuel']
/** Catégories correspondantes (`key` de poiCategories), pour forcer leur recherche. */
export const SUPPLY_CATEGORY_KEYS: readonly string[] = ['water', 'food', 'bakeries', 'supermarkets', 'fuel']

/** Distance (m) au-delà de laquelle on signale un trou, selon l'effort : on boit plus qu'on ne mange. */
const GAP_BY_SPORT: Record<Sport, number> = {
  cycling: 35_000,
  mtb: 25_000,
  hiking: 12_000,
  snowshoe: 10_000,
  nordic: 12_000,
  skitour: 10_000,
}

export function supplyGapThresholdM(sport: Sport): number {
  return GAP_BY_SPORT[sport] ?? 30_000
}

export interface SupplyStop { name: string; type: string; distanceM: number }

export interface SupplyGap {
  fromM: number
  toM: number
  lengthM: number
  /** Dernier ravitaillement avant le trou (null = le départ). */
  after: SupplyStop | null
  /** Premier ravitaillement après le trou (null = l'arrivée). */
  before: SupplyStop | null
}

export interface SupplyAnalysis {
  thresholdM: number
  stops: SupplyStop[]
  gaps: SupplyGap[]
  longest: SupplyGap | null
}

/**
 * `places` : POI avec leur distance le long du tracé. Départ et arrivée bornent les trous
 * (on part ravitaillé, et on est arrivé). Les ravitaillements très proches ne changent rien.
 */
export function analyseSupply(
  places: ReadonlyArray<{ name: string; type: string; distanceM: number }>,
  totalM: number,
  thresholdM: number,
): SupplyAnalysis {
  const stops = places
    .filter((p) => SUPPLY_TYPES.includes(p.type) && p.distanceM >= 0 && p.distanceM <= totalM)
    .map((p) => ({ name: p.name, type: p.type, distanceM: p.distanceM }))
    .sort((a, b) => a.distanceM - b.distanceM)
  const gaps: SupplyGap[] = []
  let prev: SupplyStop | null = null
  const push = (next: SupplyStop | null) => {
    const from = prev?.distanceM ?? 0
    const to = next?.distanceM ?? totalM
    if (to - from > thresholdM) gaps.push({ fromM: from, toM: to, lengthM: to - from, after: prev, before: next })
  }
  for (const s of stops) { push(s); prev = s }
  push(null)
  const longest = gaps.reduce<SupplyGap | null>((best, g) => (!best || g.lengthM > best.lengthM ? g : best), null)
  return { thresholdM, stops, gaps, longest }
}
