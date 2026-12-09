// Générateur de boucles : « N km depuis ici ». BRouter ne sait pas faire de boucle ; on
// pose trois points de passage sur un cercle passant par le départ, on route, on ajuste le
// rayon jusqu'à approcher la distance demandée, et on recommence dans plusieurs directions.
//
// Un point tombé au bout d'une impasse donne un aller-retour : `trimSpurs` les coupe, puis
// les points d'étape sont repris sur le tracé nettoyé — la boucle rendue est celle que le
// créateur recalculera à partir de ces points.
import { haversine, computeGainLoss, simplifyTrack } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'
import { routeLegs } from './brouterLegs'
import { fetchWindField, computeWindExposure } from './windExposure'
import { csrfToken } from './csrf'

export interface LoopOptions {
  start: LngLat
  targetM: number
  /** D+ souhaité (m), ou null si indifférent. */
  targetGainM: number | null
  /** Cap de la boucle depuis le départ (degrés), ou null pour toutes les directions. */
  bearing: number | null
  profile: string
  sport: string
  favorNew: boolean
  /** Préférer le vent de face à l'aller et dans le dos au retour. */
  windSmart: boolean
  departure: Date
  speedKmh: number
}

export interface LoopCandidate {
  waypoints: Array<{ lng: number; lat: number }>
  geometry: Coord[]
  distanceM: number
  gainM: number
  /** Part de routes jamais faites (0..1), ou null si inconnue. */
  newShare: number | null
  /** Composante de face moyenne (km/h) à l'aller et au retour, ou null. */
  wind: { first: number; second: number } | null
  /** Part du tracé empruntée deux fois. */
  overlap: number
  score: number
}

const RAD = Math.PI / 180
const M_PER_DEG = 111_320
/** Les routes serpentent : le cercle est tracé plus petit que la distance visée. */
const DETOUR = 1.3
const CANDIDATES = 6
const MAX_ITERATIONS = 3
const TOLERANCE = 0.08
const MAX_VIAS = 30
const RESULTS = 3

function destination(from: LngLat, bearingDeg: number, distM: number): LngLat {
  const r = bearingDeg * RAD
  return [
    from[0] + (Math.sin(r) * distM) / (M_PER_DEG * Math.cos(from[1] * RAD)),
    from[1] + (Math.cos(r) * distM) / M_PER_DEG,
  ]
}

/** Trois points sur le cercle de rayon `radius` qui passe par le départ, dans le sens `turn`. */
function circleVias(start: LngLat, bearing: number, radius: number, turn: 1 | -1): LngLat[] {
  const center = destination(start, bearing, radius)
  return [90, 180, 270].map((a) => destination(center, bearing + 180 + turn * a, radius))
}

const key = (c: Coord) => `${c[0].toFixed(6)},${c[1].toFixed(6)}`

/** Retire les allers-retours (même route dans les deux sens) et les petites boucles parasites. */
export function trimSpurs(coords: Coord[], maxLoopM: number): Coord[] {
  const out: Coord[] = []
  const cum: number[] = []
  const index = new Map<string, number>()
  const popTo = (length: number) => {
    while (out.length > length) {
      index.delete(key(out.pop()!))
      cum.pop()
    }
  }
  for (const c of coords) {
    const k = key(c)
    if (out.length && key(out[out.length - 1]) === k) continue
    // Demi-tour : on revient sur l'avant-dernier point.
    if (out.length >= 2 && key(out[out.length - 2]) === k) { popTo(out.length - 1); continue }
    const seen = index.get(k)
    if (seen !== undefined && cum[cum.length - 1] - cum[seen] <= maxLoopM) { popTo(seen + 1); continue }
    cum.push(out.length ? cum[cum.length - 1] + haversine(out[out.length - 1], c) : 0)
    index.set(k, out.length)
    out.push(c)
  }
  return out
}

function overlapShare(coords: Coord[]): number {
  const seen = new Set<string>()
  let total = 0
  let twice = 0
  for (let i = 1; i < coords.length; i++) {
    const a = key(coords[i - 1])
    const b = key(coords[i])
    const edge = a < b ? `${a}|${b}` : `${b}|${a}`
    const d = haversine(coords[i - 1], coords[i])
    total += d
    if (seen.has(edge)) twice += 2 * d
    seen.add(edge)
  }
  return total > 0 ? Math.min(1, twice / total) : 0
}

/** Points d'étape reproduisant la boucle : ses sommets significatifs, moitié par moitié. */
function viasFrom(coords: Coord[]): Array<{ lng: number; lat: number }> {
  // En deux moitiés : sur une boucle fermée, la simplification n'a pas de corde de référence.
  const mid = Math.floor(coords.length / 2)
  const half = (part: Coord[]) => simplifyTrack(part, 60, MAX_VIAS / 2)
  return [...half(coords.slice(0, mid + 1)), ...half(coords.slice(mid)).slice(1)]
    .map((c) => ({ lng: c[0], lat: c[1] }))
}

