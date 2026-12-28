// Efforts d'une sortie vélo, classés par rapport aux seuils de l'athlète : sprints,
// anaérobie, VO2max, seuil, sweet spot (puissance, % FTP) ; sans capteur de puissance,
// seuil et tempo seulement (cardio, % LTHR) — le cœur réagit trop lentement pour le reste.
// Bornes et durées : repères usuels, non calibrés.

import { segmentStats, sportType, streamIsMeaningful, type SegmentStats } from './activityHelpers'

export type EffortType = 'sprint' | 'anaerobic' | 'vo2max' | 'threshold' | 'sweetspot' | 'tempo'

export const EFFORT_TYPES: EffortType[] = ['sprint', 'anaerobic', 'vo2max', 'threshold', 'sweetspot', 'tempo']

export interface RideEffort extends SegmentStats {
  type: EffortType
  maxPower: number | null
  maxHr: number | null
  /** Moyenne du signal de référence, en % du seuil (FTP ou LTHR). */
  pct: number
}

export interface RideEffortsReport {
  basis: 'power' | 'heartrate'
  reference: number
  efforts: RideEffort[]
  /** Temps total au niveau du seuil ou au-dessus (s). */
  secondsAbove: number
  /** Borne de ce « au-dessus », en % du seuil. */
  abovePct: number
}

interface Band {
  type: EffortType
  /** Fraction du seuil. */
  lo: number
  smoothS: number
  mergeGapS: number
  minS: number
  maxS?: number
}

// De la plus intense à la moins intense : l'ordre décide qui garde un passage disputé.
const POWER_BANDS: Band[] = [
  { type: 'anaerobic', lo: 1.2, smoothS: 10, mergeGapS: 5, minS: 30, maxS: 120 },
  { type: 'vo2max', lo: 1.05, smoothS: 30, mergeGapS: 15, minS: 120 },
  { type: 'threshold', lo: 0.9, smoothS: 30, mergeGapS: 30, minS: 240 },
  { type: 'sweetspot', lo: 0.76, smoothS: 60, mergeGapS: 60, minS: 900 },
]

const HR_BANDS: Band[] = [
  { type: 'threshold', lo: 0.94, smoothS: 30, mergeGapS: 45, minS: 180 },
  { type: 'tempo', lo: 0.9, smoothS: 60, mergeGapS: 60, minS: 900 },
]

const SPRINT = { peak: 1.5, lo: 1.2, smoothS: 3, mergeGapS: 3, minS: 4, maxS: 30 }

const PEAK_MARGIN = 0.15

// Au-delà, deux échantillons ne sont plus le même effort (enregistrement coupé).
const MAX_SAMPLE_GAP_S = 10

interface Range { s: number; e: number }

/** Moyenne sur une fenêtre glissante centrée, en secondes. */
function smooth(values: number[], time: number[], windowS: number): number[] {
  const out = new Array<number>(values.length)
  const half = windowS / 2
  let lo = 0
  let hi = 0
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    while (hi < values.length && time[hi] <= time[i] + half) sum += values[hi++]
    while (time[lo] < time[i] - half) sum -= values[lo++]
    out[i] = sum / (hi - lo)
  }
  return out
}

/** Plages au-dessus de `lo`, recollées à travers les répits courts. */
function rangesAbove(signal: number[], time: number[], lo: number, mergeGapS: number): Range[] {
  const out: Range[] = []
  for (let i = 0; i < signal.length; i++) {
    if (signal[i] < lo) continue
    const prev = out[out.length - 1]
    const step = i > 0 ? time[i] - time[i - 1] : 0
    const contiguous = prev && prev.e === i - 1 && step <= MAX_SAMPLE_GAP_S
    if (contiguous || (prev && time[i] - time[prev.e] <= mergeGapS)) prev.e = i
    else out.push({ s: i, e: i })
  }
  return out
}

/**
 * Cale les bords sur les échantillons bruts : le lissage rogne (ou étale) le début et la
 * fin d'un effort franc.
 */
function fitEdges(raw: number[], time: number[], r: Range, lo: number): Range {
  let { s, e } = r
  while (s < e && raw[s] < lo) s++
  while (e > s && raw[e] < lo) e--
  while (s > 0 && raw[s - 1] >= lo && time[s] - time[s - 1] <= MAX_SAMPLE_GAP_S) s--
  while (e < raw.length - 1 && raw[e + 1] >= lo && time[e + 1] - time[e] <= MAX_SAMPLE_GAP_S) e++
  return { s, e }
}

function mean(values: number[], r: Range): number {
  let sum = 0
  for (let i = r.s; i <= r.e; i++) sum += values[i]
  return sum / (r.e - r.s + 1)
}

function maxOf(values: number[] | undefined, r: Range): number | null {
  if (!values) return null
  let max = 0
  for (let i = r.s; i <= r.e; i++) if (values[i] > max) max = values[i]
  return max > 0 ? max : null
}

