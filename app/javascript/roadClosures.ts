// Fermetures saisonnières sur le tracé : les voies OSM qui portent une restriction datée au mois
// (`access:conditional = no @ (Nov-May)`, cf. deploy/osm-pois/closures_segments.py), comparées à
// la date de départ choisie. Le catalogue vient de /api/road_closures (table `road_closures`).
//
// Une voie n'est « sur le tracé » que si au moins deux de ses points (densifiés tous les ~15 m)
// tombent à moins de MATCH_M d'une arête du tracé : un croisement ne compte pas. L'appariement est
// géométrique et non par identifiant, comme celui des revêtements (surfaces.ts).
import { t } from './i18n'
import { haversine } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'
import type { Sport } from './userPreferences'

export type ClosureLevel = 'temporary' | 'closed' | 'motor' | 'approx'

export interface RawClosure {
  mode: 'access' | 'vehicle' | 'bicycle' | 'foot' | 'motor' | 'seasonal' | 'temporary'
  from: [number, number]
  to: [number, number]
  approx: boolean
  highway: string
  name: string | null
  coords: LngLat[]
  /** Motif et durée d'une fermeture temporaire (cf. trailClosures.ts). */
  note?: string
}

export interface ClosureHit {
  level: ClosureLevel
  from: [number, number]
  to: [number, number]
  name: string | null
  highway: string
  /** Position sur le tracé (m depuis le départ). */
  fromM: number
  toM: number
  /** Portion du tracé concernée. */
  line: LngLat[]
  note?: string
}

/** Phrase décrivant une fermeture : période pour les saisonnières, motif pour les temporaires. */
export function closureLabel(h: Pick<ClosureHit, 'level' | 'from' | 'to' | 'note'>): string {
  const day = (md: [number, number]) => new Date(2000, md[0] - 1, md[1]).toLocaleDateString([], { day: 'numeric', month: 'short' })
  return t(`routes.closures.level_${h.level}`, { from: day(h.from), to: day(h.to), note: h.note ?? '' })
}

const MATCH_M = 8
const DENSIFY_M = 15
const MIN_SPAN_M = 20
const CELL_DEG = 0.001

/** Niveau de gravité pour un sport, ou null : la fermeture ne le concerne pas (ski, raquettes : une route fermée aux voitures se skie très bien). */
export function closureLevel(c: Pick<RawClosure, 'mode' | 'approx'>, sport: Sport): ClosureLevel | null {
  const bike = sport === 'cycling' || sport === 'mtb'
  const walk = sport === 'hiking'
  if (!bike && !walk) return null
  // La source est déjà choisie selon le sport.
  if (c.mode === 'temporary') return 'temporary'
  if (c.mode === 'access') return c.approx ? 'approx' : 'closed'
  if (c.mode === 'seasonal') return 'approx'
  if (bike && (c.mode === 'vehicle' || c.mode === 'bicycle')) return c.approx ? 'approx' : 'closed'
  if (walk && c.mode === 'foot') return c.approx ? 'approx' : 'closed'
  // Fermée aux véhicules à moteur seulement : le vélo y passe en droit, mais le déneigement manque.
  if (bike && c.mode === 'motor') return 'motor'
  return null
}

const dayKey = (m: number, d: number) => m * 100 + d

/** `date` tombe-t-elle dans la période [from, to] (inclus, à cheval sur la fin d'année si from > to) ? */
export function inPeriod(date: Date, from: [number, number], to: [number, number]): boolean {
  const k = dayKey(date.getMonth() + 1, date.getDate())
  const a = dayKey(from[0], from[1])
  const b = dayKey(to[0], to[1])
  return a <= b ? k >= a && k <= b : k >= a || k <= b
}

const cache = new Map<string, RawClosure[]>()

