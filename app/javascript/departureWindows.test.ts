import { describe, it, expect } from 'vitest'
import { departureCandidates, rateTrip, rateWindow, scoreOf, thinTrack, WINDOW_DAYS, WINDOW_HOURS } from './departureWindows'
import type { Coord } from './routeHelpers'

const calm = { headShare: 0, wind: 0, wetShare: 0, storm: false, nightShare: 0, tempMin: 15, tempMax: 20 }
// Plein nord, ~11 km.
const geom: Coord[] = [[7, 46, 500], [7, 46.05, 500], [7, 46.1, 500]]
const times = [0, 900, 1800]

function field(departure: Date, direction: number, precip = 0) {
  const t0 = departure.valueOf() / 1000
  const series = { times: [t0, t0 + 3600], speed: [30, 30], direction: [direction, direction], temp: [18, 18], precip: [precip, precip], code: [0, 0] }
  return { points: [{ at: [7, 46] as [number, number], series }] }
}

describe('departureWindows', () => {
  it('note au mieux un créneau sec et sans vent', () => {
    expect(scoreOf(calm)).toBe(100)
    expect(scoreOf({ ...calm, storm: true, wetShare: 1 })).toBe(0)
  })

  it('préfère le vent dans le dos au vent de face, et le sec à la pluie', () => {
    const noon = new Date(2026, 5, 15, 12)
    const head = rateWindow(geom, times, noon, 22, field(noon, 0))!
    const tail = rateWindow(geom, times, noon, 22, field(noon, 180))!
    const rain = rateWindow(geom, times, noon, 22, field(noon, 180, 2))!
    expect(tail.score).toBeGreaterThan(head.score)
    expect(tail.score).toBeGreaterThan(rain.score)
  })

  it('ne note pas un créneau sans prévision', () => {
    const noon = new Date(2026, 5, 15, 12)
    expect(rateWindow(geom, times, new Date(2026, 5, 20, 12), 22, field(noon, 0))).toBeNull()
  })

  it('note un voyage jour par jour, et pas sans la prévision de chacun', () => {
    const noon = new Date(2026, 5, 15, 12)
    const next = new Date(2026, 5, 16, 12)
    const one = field(noon, 180)
    const two = field(next, 0)
    const series = one.points[0].series
    for (const key of ['times', 'speed', 'direction', 'temp', 'precip', 'code'] as const) series[key].push(...two.points[0].series[key])
    const days = [{ geom, times, offset: 0 }, { geom, times, offset: 1 }]
    const trip = rateTrip(days, noon, 22, one)!
    expect(trip.days[0].score).toBeGreaterThan(trip.days[1].score)
    expect(trip.score).toBe(Math.round((trip.days[0].score + trip.days[1].score) / 2))
    expect(rateTrip(days, next, 22, one)).toBeNull()
  })

  it('ne propose que des heures à venir', () => {
    const now = new Date(2026, 5, 15, 12, 30)
    const all = departureCandidates(now)
    expect(all.every((d) => d > now)).toBe(true)
    expect(all).toHaveLength(WINDOW_DAYS * WINDOW_HOURS.length - 3)
  })

  it('allège le tracé en gardant ses extrémités', () => {
    const long = Array.from({ length: 1000 }, (_, i): Coord => [7, 46 + i / 1e4, 500])
    const thin = thinTrack(long, long.map((_, i) => i), 100)
    expect(thin.geom).toHaveLength(100)
    expect(thin.times[99]).toBe(999)
  })
})
