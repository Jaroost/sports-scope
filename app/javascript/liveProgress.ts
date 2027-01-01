// Avancement sur l'itinéraire d'un partage de position en direct (page publique) et tracé
// envoyé au serveur pour son profil d'altitude. Pur, sans Vue.

import { buildDistancesM, closestOnSegment, haversine, simplifyIndices } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'

/** Au-delà, on n'est plus sur l'itinéraire : l'avancement garde sa dernière valeur. */
const OFF_ROUTE_M = 100
/** Deux passages à moins de cet écart latéral du meilleur sont départagés par l'avancement. */
const SAME_PLACE_M = 30

// Tracé partagé : la simplification en plan garde les virages mais réduit une ligne droite à
// ses deux bouts, relief compris. On y ajoute un point au moins tous les `step` mètres.
export function routeForShare(coords: readonly (readonly (number | null)[])[]): number[][] {
  const geom = coords as unknown as Coord[]
  if (geom.length === 0) return []
  const cum = buildDistancesM(geom)
  const step = Math.max(50, cum[cum.length - 1] / 900)
  const keep = new Set(simplifyIndices(geom, 8, 2000))
  let last = 0
  for (let i = 1; i < geom.length; i++) {
    // Le point AVANT de dépasser le pas, pour ne pas laisser de trou plus long que lui.
    if (cum[i] - cum[last] > step) { last = Math.max(i - 1, last + 1); keep.add(last) }
  }
  return [...keep].sort((a, b) => a - b).map((i) => {
    const [lng, lat, ele] = geom[i]
    return ele == null ? [lng, lat] : [lng, lat, Math.round(ele * 10) / 10]
  })
}

export interface Progress {
  doneM: number
  /** Dernière position traitée. */
  last: LngLat | null
  /** Distance parcourue depuis le dernier rattachement au tracé. */
  movedM: number
  started: boolean
}

export const NO_PROGRESS: Progress = { doneM: 0, last: null, movedM: 0, started: false }

// Une position de plus. Sur une boucle ou un aller-retour, plusieurs passages du tracé sont au
// même endroit : on retient le plus proche de « avancement précédent + chemin fait depuis ».
// Tant qu'on n'a jamais été sur le tracé, on vise son début.
export function advanceProgress(state: Progress, pos: LngLat, geometry: Coord[], cumDistM: number[]): Progress {
  const movedM = state.movedM + (state.last && state.started ? haversine(state.last, pos) : 0)
  const preferred = state.doneM + movedM
  const near = []
  let best = Infinity
  for (let i = 0; i < geometry.length - 1; i++) {
    const { distM, s } = closestOnSegment(pos, geometry[i], geometry[i + 1])
    if (distM < best) best = distM
    if (distM <= OFF_ROUTE_M) near.push({ distM, along: cumDistM[i] + s * (cumDistM[i + 1] - cumDistM[i]) })
  }
  let doneM: number | null = null
  let score = Infinity
  for (const c of near) {
    if (c.distM > best + SAME_PLACE_M) continue
    // L'écart latéral pèse lourd : entre tronçons voisins, c'est lui qui désigne le bon.
    const value = Math.abs(c.along - preferred) + 3 * c.distM
    if (value < score) { score = value; doneM = c.along }
  }
  return doneM === null
    ? { ...state, last: pos, movedM }
    : { doneM, last: pos, movedM: 0, started: true }
}

/** D+ cumulé à chaque sommet. Sans lissage : les points partagés sont déjà espacés. */
export function cumulativeGain(geometry: Coord[]): number[] {
  const out: number[] = []
  let gain = 0
  let prev: number | null = null
  for (const [, , ele] of geometry) {
    if (ele != null) {
      if (prev != null && ele > prev) gain += ele - prev
      prev = ele
    }
    out.push(gain)
  }
  return out
}

/** Valeur d'une série alignée sur les sommets, interpolée à `distM` le long du tracé. */
export function valueAt(values: number[], cumDistM: number[], distM: number): number {
  const n = values.length
  if (n === 0) return 0
  let i = 1
  while (i < n - 1 && cumDistM[i] < distM) i++
  if (n === 1) return values[0]
  const span = cumDistM[i] - cumDistM[i - 1]
  const s = span > 0 ? Math.max(0, Math.min(1, (distM - cumDistM[i - 1]) / span)) : 0
  return values[i - 1] + s * (values[i] - values[i - 1])
}
