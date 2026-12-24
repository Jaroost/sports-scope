// Ski alpin / snowboard : on lit la sortie descente par descente, les montées n'étant que
// des remontées mécaniques. Fonctions pures, sur les flux à la forme Strava (~1 point / s).

import { sportType } from './activityHelpers'

const MIN_DROP_M = 50       // en deçà, ce n'est pas une descente
const LIFT_RISE_M = 20      // on remonte d'autant : la descente est finie (bosse ≠ remontée)
const LOW_TIMEOUT_S = 600   // aucun nouveau point bas depuis 10 min : descente finie
const TRIM_ALT_M = 5        // attente en haut / en bas, rognée
const STOP_SPEED = 1        // m/s
const PAUSE_MIN_S = 10
const SPLIT_STOP_S = 300    // arrêt plus long : la descente est coupée en deux
const SPLIT_STOP_MOVE_M = 30 // quelques pas pendant l'arrêt ne l'interrompent pas
const MIN_PEAK_SPEED = 4    // m/s — écarte une descente faite à pied
const MIN_SPEED_WINDOW_S = 10
const TURN_SWING_DEG = 30   // changement de cap qui compte comme un virage
const TURN_MIN_SPEED = 2.5  // m/s — à l'arrêt le cap n'est que du bruit GPS
const TURN_MIN_STEP_M = 3

export interface SkiRun {
  index: number
  startIdx: number
  endIdx: number
  duration: number          // s, pauses comprises
  distance: number          // m
  drop: number              // m
  avgSpeed: number | null   // m/s, hors pauses
  maxSpeed: number | null   // m/s
  minSpeed: number | null   // m/s, sur 10 s glissantes hors pauses
  turns: number | null      // null sans GPS
  pauses: number
  pausedSeconds: number
}

type Streams = Record<string, { data?: unknown } | undefined> | null | undefined

export function isDownhillSnow(activity: Record<string, unknown> | null | undefined): boolean {
  return /alpine_?ski|downhill_?ski|snowboard/i.test(sportType(activity))
}

// Zigzag sur l'altitude : [sommet, point bas] de chaque descente.
function descentRanges(time: number[], alt: number[]): [number, number][] {
  const out: [number, number][] = []
  let hi = 0
  let lo = 0
  for (let i = 1; i < alt.length; i++) {
    if (alt[i] < alt[lo]) lo = i
    if (alt[hi] - alt[lo] >= MIN_DROP_M) {
      if (alt[i] - alt[lo] > LIFT_RISE_M || time[i] - time[lo] > LOW_TIMEOUT_S) {
        out.push([hi, lo])
        hi = lo = i
      }
    } else if (alt[i] > alt[hi]) {
      hi = lo = i
    }
  }
  if (alt[hi] - alt[lo] >= MIN_DROP_M) out.push([hi, lo])
  return out
}

// Coupe [top, bottom] autour des arrêts de plus de SPLIT_STOP_S.
function splitAtLongStops(
  [top, bottom]: [number, number], time: number[], dist: number[], stopped: (i: number) => boolean,
): [number, number][] {
  const out: [number, number][] = []
  let from = top
  let stopStart: number | null = null
  let stopEnd = top
  const close = () => {
    if (stopStart != null && time[stopEnd] - time[stopStart] > SPLIT_STOP_S) {
      out.push([from, stopStart])
      from = stopEnd
    }
    stopStart = null
  }
  for (let i = top + 1; i <= bottom; i++) {
    if (!stopped(i)) continue
    if (stopStart != null && dist[i - 1] - dist[stopEnd] > SPLIT_STOP_MOVE_M) close()
    stopStart ??= i - 1
    stopEnd = i
  }
  close()
  out.push([from, bottom])
  return out
}

