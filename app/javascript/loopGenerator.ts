// Générateur de boucles : « N km depuis ici ». BRouter ne sait pas faire de boucle ; on
// pose trois points de passage sur un cercle ou une ellipse passant par le départ, on route
// et on ajuste la taille jusqu'à approcher la distance demandée. Beaucoup de formes sont
// imaginées sans router ; avec « routes nouvelles », leurs points glissent vers les zones
// jamais parcourues et seules les plus prometteuses sont routées.
//
// Un point tombé au bout d'une impasse donne un aller-retour : `trimSpurs` les coupe, puis
// les points d'étape sont repris sur le tracé nettoyé — la boucle rendue est celle que le
// créateur recalculera à partir de ces points.
import { passageSeconds } from './speedModel'
import { speedModelFor } from './stores/speedModelStore'
import type { Sport } from './userPreferences'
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
/** Formes réellement routées (au plus MAX_TRACKS d'ExploredSharesController). */
const ROUTED = 14
/** Élongation : cercle, ellipse allongée vers le cap, ellipse large. */
const ELONGATIONS = [1, 1.5, 0.7]
/** Déplacement essayé pour chaque point de passage, en fraction du rayon. */
const NUDGE = 0.3
/** Côté d'un bloc de la carte d'exploration, en degrés (BLOCK × la grille fine). */
const BLOCK_LAT = 0.0054
const BLOCK_LNG = 0.008
/** Cellules fines au-delà desquelles un bloc est tenu pour connu (≈ une route qui le traverse). */
const KNOWN_CELLS = 10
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

/** Points de passage d'une forme, en rayons : `along` suit le cap, `across` est à sa droite. */
interface Shape { bearing: number; points: Array<[along: number, across: number]>; known: number }

function makeShape(bearing: number, turn: 1 | -1, k: number): Shape {
  const points = [90, 180, 270].map((a): [number, number] =>
    [(1 - Math.cos(a * RAD)) * k, (-turn * Math.sin(a * RAD)) / k])
  return { bearing, points, known: 0 }
}

function place(start: LngLat, bearing: number, radius: number, [along, across]: [number, number]): LngLat {
  return destination(destination(start, bearing, along * radius), bearing + 90, across * radius)
}

/** Part déjà connue (0..1) autour d'un point. */
type Known = (p: LngLat) => number

/**
 * Glisse chaque point de passage vers l'endroit le moins parcouru de son voisinage, puis
 * note la part connue du polygone — une estimation sans routage de ce que sera la boucle.
 */
function explore(shape: Shape, start: LngLat, radius: number, known: Known): Shape {
  const around = (p: LngLat) => {
    let sum = known(p)
    for (let a = 0; a < 360; a += 90) sum += known(destination(p, a, 600))
    return sum / 5
  }
  const points = shape.points.map(([along, across]): [number, number] => {
    let best: [number, number] = [along, across]
    let bestScore = around(place(start, shape.bearing, radius, best))
    for (const [da, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [0.7, -0.7], [-0.7, 0.7], [-0.7, -0.7]]) {
      const moved: [number, number] = [along + da * NUDGE, across + dc * NUDGE]
      // Légère pénalité : à exploration égale, on garde la forme d'origine.
      const score = around(place(start, shape.bearing, radius, moved)) + 0.05
      if (score < bestScore) { best = moved; bestScore = score }
    }
    return best
  })
  const path = [start, ...points.map((p) => place(start, shape.bearing, radius, p)), start]
  let sum = 0
  let n = 0
  for (let i = 1; i < path.length; i++) {
    for (let j = 0; j < 12; j++) {
      const f = j / 12
      sum += known([path[i - 1][0] + (path[i][0] - path[i - 1][0]) * f, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * f])
      n++
    }
  }
  return { bearing: shape.bearing, points, known: sum / n }
}