/** Fermetures de l'emprise du tracé ; null si le catalogue est indisponible. */
export async function fetchClosures(geom: Coord[], signal?: AbortSignal): Promise<RawClosure[] | null> {
  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity
  for (const [lng, lat] of geom) {
    if (lat < south) south = lat
    if (lat > north) north = lat
    if (lng < west) west = lng
    if (lng > east) east = lng
  }
  const pad = 0.002
  const bbox = [south - pad, west - pad, north + pad, east + pad].map((v) => v.toFixed(3)).join(',')
  const hit = cache.get(bbox)
  if (hit) return hit
  try {
    const res = await fetch(`/api/road_closures?bbox=${bbox}`, { signal, headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const closures: RawClosure[] = (await res.json()).closures
    cache.set(bbox, closures)
    if (cache.size > 6) cache.delete(cache.keys().next().value as string)
    return closures
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

/** Points de `coords` rééchantillonnés tous les `step` m. */
function densify(coords: LngLat[], step: number): LngLat[] {
  const out: LngLat[] = [coords[0]]
  for (let i = 1; i < coords.length; i++) {
    const d = haversine(coords[i - 1], coords[i])
    const n = Math.floor(d / step)
    for (let k = 1; k <= n; k++) {
      const f = k / (n + 1)
      out.push([coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * f, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * f])
    }
    out.push(coords[i])
  }
  return out
}

/**
 * Fermetures en vigueur à `date` qui recouvrent le tracé, du départ à l'arrivée. Deux fermetures
 * sur le même tronçon (access + vehicle) n'en font qu'une, la plus grave.
 */
export function matchClosures(geom: Coord[], closures: RawClosure[], date: Date, sport: Sport): ClosureHit[] {
  if (geom.length < 2) return []
  const kx = Math.cos((geom[0][1] * Math.PI) / 180) * 111_320
  const ky = 110_540
  const cum = [0]
  for (let i = 1; i < geom.length; i++) cum.push(cum[i - 1] + haversine(geom[i - 1], geom[i]))

  const grid = new Map<string, number[]>()
  const cell = (v: number) => Math.floor(v / CELL_DEG)
  for (let i = 1; i < geom.length; i++) {
    const a = geom[i - 1], b = geom[i]
    for (let x = cell(Math.min(a[0], b[0])); x <= cell(Math.max(a[0], b[0])); x++) {
      for (let y = cell(Math.min(a[1], b[1])); y <= cell(Math.max(a[1], b[1])); y++) {
        const key = `${x},${y}`
        const list = grid.get(key)
        if (list) list.push(i - 1)
        else grid.set(key, [i - 1])
      }
    }
  }

  /** Arête du tracé la plus proche de [lng, lat] à moins de MATCH_M, et position (m) du point projeté sur le tracé ; null si aucune. */
  const nearestEdge = (lng: number, lat: number): { edge: number; pos: number } | null => {
    let best = MATCH_M
    let found: { edge: number; pos: number } | null = null
    for (let x = cell(lng) - 1; x <= cell(lng) + 1; x++) {
      for (let y = cell(lat) - 1; y <= cell(lat) + 1; y++) {
        for (const e of grid.get(`${x},${y}`) ?? []) {
          const a = geom[e], b = geom[e + 1]
          const ax = (a[0] - lng) * kx, ay = (a[1] - lat) * ky
          const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky
          const len2 = dx * dx + dy * dy
          const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0
          const d = Math.hypot(ax + t * dx, ay + t * dy)
          if (d < best) { best = d; found = { edge: e, pos: cum[e] + t * (cum[e + 1] - cum[e]) } }
        }
      }
    }
    return found
  }

  const rank: Record<ClosureLevel, number> = { temporary: 3, closed: 2, motor: 1, approx: 0 }
  const hits: ClosureHit[] = []
  for (const c of closures) {
    const level = closureLevel(c, sport)
    if (!level || !inPeriod(date, c.from, c.to) || c.coords.length < 2) continue
    let lo = Infinity, hi = -Infinity, posLo = Infinity, posHi = -Infinity, n = 0
    for (const [lng, lat] of densify(c.coords, DENSIFY_M)) {
      const hit = nearestEdge(lng, lat)
      if (!hit) continue
      n++
      if (hit.edge < lo) lo = hit.edge
      if (hit.edge > hi) hi = hit.edge
      if (hit.pos < posLo) posLo = hit.pos
      if (hit.pos > posHi) posHi = hit.pos
    }
    // Longueur réellement partagée : une voie qui croise le tracé touche des arêtes voisines
    // sans le longer.
    if (n < 2 || posHi - posLo < MIN_SPAN_M) continue
    hits.push({
      level, from: c.from, to: c.to, name: c.name, highway: c.highway, note: c.note,
      fromM: posLo, toM: posHi,
      line: geom.slice(lo, hi + 2).map((p) => [p[0], p[1]] as LngLat),
    })
  }

  // Regroupe les fermetures qui se recouvrent : la plus grave garde la main.
  hits.sort((a, b) => a.fromM - b.fromM)
  const merged: ClosureHit[] = []
  for (const h of hits) {
    const last = merged[merged.length - 1]
    if (last && h.fromM < last.toM - MIN_SPAN_M) {
      if (rank[h.level] > rank[last.level]) merged[merged.length - 1] = { ...h, fromM: Math.min(h.fromM, last.fromM), toM: Math.max(h.toM, last.toM) }
      else last.toM = Math.max(last.toM, h.toM)
    } else merged.push(h)
  }
  return merged
}
