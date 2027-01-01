// Fiabilité d'une prévision selon son éloignement. Open-Meteo ne la fournit pas : ce sont des
// ordres de grandeur estimés, non calibrés.
import { addDays, daysBetween, isoDay } from './trip'

/** Dernier jour prévu par le modèle (aujourd'hui + 15, soit 16 jours). */
export const HORIZON_DAYS = 15

/** % indicatif, indexé par le nombre de jours d'ici au départ. */
const RELIABILITY = [95, 90, 85, 80, 75, 70, 60, 55, 50, 45, 40, 35, 35, 25, 25, 25]

export type Reliability =
  | { kind: 'past' }
  | { kind: 'forecast'; percent: number }
  /** `from` : jour (ISO) à partir duquel une prévision existera. */
  | { kind: 'beyond'; from: string }

export function forecastReliability(when: Date, now: Date = new Date()): Reliability {
  const lead = daysBetween(isoDay(now), isoDay(when))
  if (lead < 0) return { kind: 'past' }
  if (lead > HORIZON_DAYS) return { kind: 'beyond', from: addDays(isoDay(when), -HORIZON_DAYS) }
  return { kind: 'forecast', percent: RELIABILITY[lead] }
}
