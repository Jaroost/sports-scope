// Ski alpin / snowboard : types de l'analyse calculée côté serveur (`SkiAnalysis`,
// `SkiReport`) et petits formatages partagés.

import { sportType } from './activityHelpers'
import { t } from './i18n'

export interface SkiPiste {
  name: string | null
  ref: string | null
  difficulty: string | null
}

export interface SkiDifficultySum {
  distance: number          // m, hors pauses
  drop: number              // m
  duration: number          // s
}

export interface SkiRun {
  index: number
  startIdx: number
  endIdx: number
  startedAt?: string        // ISO 8601, absent si la sortie n'a pas d'heure
  duration: number          // s, pauses comprises
  distance: number          // m
  drop: number              // m
  avgSpeed: number | null   // m/s, hors pauses
  maxSpeed: number | null
  minSpeed: number | null   // sur 10 s glissantes hors pauses
  turns: number | null      // null sans GPS ; virages larges seulement
  pauses: number
  pausedSeconds: number
  avgGrade: number | null   // %
  maxGrade: number | null   // % sur 50 m
  pistes: SkiPiste[]
  sections: [number, number, string | null][]  // [début, fin, difficulté] le long du tracé
  // Ski alpin seulement (absents des descentes de ski de randonnée).
  byDifficulty?: Record<string, SkiDifficultySum> | null
  avgHr?: number | null
  maxHr?: number | null
}

export interface SkiLift {
  startIdx: number
  endIdx: number
  duration: number
  gain: number
  ways: { name: string | null; type: string }[]
  startedAt?: string
  hrStart?: number | null
  hrMin?: number | null
}

export interface SkiStop {
  startIdx: number
  endIdx: number
  startedAt?: string
  duration: number
  point: [number, number] | null
  place: 'queue' | 'top' | 'run' | 'other'
  lift?: string | null      // place = queue | top
  run?: number              // place = run
}

export interface SkiSeason {
  season: string
  days: number
  runs: number
  drop: number
  distance: number
  skiing: number
  maxSpeed: number | null
  maxSpeedActivity: { source: string; id: string }
}

export interface SkiPass {
  source: string
  id: string
  date: string | null
  index: number
  duration: number
  pausedSeconds: number
  avgSpeed: number | null
  maxSpeed: number | null
  current: boolean
}

export interface SkiRecord {
  value: number
  source: string
  id: string
  date: string
}

export interface SkiRecordSet {
  dayDrop: SkiRecord | null
  longestRun: SkiRecord | null
  maxSpeed: SkiRecord | null
}

export interface SkiRunBest {
  duration: number
  source: string
  id: string
  date: string | null
  current: boolean
}

export interface SkiDomain {
  today: (SkiPiste & { runs: number; new: boolean })[]
  season: number
  all: number
}

export interface SkiReport {
  analysis: {
    catalog: boolean
    runs: SkiRun[]
    lifts: SkiLift[]
    stops: SkiStop[]
    totals: { elapsed: number; skiing: number; lift: number; other: number; drop: number; distance: number; maxSpeed: number | null; runs: number }
  }
  season: string | null
  seasons: SkiSeason[]
  history: Record<string, SkiPass[]>
  runBests: Record<string, SkiRunBest>
  records: { season: SkiRecordSet; all: SkiRecordSet }
  domain: SkiDomain | null
  missing: number
}

export function activityHref(a: { source: string; id: string }): string {
  const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
  return `${lang ? `/${lang}` : ''}${a.source === 'imported' ? '/imported_activities' : '/activities'}/${a.id}`
}

export function liftName(l: SkiLift): string {
  return l.ways.map((w) => w.name).filter(Boolean).join(' + ') || t('strava.stats.lift_unnamed')
}

