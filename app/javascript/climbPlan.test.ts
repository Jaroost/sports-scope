import { describe, expect, it } from 'vitest'
import { climbIntensity, climbPlan, speedAtPower } from './climbPlan'
import type { Climb } from './routeHelpers'

const climb = (lengthM: number, gain: number): Climb =>
  ({ startIdx: 0, endIdx: 1, lengthM, gain, avgGrade: (gain / lengthM) * 100, category: null, startKm: 0, endKm: lengthM / 1000 })
const athlete = { sport: 'cycling' as const, ftp: 260, weightKg: 72, rideS: 4 * 3600, effort: 'normal' as const }

describe('plan d’effort', () => {
  it('monte plus fort un col court qu’un long, et une sortie courte qu’une longue', () => {
    expect(climbIntensity(7200, 300, 'normal')).toBeGreaterThanOrEqual(climbIntensity(7200, 5400, 'normal'))
    expect(climbIntensity(3600, 600, 'normal')).toBeGreaterThan(climbIntensity(6 * 3600, 600, 'normal'))
    expect(climbIntensity(7200, 600, 'hard')).toBeGreaterThan(climbIntensity(7200, 600, 'easy'))
  })

  it('estime une durée plausible à la puissance cible', () => {
    const [target] = climbPlan([climb(10_000, 700)], athlete)
    expect(target.watts % 5).toBe(0)
    expect(target.watts).toBeGreaterThan(180)
    expect(target.watts).toBeLessThan(240)
    // 10 km à 7 % vers 200 W : entre 45 et 75 minutes.
    expect(target.durationS).toBeGreaterThan(45 * 60)
    expect(target.durationS).toBeLessThan(75 * 60)
  })

  it('va moins vite quand la pente augmente', () => {
    expect(speedAtPower(200, 0.1, 80, 0.005, 0.32)).toBeLessThan(speedAtPower(200, 0.02, 80, 0.005, 0.32))
  })

  it('ne propose rien sans FTP, sans poids ou à pied', () => {
    const climbs = [climb(5000, 300)]
    expect(climbPlan(climbs, { ...athlete, ftp: null })).toEqual([])
    expect(climbPlan(climbs, { ...athlete, weightKg: 0 })).toEqual([])
    expect(climbPlan(climbs, { ...athlete, sport: 'hiking' })).toEqual([])
  })
})