async function buildLoop(
  o: LoopOptions, bearing: number, turn: 1 | -1, signal: AbortSignal,
): Promise<Pick<LoopCandidate, 'waypoints' | 'geometry' | 'distanceM'> | null> {
  const point = (p: LngLat) => ({ lng: p[0], lat: p[1] })
  let radius = o.targetM / (2 * Math.PI * DETOUR)
  let best: Coord[] | null = null
  let bestError = Infinity
  let heading = bearing
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const wps = [o.start, ...circleVias(o.start, heading, radius, turn), o.start].map(point)
    try {
      const routed = await routeLegs(wps, o.profile, signal)
      const trimmed = trimSpurs(routed.geometry, Math.min(2000, o.targetM * 0.08))
      if (trimmed.length < 3) throw new Error('empty loop')
      let length = 0
      for (let j = 1; j < trimmed.length; j++) length += haversine(trimmed[j - 1], trimmed[j])
      const error = Math.abs(length - o.targetM) / o.targetM
      if (error < bestError) { best = trimmed; bestError = error }
      if (error <= TOLERANCE) break
      radius *= Math.min(1.6, Math.max(0.6, o.targetM / length))
    } catch (e: any) {
      if (e?.name === 'AbortError') throw e
      // Un point dans un lac ou hors réseau : on fait tourner un peu le cercle.
      heading += 20
    }
  }
  if (!best) return null

  const waypoints = viasFrom(best)
  try {
    const routed = await routeLegs(waypoints, o.profile, signal)
    return { waypoints, geometry: routed.geometry, distanceM: routed.distanceM }
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

async function newShares(tracks: Coord[][], sport: string, signal: AbortSignal): Promise<number[] | null> {
  try {
    const res = await fetch('/api/explored_share', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      body: JSON.stringify({ sport, tracks: tracks.map((t) => t.map((c) => [c[0], c[1]])) }),
    })
    return res.ok ? (await res.json()).shares : null
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

/** Les meilleures boucles, la première d'abord. `onProgress` : part des directions explorées. */
export async function generateLoops(
  o: LoopOptions, signal: AbortSignal, onProgress: (share: number) => void,
): Promise<LoopCandidate[]> {
  // Toutes les directions, ou un éventail autour de celle demandée, dans les deux sens.
  const shapes: Array<[number, 1 | -1]> = o.bearing == null
    ? Array.from({ length: CANDIDATES }, (_, i) => [(360 / CANDIDATES) * i, i % 2 ? -1 : 1])
    : [-35, 0, 35].flatMap((d) => [[o.bearing! + d, 1], [o.bearing! + d, -1]] as Array<[number, 1 | -1]>)

  // Une direction à la fois : routeLegs parallélise déjà ses tronçons.
  const loops: Array<Pick<LoopCandidate, 'waypoints' | 'geometry' | 'distanceM'>> = []
  for (let i = 0; i < shapes.length; i++) {
    const loop = await buildLoop(o, shapes[i][0], shapes[i][1], signal)
    if (loop) loops.push(loop)
    onProgress((i + 1) / shapes.length)
  }
  if (!loops.length) return []

  const shares = await newShares(loops.map((l) => l.geometry), o.sport, signal)
  const durationS = (o.targetM / 1000 / o.speedKmh) * 3600 * 1.5

  const candidates: LoopCandidate[] = []
  for (let i = 0; i < loops.length; i++) {
    const loop = loops[i]
    const { geometry } = loop
    const gainM = computeGainLoss(geometry).gain
    const overlap = overlapShare(geometry)
    const newShare = shares?.[i] ?? null
    const field = await fetchWindField(geometry, o.departure, durationS, signal)
    const exposure = field ? computeWindExposure(geometry, o.departure, o.speedKmh, field) : null
    const wind = exposure ? { first: exposure.headFirst, second: exposure.headSecond } : null

    // Plus petit = meilleur.
    let score = (Math.abs(loop.distanceM - o.targetM) / o.targetM) * 2 + overlap
    if (o.targetGainM != null) score += Math.min(1, Math.abs(gainM - o.targetGainM) / Math.max(200, o.targetGainM))
    if (o.favorNew && newShare != null) score -= newShare * 0.8
    if (o.windSmart && wind) score -= Math.max(-10, Math.min(10, wind.first - wind.second)) * 0.03
    candidates.push({ ...loop, gainM, overlap, newShare, wind, score })
  }

  // Deux formes voisines retombent souvent sur les mêmes routes : on n'en garde qu'une.
  const kept: LoopCandidate[] = []
  for (const c of candidates.sort((a, b) => a.score - b.score)) {
    const edges = new Set(c.geometry.map(key))
    const duplicate = kept.some((k) => k.geometry.filter((p) => edges.has(key(p))).length > 0.8 * k.geometry.length)
    if (!duplicate) kept.push(c)
    if (kept.length === RESULTS) break
  }
  return kept
}