export function isCyclingActivity(activity: Record<string, unknown> | null | undefined): boolean {
  return /ride|velomobile|handcycle|cycling/i.test(sportType(activity))
}

/**
 * null quand la sortie ne permet pas le classement (autre sport, ni puissance avec FTP
 * ni cardio avec LTHR). Un rapport sans effort est un résultat : la sortie était facile.
 */
export function detectRideEfforts(
  streams: Record<string, { data?: unknown } | undefined> | null | undefined,
  activity: Record<string, unknown> | null | undefined,
  thresholds: { ftp?: number | null; lthr?: number | null } | null | undefined,
): RideEffortsReport | null {
  if (!isCyclingActivity(activity)) return null
  const time = streams?.time?.data as number[] | undefined
  if (!Array.isArray(time) || time.length < 30) return null

  const usable = (key: string) =>
    streamIsMeaningful(key, streams?.[key], activity) ? (streams![key]!.data as (number | null)[]) : null
  // `device_watts: false` = puissance estimée par Strava, trop lissée pour ça.
  const watts = activity?.device_watts === false ? null : usable('watts')
  const hr = usable('heartrate')

  let basis: RideEffortsReport['basis']
  let source: (number | null)[]
  let reference: number
  if (watts && thresholds?.ftp) {
    basis = 'power'; source = watts; reference = thresholds.ftp
  } else if (hr && thresholds?.lthr) {
    basis = 'heartrate'; source = hr; reference = thresholds.lthr
  } else {
    return null
  }

  const n = Math.min(time.length, source.length)
  const clean = (values: (number | null)[]) => Array.from({ length: n }, (_, i) => Number(values[i]) || 0)
  const raw = clean(source)
  const t = time.slice(0, n)
  const wattsClean = watts ? clean(watts) : undefined
  const hrClean = hr ? clean(hr) : undefined

  const found: { type: EffortType; r: Range }[] = []
  const duration = (r: Range) => t[r.e] - t[r.s]

  if (basis === 'power') {
    const s3 = smooth(raw, t, SPRINT.smoothS)
    const lo = SPRINT.lo * reference
    for (const range of rangesAbove(s3, t, lo, SPRINT.mergeGapS)) {
      const r = fitEdges(raw, t, range, lo)
      const d = duration(r)
      if (d < SPRINT.minS || d > SPRINT.maxS) continue
      if ((maxOf(s3, r) ?? 0) < SPRINT.peak * reference) continue
      found.push({ type: 'sprint', r })
    }
  }

  // Les sprints ne bloquent rien : on en place au milieu d'un bloc au seuil.
  const taken: Range[] = []
  for (const band of basis === 'power' ? POWER_BANDS : HR_BANDS) {
    const lo = band.lo * reference
    for (const range of rangesAbove(smooth(raw, t, band.smoothS), t, lo, band.mergeGapS)) {
      const r = fitEdges(raw, t, range, lo)
      const d = duration(r)
      if (d < band.minS || (band.maxS && d > band.maxS)) continue
      if (mean(raw, r) < lo) continue
      // Déjà décrit pour l'essentiel par des efforts plus intenses (séries et leurs répits).
      const covered = taken.reduce(
        (sum, o) => sum + Math.max(0, t[Math.min(o.e, r.e)] - t[Math.max(o.s, r.s)]), 0,
      )
      if (covered > d / 2) continue
      // Une pointe à peine plus forte que le bloc qui la contient n'en est qu'une oscillation.
      const level = mean(raw, r)
      for (let i = found.length - 1; i >= 0; i--) {
        const o = found[i]
        if (o.type === 'sprint' || mean(raw, o.r) - level > PEAK_MARGIN * reference) continue
        const inside = t[Math.min(o.r.e, r.e)] - t[Math.max(o.r.s, r.s)]
        if (inside > duration(o.r) / 2) found.splice(i, 1)
      }
      taken.push(r)
      found.push({ type: band.type, r })
    }
  }

  const abovePct = basis === 'power' ? 90 : 94
  const s30 = smooth(raw, t, 30)
  let secondsAbove = 0
  for (let i = 1; i < n; i++) {
    const dt = t[i] - t[i - 1]
    if (dt <= MAX_SAMPLE_GAP_S && s30[i] >= (abovePct / 100) * reference) secondsAbove += dt
  }

  const efforts = found
    .sort((a, b) => a.r.s - b.r.s)
    .map(({ type, r }) => ({
      ...segmentStats(streams, activity, r.s, r.e),
      type,
      maxPower: maxOf(wattsClean, r),
      maxHr: maxOf(hrClean, r),
      pct: Math.round((mean(raw, r) / reference) * 100),
    }))

  return { basis, reference, efforts, secondsAbove, abovePct }
}
