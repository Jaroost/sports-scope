// Plan d'effort par col : quelle puissance tenir dans chaque montée d'une sortie, et combien
// de temps elle dure à cette puissance. Vélo et VTT seulement (la FTP ne dit rien d'une
// allure à pied ou à ski).
//
// Repères d'intensité (part de la FTP) usuels en endurance, non calibrés sur l'utilisateur :
// plus la sortie est longue, plus on roule bas ; un col court se monte plus fort qu'un long.
import { BIKE, DRIVETRAIN_EFFICIENCY } from './routeLoad'
import type { Climb } from './routeHelpers'
import type { Sport } from './userPreferences'

export type Effort = 'easy' | 'normal' | 'hard'

export const EFFORTS: readonly Effort[] = ['easy', 'normal', 'hard']

const EFFORT_FACTOR: Record<Effort, number> = { easy: 0.93, normal: 1, hard: 1.06 }

/** [durée (s), intensité] de la sortie entière. */
const RIDE_IF: [number, number][] = [[3600, 0.9], [7200, 0.8], [10800, 0.74], [18000, 0.68], [28800, 0.62]]
/** [durée (s), intensité maximale] d'une montée. */
const CLIMB_CAP: [number, number][] = [[300, 1.08], [600, 1.02], [1200, 0.96], [2400, 0.92], [3600, 0.88], [7200, 0.82]]
/** Ce qu'on s'autorise en montée au-dessus de l'allure de la sortie. */
const CLIMB_BOOST = 0.12

const G = 9.81
const AIR_DENSITY = 1.15 // kg/m³, un peu au-dessus de la mer

function interpolate(table: [number, number][], x: number): number {
  if (x <= table[0][0]) return table[0][1]
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i]
    const [x0, y0] = table[i - 1]
    if (x <= x1) return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0)
  }
  return table[table.length - 1][1]
}

export function climbIntensity(rideS: number, climbS: number, effort: Effort): number {
  const target = Math.min(interpolate(RIDE_IF, rideS) + CLIMB_BOOST, interpolate(CLIMB_CAP, climbS))
  return target * EFFORT_FACTOR[effort]
}

/** Vitesse (m/s) obtenue avec `watts` sur une pente donnée (m/m), par dichotomie. */
export function speedAtPower(watts: number, grade: number, massKg: number, crr: number, cda: number): number {
  const needed = (v: number) =>
    (crr * massKg * G * v + 0.5 * AIR_DENSITY * cda * v ** 3 + massKg * G * grade * v) / DRIVETRAIN_EFFICIENCY
  let lo = 0.3
  let hi = 30
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (needed(mid) > watts) hi = mid
    else lo = mid
  }
  return (lo + hi) / 2
}

export interface ClimbTarget {
  climb: Climb
  watts: number
  /** Part de la FTP. */
  intensity: number
  durationS: number
}

export interface ClimbPlanInput {
  sport: Sport
  ftp: number | null | undefined
  weightKg: number | null | undefined
  /** Durée estimée de la sortie entière. */
  rideS: number
  effort: Effort
}

/** Une cible par col, dans l'ordre ; vide si le plan n'a pas de quoi être calculé. */
export function climbPlan(climbs: Climb[], { sport, ftp, weightKg, rideS, effort }: ClimbPlanInput): ClimbTarget[] {
  const bike = BIKE[sport]
  if (!bike || !ftp || ftp <= 0 || !weightKg || weightKg <= 0 || !(rideS > 0)) return []
  return climbs.map((climb) => {
    const grade = climb.lengthM > 0 ? climb.gain / climb.lengthM : 0
    // La durée dépend de la puissance, qui dépend de la durée : quelques tours suffisent.
    let durationS = 1200
    let intensity = 0
    for (let i = 0; i < 6; i++) {
      intensity = climbIntensity(rideS, durationS, effort)
      durationS = climb.lengthM / speedAtPower(intensity * ftp, grade, weightKg + bike.massKg, bike.crr, bike.cda)
    }
    return { climb, watts: Math.round((intensity * ftp) / 5) * 5, intensity, durationS: Math.round(durationS) }
  })
}
