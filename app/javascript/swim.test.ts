import { describe, expect, it } from 'vitest'
import { formatPace100, groupSets, lengthStats, repsFromLaps, repsFromLengths, smoothSpeed, zoneTimes, type SwimData } from './swim'
import { buildSwim } from './fitImport'

const length = (start: number, duration: number, extra = {}) =>
  ({ start, duration, active: true, strokes: 20, stroke: 'freestyle', lap: 0, ...extra })

describe('swim', () => {
  const swim: SwimData = {
    pool_length: 25,
    lengths: [
      length(0, 20), length(20, 22),
      length(42, 15, { active: false, strokes: null, stroke: null }),
      length(57, 21, { lap: 1 }), length(78, 23, { lap: 1 }),
    ],
  }

  it('sépare les répétitions sur les pauses et compte le repos', () => {
    const reps = repsFromLengths(swim)
    expect(reps.map((r) => r.distance)).toEqual([50, 50])
    expect(reps[0].rest).toBe(15)
    expect(reps[0].strokes).toBe(40)
  })

  it('regroupe en séries avec allure et dérive', () => {
    const [set] = groupSets(repsFromLengths(swim))
    expect(set.count).toBe(2)
    expect(set.best).toBe(84)
    expect(set.worst).toBe(88)
    expect(set.rest).toBe(15)
    expect(set.fade).toBeCloseTo(4.76, 1)
  })

  it('calcule SWOLF et distance par coup de bras', () => {
    const stats = lengthStats(swim)
    expect(stats.count).toBe(4)
    expect(stats.swolf).toBeCloseTo(41.5)
    expect(stats.distancePerStroke).toBeCloseTo(1.25)
  })

  it('tire les répétitions des tours, les tours vides comptant en repos', () => {
    const reps = repsFromLaps([
      { distance: 100, moving_time: 90, elapsed_time: 95 },
      { distance: 0, moving_time: 0, elapsed_time: 20 },
      { distance: 100, moving_time: 92, elapsed_time: 92 },
    ])
    expect(reps.map((r) => r.rest)).toEqual([25, 0])
    expect(zoneTimes(reps, 91).find((z) => z.key === 'z4')!.distance).toBe(200)
  })

  it('formate et lisse', () => {
    expect(formatPace100(95.4)).toBe('1:35')
    expect(formatPace100(null)).toBe('–')
    expect(smoothSpeed([0, 2, 2, 0], [0, 10, 20, 30], 20)).toEqual([1, 4 / 3, 4 / 3, 1])
  })

  it('lit les longueurs d’un .fit', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString()
    const out = buildSwim({
      laps: [{ start_time: at(0) }, { start_time: at(40) }],
      lengths: [
        { start_time: at(0), total_timer_time: 20, total_strokes: 18, swim_stroke: 'breaststroke', length_type: 'active' },
        { start_time: at(40), total_timer_time: 10, length_type: 'idle' },
      ],
    }, { pool_length: 25 }, Date.parse(at(0)))
    expect(out!.lengths).toMatchObject([{ lap: 0, active: true, stroke: 'breaststroke' }, { lap: 1, active: false }])
    expect(buildSwim({ lengths: [] }, {}, 0)).toBeNull()
  })
})