async function exploredArea(o: LoopOptions, signal: AbortSignal): Promise<Known | null> {
  const query = `sport=${o.sport}&lat=${o.start[1]}&lng=${o.start[0]}&radius_m=${Math.round(o.targetM * 0.4)}`
  try {
    const res = await fetch(`/api/explored_share?${query}`, { signal, headers: { Accept: 'application/json' } })
    if (!res.ok) return null
    const blocks: Array<[number, number, number]> = (await res.json()).blocks
    if (!blocks.length) return null
    const map = new Map(blocks.map(([i, j, n]) => [`${i}:${j}`, Math.min(1, n / KNOWN_CELLS)]))
    return ([lng, lat]) => map.get(`${Math.floor(lat / BLOCK_LAT)}:${Math.floor(lng / BLOCK_LNG)}`) ?? 0
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

/** Les formes à router : variées en direction, et les moins connues si on explore. */
async function pickShapes(o: LoopOptions, signal: AbortSignal): Promise<Shape[]> {
  const bearings = o.bearing == null
    ? Array.from({ length: 12 }, (_, i) => i * 30)
    : [-40, -20, 0, 20, 40].map((d) => o.bearing! + d)
  // Ordre : cercles d'abord, et un sens sur deux alterné d'un cap à l'autre.
  const shapes = ELONGATIONS.flatMap((k) => [0, 1].flatMap((side) =>
    bearings.map((b, i) => makeShape(b, (i + side) % 2 ? -1 : 1, k))))

  const known = o.favorNew ? await exploredArea(o, signal) : null
  if (!known) return shapes.slice(0, ROUTED)

  const radius = o.targetM / (2 * Math.PI * DETOUR)
  const ranked = shapes.map((s) => explore(s, o.start, radius, known)).sort((a, b) => a.known - b.known)
  // Au plus deux formes par cap : sinon un seul coin vierge occuperait toute la sélection.
  const perBearing = new Map<number, number>()
  const picked: Shape[] = []
  for (const s of ranked) {
    const used = perBearing.get(s.bearing) ?? 0
    if (used >= (o.bearing == null ? 2 : 3)) continue
    perBearing.set(s.bearing, used + 1)
    picked.push(s)
    if (picked.length === ROUTED) break
  }
  return picked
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
  o: LoopOptions, shape: Shape, signal: AbortSignal,
): Promise<Pick<LoopCandidate, 'waypoints' | 'geometry' | 'distanceM'> | null> {
  const point = (p: LngLat) => ({ lng: p[0], lat: p[1] })
  let radius = o.targetM / (2 * Math.PI * DETOUR)
  let best: Coord[] | null = null
  let bestError = Infinity
  let heading = shape.bearing
  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const wps = [o.start, ...shape.points.map((p) => place(o.start, heading, radius, p)), o.start].map(point)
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

/** Les meilleures boucles, la première d'abord. `onProgress` : part des formes routées. */
export async function generateLoops(
  o: LoopOptions, signal: AbortSignal, onProgress: (share: number) => void,
): Promise<LoopCandidate[]> {
  const shapes = await pickShapes(o, signal)

  // Une forme à la fois : routeLegs parallélise déjà ses tronçons.
  const loops: Array<Pick<LoopCandidate, 'waypoints' | 'geometry' | 'distanceM'>> = []
  for (let i = 0; i < shapes.length; i++) {
    const loop = await buildLoop(o, shapes[i], signal)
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
    const exposure = field ? computeWindExposure(
      geometry, o.departure, o.speedKmh, field, passageSeconds(geometry, o.speedKmh, speedModelFor(o.sport as Sport)),
    ) : null
    const wind = exposure ? { first: exposure.headFirst, second: exposure.headSecond } : null

    // Plus petit = meilleur.
    let score = (Math.abs(loop.distanceM - o.targetM) / o.targetM) * 2 + overlap
    if (o.targetGainM != null) score += Math.min(1, Math.abs(gainM - o.targetGainM) / Math.max(200, o.targetGainM))
    if (o.favorNew && newShare != null) score -= newShare * 1.2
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
