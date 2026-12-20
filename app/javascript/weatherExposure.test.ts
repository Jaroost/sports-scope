import { describe, expect, it } from 'vitest'
import { computeWeatherExposure } from './weatherExposure'
import type { WindField } from './windExposure'
import type { Coord } from './routeHelpers'

const geom: Coord[] = Array.from({ length: 5 }, (_, i) => [6 + i * 0.01, 46.5, 500] as Coord)
const departure = new Date('2026-07-01T08:00:00Z')
const t0 = departure.valueOf() / 1000
const hours = [0, 1, 2, 3, 4].map((h) => t0 + h * 3600)

function field(precip: number[], code: number[] = precip.map(() => 0), temp = precip.map(() => 15)): WindField {
  return {
    points: [{
      at: [6.02, 46.5],
      series: { times: hours, speed: [], direction: [], precip, code, temp },
    }],
  }
}
// ~3 km/h : 4 arêtes de 760 m se parcourent en ~1 h chacune.
const times = [0, 3600, 7200, 10800, 14400]

describe('computeWeatherExposure', () => {
  it('classe la pluie par cumul horaire', () => {
    const w = computeWeatherExposure(geom, departure, 0.76 * 3.6 / 3.6, field([0, 0.5, 2, 6, 0]), times)
    expect(w.states.slice(0, 4)).toEqual(['dry', 'light', 'rain', 'heavy'])
  })

  it('un code d’orage l’emporte sur le cumul', () => {
    const w = computeWeatherExposure(geom, departure, 10, field([0, 0, 0, 0, 0], [0, 0, 96, 0, 0]), times)
    expect(w.states[2]).toBe('storm')
    expect(w.shares.storm).toBeGreaterThan(0)
  })

  it('relève les températures extrêmes et la distance mouillée', () => {
    const w = computeWeatherExposure(geom, departure, 10, field([0, 2, 2, 0, 0], undefined, [10, 12, 18, 20, 20]), times)
    expect(w.tempMin).toBeCloseTo(10)
    expect(w.tempMax).toBeCloseTo(20)
    expect(w.wetM).toBeGreaterThan(1000)
    expect(w.firstWetIdx).toBe(1)
  })

  it('reste « inconnu » sans données de pluie', () => {
    const f: WindField = { points: [{ at: [6.02, 46.5], series: { times: hours, speed: [], direction: [] } }] }
    expect(computeWeatherExposure(geom, departure, 10, f, times).states.every((s) => s === 'unknown')).toBe(true)
  })
})
