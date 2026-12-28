// Ski de randonnée : types de l'analyse calculée côté serveur (`TourAnalysis`, `TourReport`).
import { sportType } from './activityHelpers'
import type { SkiPass, SkiPiste, SkiReport } from './skiRuns'

export interface TourHalf { vam: number | null; avgHr: number | null }

export interface TourLeg {
  dir: 'up' | 'down'
  startIdx: number
  endIdx: number
  duration: number          // s, pauses comprises
  moving: number            // s
  gain: number              // m, positif dans les deux sens
  distance: number          // m
  avgGrade: number | null   // %
  startAlt: number
  endAlt: number
  avgHr: number | null
  // Montées
  vam?: number | null       // m/h en mouvement
  vamElapsed?: number | null
  halves?: TourHalf[]       // première et seconde moitié du dénivelé
  munter?: number | null    // km + D+/100 par heure
  // Descentes
  avgSpeed?: number | null  // m/s
  maxSpeed?: number | null
  minSpeed?: number | null
  maxGrade?: number | null  // % sur 50 m
  turns?: number | null     // virages larges seulement
  pauses?: number
  pausedSeconds?: number
  pistes?: SkiPiste[]
  index: number             // rang parmi les montées, ou parmi les descentes
  sections?: [number, number, string | null][]
}

export interface TourStop {
  startIdx: number
  endIdx: number
  duration: number
  place: 'summit' | 'bottom' | 'climb' | 'descent' | 'other'
  leg?: number
}

export const TOUR_TIME_KEYS = ['up', 'down', 'transitions', 'pauses', 'other'] as const

export interface TourSeason {
  season: string
  days: number
  gain: number
  biggest: number | null
  vam: number | null
  efficiency: number | null // m de D+ pour 1000 battements
}

export interface TourOuting {
  source: string
  id: string
  date: string | null
  name: string | null
  gain: number
  vam: number | null
  avgHr: number | null
  efficiency: number | null
  current: boolean
}

export interface TourReport {
  analysis: {
    catalog: boolean
    legs: TourLeg[]
    stops: TourStop[]
    time: Record<typeof TOUR_TIME_KEYS[number], number>
    totals: {
      gain: number; drop: number; ascents: number; descents: number; upMoving: number
      vam: number | null; avgHr: number | null; hrGain: number; beats: number | null
    }
  }
  startedAt: string | null
  season: string | null
  seasons: TourSeason[]
  outings: TourOuting[]
  history: Record<string, SkiPass[]>
  missing: number
}

export function isSkiTour(activity: Record<string, unknown> | null | undefined): boolean {
  return /backcountry_?ski|ski_?tour|splitboard/i.test(sportType(activity))
}

/** La sortie au format attendu par la carte du ski alpin : les montées y sont les remontées. */
export function tourMapRuns(report: TourReport): SkiReport['analysis'] {
  const { legs, catalog } = report.analysis
  return {
    catalog,
    runs: legs.filter((l) => l.dir === 'down').map((l) => ({
      ...l, drop: l.gain, pistes: l.pistes ?? [], sections: l.sections ?? [],
    })),
    lifts: legs.filter((l) => l.dir === 'up').map((l) => ({ ...l, ways: [] })),
    stops: [],
  } as unknown as SkiReport['analysis']
}