// Nombre de changements de direction d'au moins TURN_SWING_DEG. Avec un point GPS par
// seconde, seuls les virages larges se voient : la godille serrée passe inaperçue.
function countTurns(latlng: [number, number][], speed: number[] | undefined, start: number, end: number): number {
  let anchor = latlng[start]
  let heading: number | null = null
  let unwrapped = 0
  let extreme = 0
  let direction = 0
  let turns = 0
  for (let i = start + 1; i <= end; i++) {
    const p = latlng[i]
    if (!p || !anchor) { anchor = p; continue }
    if (speed && speed[i] < TURN_MIN_SPEED) { anchor = p; continue }
    const dy = (p[0] - anchor[0]) * 111_320
    const dx = (p[1] - anchor[1]) * 111_320 * Math.cos((p[0] * Math.PI) / 180)
    if (Math.hypot(dx, dy) < TURN_MIN_STEP_M) continue
    anchor = p
    const next = (Math.atan2(dx, dy) * 180) / Math.PI
    if (heading == null) { heading = next; continue }
    unwrapped += ((next - heading + 540) % 360) - 180
    heading = next
    if (direction === 0) {
      if (Math.abs(unwrapped) >= TURN_SWING_DEG) {
        direction = Math.sign(unwrapped)
        extreme = unwrapped
        turns = 1
      }
    } else if ((unwrapped - extreme) * direction > 0) {
      extreme = unwrapped
    } else if ((extreme - unwrapped) * direction >= TURN_SWING_DEG) {
      direction = -direction
      extreme = unwrapped
      turns++
    }
  }
  return turns
}

export function detectSkiRuns(streams: Streams): SkiRun[] {
  const time = streams?.time?.data as number[] | undefined
  const alt = streams?.altitude?.data as number[] | undefined
  const dist = streams?.distance?.data as number[] | undefined
  if (!time || !alt || !dist || time.length < 3) return []
  const speed = streams?.velocity_smooth?.data as number[] | undefined
  const moving = streams?.moving?.data as boolean[] | undefined
  const latlng = streams?.latlng?.data as [number, number][] | undefined

  // Vitesse à l'échantillon i, à défaut de flux `velocity_smooth`.
  const speedAt = (i: number) => speed?.[i]
    ?? (i > 0 ? (dist[i] - dist[i - 1]) / Math.max(1, time[i] - time[i - 1]) : 0)
  // L'intervalle i-1 → i est-il à l'arrêt (vitesse nulle, ou trou d'enregistrement) ?
  const stopped = (i: number) => moving?.[i] === false || time[i] - time[i - 1] >= PAUSE_MIN_S
    || speedAt(i) < STOP_SPEED

  const runs: SkiRun[] = []
  const ranges = descentRanges(time, alt).flatMap((r) => splitAtLongStops(r, time, dist, stopped))
  for (const [top, bottom] of ranges) {
    let start = top
    let end = bottom
    for (let i = top; i <= bottom; i++) if (alt[i] >= alt[top] - TRIM_ALT_M) start = i
    for (let i = start; i <= bottom; i++) if (alt[i] <= alt[bottom] + TRIM_ALT_M) { end = i; break }
    while (start < end && speedAt(start + 1) < STOP_SPEED) start++
    while (end > start && speedAt(end) < STOP_SPEED) end--
    if (alt[start] - alt[end] < MIN_DROP_M / 2) continue

    let pauses = 0
    let pausedSeconds = 0
    let pausedMeters = 0
    let stopSeconds = 0
    let stopMeters = 0
    let maxSpeed = 0
    let minSpeed = Infinity
    let windowStart = start
    for (let i = start + 1; i <= end; i++) {
      if (stopped(i)) {
        stopSeconds += time[i] - time[i - 1]
        stopMeters += dist[i] - dist[i - 1]
        windowStart = i
      }
      if (!stopped(i) || i === end) {
        if (stopSeconds >= PAUSE_MIN_S) {
          pauses++
          pausedSeconds += stopSeconds
          pausedMeters += stopMeters
        }
        stopSeconds = 0
        stopMeters = 0
      }
      maxSpeed = Math.max(maxSpeed, speedAt(i))
      while (time[i] - time[windowStart + 1] >= MIN_SPEED_WINDOW_S) windowStart++
      const span = time[i] - time[windowStart]
      if (span >= MIN_SPEED_WINDOW_S) minSpeed = Math.min(minSpeed, (dist[i] - dist[windowStart]) / span)
    }
    if (maxSpeed < MIN_PEAK_SPEED) continue

    const duration = time[end] - time[start]
    const distance = dist[end] - dist[start]
    const skiing = duration - pausedSeconds
    runs.push({
      index: runs.length + 1,
      startIdx: start,
      endIdx: end,
      duration,
      distance,
      drop: alt[start] - alt[end],
      avgSpeed: skiing > 0 ? (distance - pausedMeters) / skiing : null,
      maxSpeed,
      minSpeed: Number.isFinite(minSpeed) ? minSpeed : null,
      turns: latlng ? countTurns(latlng, speed, start, end) : null,
      pauses,
      pausedSeconds,
    })
  }
  return runs
}
