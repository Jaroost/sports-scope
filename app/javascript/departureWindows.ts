// Compare des heures de départ sur les prochains jours : vent, pluie, orage, nuit et température
// au passage. Le score ne sert qu'à classer les créneaux entre eux ; ses poids sont estimés.
import { computeWindExposure } from './windExposure'
import type { WindField } from './windExposure'
import { computeWeatherExposure } from './weatherExposure'
import { sunPosition } from './sunExposure'
import type { Coord } from './routeHelpers'

export const WINDOW_HOURS = [7, 9, 11, 13, 15, 17]
export const WINDOW_DAYS = 7
/** Sommets gardés pour le calcul : 42 créneaux sur un tracé entier figeraient la page. */
const MAX_VERTICES = 400

export interface DepartureWindow {
  departure: Date
  headShare: number
  wind: number
  wetShare: number
  storm: boolean
  nightShare: number
  tempMin: number | null
  tempMax: number | null
  /** 0 (à éviter) à 100. */
  score: number
}

export function thinTrack(geom: Coord[], times: number[], max = MAX_VERTICES): { geom: Coord[]; times: number[] } {
  if (geom.length <= max) return { geom, times }
  const idx = Array.from({ length: max }, (_, i) => Math.round((i * (geom.length - 1)) / (max - 1)))
  return { geom: idx.map((i) => geom[i]), times: idx.map((i) => times[i]) }
}

export function scoreOf(w: Omit<DepartureWindow, 'score' | 'departure'>): number {
  const wind = w.headShare * 40 * Math.min(1.5, w.wind / 20)
  const cold = w.tempMin == null ? 0 : Math.max(0, 5 - w.tempMin) * 2
  const heat = w.tempMax == null ? 0 : Math.max(0, w.tempMax - 28) * 3
  const penalty = wind + w.wetShare * 60 + (w.storm ? 60 : 0) + w.nightShare * 60 + cold + heat
  return Math.round(Math.max(0, 100 - penalty))
}

export function departureCandidates(now: Date): Date[] {
  const out: Date[] = []
  for (let day = 0; day < WINDOW_DAYS; day++) {
    for (const hour of WINDOW_HOURS) {
      const d = new Date(now)
      d.setDate(d.getDate() + day)
      d.setHours(hour, 0, 0, 0)
      if (d > now) out.push(d)
    }
  }
  return out
}

/** `times` : secondes depuis le départ à chaque sommet. */
export function rateWindow(geom: Coord[], times: number[], departure: Date, speedKmh: number, field: WindField): DepartureWindow | null {
  const wind = computeWindExposure(geom, departure, speedKmh, field, times)
  const weather = computeWeatherExposure(geom, departure, speedKmh, field, times)
  // Prévision absente sur l'essentiel du parcours : ne pas noter « parfait » ce qu'on ignore.
  if (wind.shares.unknown > 0.5 || weather.shares.unknown > 0.5) return null
  let night = 0
  for (let i = 0; i < geom.length; i++) {
    const at = new Date(departure.valueOf() + times[i] * 1000)
    if (sunPosition(at, geom[i][0], geom[i][1]).altitude < (-4 * Math.PI) / 180) night++
  }
  const base = {
    headShare: wind.shares.head,
    wind: wind.meanSpeed,
    wetShare: weather.shares.light * 0.4 + weather.shares.rain + weather.shares.heavy + weather.shares.storm,
    storm: weather.shares.storm > 0,
    nightShare: night / geom.length,
    tempMin: weather.tempMin,
    tempMax: weather.tempMax,
  }
  return { departure, ...base, score: scoreOf(base) }
}