// Attente au pied de chaque remontée : les arrêts « file » entre la remontée précédente et elle.
export function liftWaits(lifts: SkiLift[], stops: SkiStop[]): number[] {
  return lifts.map((l, i) => {
    const from = i ? lifts[i - 1].endIdx : 0
    return stops
      .filter((s) => s.place === 'queue' && s.startIdx >= from && s.endIdx <= l.startIdx)
      .reduce((sum, s) => sum + s.duration, 0)
  })
}

const DIFFICULTY_ORDER = ['novice', 'easy', 'intermediate', 'advanced', 'expert', 'extreme', 'freeride', 'off']

export function difficultyTotals(runs: SkiRun[]): (SkiDifficultySum & { key: string })[] {
  const sums = new Map<string, SkiDifficultySum & { key: string }>()
  for (const run of runs) {
    for (const [key, v] of Object.entries(run.byDifficulty ?? {})) {
      const sum = sums.get(key) ?? { key, distance: 0, drop: 0, duration: 0 }
      sum.distance += v.distance
      sum.drop += v.drop
      sum.duration += v.duration
      sums.set(key, sum)
    }
  }
  return [...sums.values()].sort((a, b) => DIFFICULTY_ORDER.indexOf(a.key) - DIFFICULTY_ORDER.indexOf(b.key))
}

export interface SkiHour {
  hour: number              // heure locale
  drop: number              // m
  runs: number              // descentes commencées dans l'heure
  speed: number | null      // m/s, moyenne pondérée des descentes de l'heure
}

// D− et vitesse heure par heure ; une descente à cheval sur deux heures est partagée au
// prorata du temps.
export function hourlyRhythm(runs: SkiRun[]): SkiHour[] {
  const hours = new Map<number, { drop: number; runs: number; time: number; weighted: number }>()
  const at = (ms: number) => {
    const key = new Date(ms).setMinutes(0, 0, 0)
    let h = hours.get(key)
    if (!h) hours.set(key, (h = { drop: 0, runs: 0, time: 0, weighted: 0 }))
    return h
  }
  for (const r of runs) {
    if (!r.startedAt || r.duration <= 0) continue
    const start = Date.parse(r.startedAt)
    const end = start + r.duration * 1000
    at(start).runs += 1
    for (let from = start; from < end;) {
      const to = Math.min(end, new Date(from).setMinutes(0, 0, 0) + 3_600_000)
      const h = at(from)
      const seconds = (to - from) / 1000
      h.drop += r.drop * (seconds / r.duration)
      if (r.avgSpeed != null) {
        h.time += seconds
        h.weighted += r.avgSpeed * seconds
      }
      from = to
    }
  }
  return [...hours].sort((a, b) => a[0] - b[0]).map(([key, h]) => ({
    hour: new Date(key).getHours(), drop: Math.round(h.drop), runs: h.runs, speed: h.time ? h.weighted / h.time : null,
  }))
}

export function isDownhillSnow(activity: Record<string, unknown> | null | undefined): boolean {
  return /alpine_?ski|downhill_?ski|snowboard/i.test(sportType(activity))
}

export function stopLabel(s: SkiStop): string {
  if (s.place === 'run') return t('strava.stats.stop_run', { index: s.run })
  const label = t(`strava.stats.stop_${s.place}`)
  return s.lift ? `${label} · ${s.lift}` : label
}

export function kmh(v: number | null | undefined): string {
  return v == null ? '–' : (v * 3.6).toFixed(0)
}

// Couleurs des pistes (convention suisse : bleu, rouge, noir ; jaune pour les itinéraires).
const DIFFICULTY_COLORS: Record<string, string> = {
  novice: '#198754', easy: '#0d6efd', intermediate: '#dc3545',
  advanced: '#212529', expert: '#212529', extreme: '#212529', freeride: '#ffc107',
}

export function pisteColor(difficulty: string | null): string {
  return DIFFICULTY_COLORS[difficulty ?? ''] ?? '#8a94a6'
}

export function pisteLabel(p: SkiPiste): string {
  return [p.ref, p.name].filter(Boolean).join(' · ') || t('strava.stats.piste_unnamed')
}
