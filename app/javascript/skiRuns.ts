// Ski alpin / snowboard : types de l'analyse calculée côté serveur (`SkiAnalysis`,
// `SkiReport`) et petits formatages partagés.

import { sportType } from './activityHelpers'
import { t } from './i18n'

export interface SkiPiste {
  name: string | null
  ref: string | null
  difficulty: string | null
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
}

export interface SkiLift {
  startIdx: number
  endIdx: number
  duration: number
  gain: number
  ways: { name: string | null; type: string }[]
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
  missing: number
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
