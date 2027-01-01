// Voyage de plusieurs jours. Un jalon est la donnée `stage` du point d'étape où un jour
// COMMENCE ; le premier point porte le jour 1 dès qu'il y a un jalon. Il suit ainsi le point
// (déplacement, annuler, brouillon) sans état parallèle. Miroir serveur : TripSync.
import { assignWaypointGeomIndices, waypointPosForVertex } from './routeInsert'
import { haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'
import type { Effort } from './climbPlan'

export interface Stage {
  key: string
  date?: string // YYYY-MM-DD
  time?: string // HH:MM
  title?: string
  effort?: Effort // absent : effort habituel
}

export interface TripWaypoint {
  lng: number
  lat: number
  free?: boolean
  uturn_ok?: boolean
  path?: [number, number][]
  forks?: number[][]
  stage?: Stage
}

export const DEFAULT_START = '09:00'
/** En deçà, un point d'étape existant sert de jalon plutôt que d'en insérer un. */
const REUSE_M = 30

export const newStageKey = () => Math.random().toString(36).slice(2, 10)

export const isTrip = (wps: TripWaypoint[]) => wps.some((w, i) => i > 0 && !!w.stage)

/** Index (dans les points) du départ de chaque jour. Vide hors voyage. */
export function dayStartsIdx(wps: TripWaypoint[]): number[] {
  if (!isTrip(wps)) return []
  return [0, ...wps.flatMap((w, i) => (i > 0 && w.stage ? [i] : []))]
}

function withoutStage(w: TripWaypoint): TripWaypoint {
  const copy = { ...w }
  delete copy.stage
  return copy
}

/**
 * Remet les jalons d'aplomb après une retouche des points. `dayView` : l'itinéraire d'un
 * seul jour, dont le premier point garde le sien. Rend `next` tel quel s'il n'y a rien à faire.
 */
export function normalizeStages(prev: TripWaypoint[], next: TripWaypoint[], dayView = false): TripWaypoint[] {
  if (!next.length) return next
  const trip = !dayView && isTrip(next)
  const seen = new Set<string>()
  let changed = false
  const out = next.map((w, i) => {
    if (!w.stage) return w
    // Ni clé en double, ni jalon dans la vue d'un jour ou sur un itinéraire ordinaire.
    const stray = i === 0 ? !trip && !dayView : dayView
    if (stray || seen.has(w.stage.key)) { changed = true; return withoutStage(w) }
    seen.add(w.stage.key)
    return w
  })
  if ((trip || dayView) && !out[0].stage) {
    const before = prev[0]?.stage
    if (before && !seen.has(before.key)) { out[0] = { ...out[0], stage: before }; changed = true }
    else if (trip) { out[0] = { ...out[0], stage: { key: newStageKey() } }; changed = true }
  }
  return changed ? out : next
}

/** Les dates et heures restent à leur rang du calendrier quand les jours changent d'ordre. */
function keepCalendar(before: Stage[], after: Stage[]): Stage[] {
  return after.map((s, i) => {
    const { date: _d, time: _t, ...rest } = s
    return { ...rest, ...(before[i]?.date ? { date: before[i].date } : {}), ...(before[i]?.time ? { time: before[i].time } : {}) }
  })
}

/** Jalons d'un parcours inversé : chaque jour couvre le même tronçon, dans l'autre sens. */
export function reverseStages(original: TripWaypoint[], reversed: TripWaypoint[]): TripWaypoint[] {
  const starts = dayStartsIdx(original)
  if (!starts.length) return reversed
  const n = original.length
  // Un jalon en attente sur le dernier point n'a pas encore de tronçon : il disparaît.
  const days = starts.flatMap((from, d) => {
    const to = starts[d + 1] ?? n - 1
    return to > from ? [{ stage: original[from].stage as Stage, newStart: n - 1 - to }] : []
  }).reverse()
  const stages = keepCalendar(starts.map((i) => original[i].stage as Stage), days.map((d) => d.stage))
  const out = reversed.map(withoutStage)
  days.forEach((d, i) => { out[d.newStart] = { ...out[d.newStart], stage: stages[i] } })
  return days.length > 1 ? out : reversed.map(withoutStage)
}

/** Reporte sur `next` les jalons de `old` que la retouche a fait disparaître (au plus près). */
export function carryStages(old: TripWaypoint[], next: TripWaypoint[]): TripWaypoint[] {
  const kept = new Set(next.flatMap((w) => (w.stage ? [w.stage.key] : [])))
  const out = next.slice()
  let after = 0
  old.forEach((w, i) => {
    if (!w.stage || i === 0) return
    if (kept.has(w.stage.key)) { after = out.findIndex((o) => o.stage?.key === w.stage!.key); return }
    let best = -1
    let dist = Infinity
    for (let j = after + 1; j < out.length; j++) {
      if (out[j].stage) continue
      const d = haversine([w.lng, w.lat], [out[j].lng, out[j].lat])
      if (d < dist) { dist = d; best = j }
    }
    if (best < 0) return
    out[best] = { ...out[best], stage: w.stage }
    after = best
  })
  return out
}

export function toggleStage(wps: TripWaypoint[], idx: number): TripWaypoint[] {
  if (idx <= 0 || idx >= wps.length) return wps
  return wps.map((w, i) => (i !== idx ? w : w.stage ? withoutStage(w) : { ...w, stage: { key: newStageKey() } }))
}

/** Index de géométrie de chaque jalon (le `stage_cuts` attendu par le serveur). */
export function stageCuts(wps: TripWaypoint[], geom: Coord[]): number[] {
  const starts = dayStartsIdx(wps)
  if (!starts.length || !geom.length) return []
  const at = assignWaypointGeomIndices(wps, geom)
  return starts.slice(1).map((i) => at[i])
}

/** Découpe aux sommets `cuts` de la géométrie, à la place des jalons en place. */
export function splitAt(wps: TripWaypoint[], geom: Coord[], cuts: number[]): TripWaypoint[] {
  const previous = dayStartsIdx(wps).map((i) => wps[i].stage as Stage)
  const out = wps.map((w, i) => (i === 0 ? w : withoutStage(w)))
  const sorted = [...new Set(cuts)].filter((c) => c > 0 && c < geom.length - 1).sort((a, b) => a - b)
  sorted.forEach((cut, d) => {
    const at = assignWaypointGeomIndices(out, geom)
    const pos = waypointPosForVertex(cut, at, out.length)
    const stage = previous[d + 1] ?? { key: newStageKey() }
    const near = [pos - 1, pos].find((i) => i > 0 && i < out.length - 1 && !out[i].stage &&
      haversine([out[i].lng, out[i].lat], geom[cut]) <= REUSE_M)
    if (near != null) { out[near] = { ...out[near], stage }; return }
    const free = out[pos]?.free && !out[pos]?.path
    out.splice(pos, 0, { lng: geom[cut][0], lat: geom[cut][1], ...(free ? { free: true } : {}), stage })
  })
  return out
}

export interface DaySpan {
  day: number // rang du jour, 0 = premier
  fromKm: number
  toKm: number
  gain: number
}

/**
 * Étendue de chaque jour le long du tracé, pour le profil d'altitude. Un jalon encore sans
 * tronçon (posé sur l'arrivée) ne donne pas de jour.
 */
export function daySpans(cuts: number[], cumDistKm: number[], geom: Coord[]): DaySpan[] {
  const last = Math.min(cumDistKm.length, geom.length) - 1
  if (last < 1) return []
  const bounds = [0, ...cuts.map((c) => Math.min(c, last)), last]
  return bounds.slice(1).flatMap((to, day) => {
    const from = bounds[day]
    if (to <= from) return []
    let gain = 0
    for (let i = from + 1; i <= to; i++) gain += Math.max(0, (geom[i][2] ?? 0) - (geom[i - 1][2] ?? geom[i][2] ?? 0))
    return [{ day, fromKm: cumDistKm[from], toKm: cumDistKm[to], gain }]
  })
}

// ─── Calendrier ─────────────────────────────────────────────────────────────────

export const parseDay = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function addDays(iso: string, n: number): string {
  const d = parseDay(iso)
  d.setDate(d.getDate() + n)
  return isoDay(d)
}

export const daysBetween = (from: string, to: string) =>
  Math.round((parseDay(to).valueOf() - parseDay(from).valueOf()) / 86_400_000)

/** Date la plus tôt permise pour le jour `i` (le lendemain du dernier jour daté avant lui). */
export function earliestDate(dates: Array<string | undefined>, i: number): string | null {
  for (let k = i - 1; k >= 0; k--) if (dates[k]) return addDays(dates[k] as string, i - k)
  return null
}

/**
 * Place le jour `i` à `date`. Les jours suivants se décalent d'autant (les pauses sont
 * conservées), les non datés s'enchaînent. Null si la date précède la veille.
 */
export function moveDay(dates: Array<string | undefined>, i: number, date: string): string[] | null {
  const min = earliestDate(dates, i)
  if (min && date < min) return null
  const out = dates.slice() as string[]
  const delta = dates[i] ? daysBetween(dates[i] as string, date) : 0
  out[i] = date
  for (let k = i + 1; k < out.length; k++) {
    const shifted = dates[k] ? addDays(dates[k] as string, delta) : addDays(out[k - 1], 1)
    out[k] = shifted > out[k - 1] ? shifted : addDays(out[k - 1], 1)
  }
  return out
}

/** Réécrit les dates des jours (dans l'ordre) dans les points. */
export function withDates(wps: TripWaypoint[], dates: Array<string | undefined>): TripWaypoint[] {
  const starts = dayStartsIdx(wps)
  return wps.map((w, i) => {
    const d = starts.indexOf(i)
    if (d < 0 || !w.stage) return w
    const { date: _, ...rest } = w.stage
    return { ...w, stage: dates[d] ? { ...rest, date: dates[d] } : rest }
  })
}

/**
 * Instant de départ de chaque jour. Un jour sans date suit le précédent (ou précède le
 * premier daté) ; sans aucune date, le premier jour est celui de `fallback`.
 */
export function departures(stages: Array<Stage | undefined>, fallback: Date): Date[] {
  const first = stages.findIndex((s) => s?.date)
  const base = first < 0 ? isoDay(fallback) : addDays(stages[first]!.date as string, -first)
  let previous = addDays(base, -1)
  return stages.map((s) => {
    previous = s?.date ?? addDays(previous, 1)
    const [h, m] = (s?.time ?? DEFAULT_START).split(':').map(Number)
    const d = parseDay(previous)
    d.setHours(h, m, 0, 0)
    return d
  })
}

/** Allure selon l'effort, rapportée à l'habituelle. Estimé, non calibré. */
export const EFFORT_SPEED: Record<Effort, number> = { easy: 0.9, normal: 1, hard: 1.08 }

/** Jour (rang) du sommet `i` : le sommet du jalon est l'arrivée de la veille. */
export function dayOfVertex(i: number, cuts: number[]): number {
  let day = 0
  while (day < cuts.length && i > cuts[day]) day++
  return day
}

/** Temps roulé corrigé de l'effort de chaque jour. */
export function effortSeconds(riding: number[], cuts: number[], efforts: Array<Effort | undefined>): number[] {
  if (efforts.every((e) => !e || e === 'normal')) return riding
  const out = riding.slice(0, 1)
  for (let i = 1; i < riding.length; i++) {
    out.push(out[i - 1] + (riding[i] - riding[i - 1]) / EFFORT_SPEED[efforts[dayOfVertex(i, cuts)] ?? 'normal'])
  }
  return out
}

/** Temps de passage (s depuis le départ du jour 1) : chaque jour repart à son heure. */
export function tripPassage(riding: number[], cuts: number[], starts: Date[]): number[] {
  let day = 0
  let base = 0
  return riding.map((t, i) => {
    // Le sommet du jalon est l'arrivée de la veille ; le lendemain part du suivant.
    while (day < cuts.length && i > cuts[day]) {
      base = riding[cuts[day]]
      day++
    }
    return (starts[day].valueOf() - starts[0].valueOf()) / 1000 + t - base
  })
}
