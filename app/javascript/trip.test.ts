import { describe, expect, it } from 'vitest'
import { effortSeconds, daySpans, carryStages, departures, moveDay, normalizeStages, reverseStages, splitAt, stageCuts, toggleStage, tripPassage, type TripWaypoint } from './trip'
import type { Coord } from './routeHelpers'

const geom: Coord[] = Array.from({ length: 31 }, (_, i) => [7 + i * 0.001, 47, 500])
const wp = (i: number, stage?: string, date?: string): TripWaypoint =>
  ({ lng: geom[i][0], lat: 47, ...(stage ? { stage: { key: stage, ...(date ? { date } : {}) } } : {}) })
const keys = (wps: TripWaypoint[]) => wps.map((w) => w.stage?.key ?? null)

describe('jalons', () => {
  it('donne le jour 1 au premier point dès qu’il y a un jalon, et le retire ensuite', () => {
    const split = normalizeStages([], toggleStage([wp(0), wp(10), wp(20)], 1))
    expect(split[0].stage).toBeDefined()
    expect(keys(normalizeStages(split, toggleStage(split, 1)))).toEqual([null, null, null])
  })

  it('garde le jour 1 quand le premier point change', () => {
    const prev = [wp(0, 'a'), wp(10, 'b'), wp(20)]
    expect(keys(normalizeStages(prev, [wp(1), wp(0), wp(10, 'b'), wp(20)]))).toEqual(['a', null, 'b', null])
  })

  it('ne touche pas à un itinéraire sans jalon', () => {
    const plain = [wp(0), wp(10)]
    expect(normalizeStages([], plain)).toBe(plain)
  })

  it('en vue d’un jour, garde celui du premier point et lui seul', () => {
    const prev = [wp(0, 'a'), wp(10)]
    expect(keys(normalizeStages(prev, [wp(1), wp(10, 'x')], true))).toEqual(['a', null])
  })

  it('inverse les jours et laisse le calendrier en place', () => {
    const original = [wp(0, 'a', '2027-05-01'), wp(10, 'b', '2027-05-03'), wp(20)]
    const reversed = reverseStages(original, [wp(20), wp(10), wp(0)])
    expect(reversed.map((w) => w.stage && [w.stage.key, w.stage.date]))
      .toEqual([['b', '2027-05-01'], ['a', '2027-05-03'], undefined])
  })

  it('reporte un jalon dont le point a disparu', () => {
    const next = carryStages([wp(0, 'a'), wp(10, 'b'), wp(20)], [wp(0, 'a'), wp(9), wp(15), wp(20)])
    expect(keys(next)).toEqual(['a', 'b', null, null])
  })

  it('découpe la géométrie en insérant les points manquants', () => {
    const split = normalizeStages([], splitAt([wp(0), wp(30)], geom, [10, 20]))
    expect(split).toHaveLength(4)
    expect(stageCuts(split, geom)).toEqual([10, 20])
  })
})

describe('calendrier', () => {
  it('date tous les jours à partir du premier', () => {
    expect(moveDay([undefined, undefined, undefined], 0, '2027-05-30')).toEqual(['2027-05-30', '2027-05-31', '2027-06-01'])
  })

  it('décale la suite en conservant les pauses', () => {
    expect(moveDay(['2027-05-01', '2027-05-02', '2027-05-04'], 1, '2027-05-05')).toEqual(['2027-05-01', '2027-05-05', '2027-05-07'])
  })

  it('refuse de passer avant la veille', () => {
    expect(moveDay(['2027-05-01', '2027-05-02'], 1, '2027-05-01')).toBeNull()
  })

  it('fait repartir chaque jour à son heure', () => {
    const starts = departures([{ key: 'a', date: '2027-05-01', time: '08:00' }, { key: 'b' }], new Date())
    expect(tripPassage([0, 100, 200, 300], [2], starts)).toEqual([0, 100, 200, 86_400 + 3600 + 100])
  })
})

describe('daySpans', () => {
  const geom: [number, number, number][] = [[6, 46, 400], [6.1, 46, 500], [6.2, 46, 450], [6.3, 46, 480]]
  const cum = [0, 8, 16, 24]

  it('donne l’étendue et le D+ de chaque jour', () => {
    expect(daySpans([2], cum, geom)).toEqual([
      { day: 0, fromKm: 0, toKm: 16, gain: 100 },
      { day: 1, fromKm: 16, toKm: 24, gain: 30 },
    ])
  })

  it('ignore un jalon posé sur l’arrivée', () => {
    expect(daySpans([3], cum, geom)).toEqual([{ day: 0, fromKm: 0, toKm: 24, gain: 130 }])
  })
})

describe('effortSeconds', () => {
  it('ne corrige que les jours dont l’effort est réglé', () => {
    const out = effortSeconds([0, 100, 200, 300], [1], [undefined, 'easy'])
    expect(out[1]).toBe(100)
    expect(out[3]).toBeCloseTo(100 + 200 / 0.9)
  })
})
