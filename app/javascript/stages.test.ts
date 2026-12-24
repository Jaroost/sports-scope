import { describe, it, expect } from 'vitest'
import { buildStages, cumulative, equalTimeBoundaries, stageGpx } from './stages'
import type { Coord } from './routeHelpers'

const geom: Coord[] = Array.from({ length: 11 }, (_, i): Coord => [7, 46 + i * 0.01, 500 + i * 10])
// La seconde moitié est trois fois plus lente.
const times = geom.map((_, i) => (i <= 5 ? i * 100 : 500 + (i - 5) * 300))

describe('stages', () => {
  it('coupe à temps égal et non à distance égale', () => {
    const [cut] = equalTimeBoundaries(cumulative(geom), times, 2)
    expect(cut).toBeCloseTo(cumulative(geom)[7])
  })

  it('couvre tout le tracé sans trou', () => {
    const cum = cumulative(geom)
    const stages = buildStages(geom, times, [cum[7], cum[3]])
    expect(stages.map((s) => [s.fromIdx, s.toIdx])).toEqual([[0, 3], [3, 7], [7, 10]])
    expect(stages.reduce((n, s) => n + s.durationS, 0)).toBe(times[10])
  })

  it('ignore les bornes hors tracé ou en double', () => {
    const cum = cumulative(geom)
    expect(buildStages(geom, times, [0, cum[3], cum[3], 1e9])).toHaveLength(2)
  })

  it('écrit un GPX échappé de la seule étape', () => {
    const [stage] = buildStages(geom, times, [cumulative(geom)[3]])
    const gpx = stageGpx(geom, stage, 'A & B')
    expect(gpx).toContain('<name>A &amp; B</name>')
    expect(gpx.match(/<trkpt/g)).toHaveLength(4)
  })
})
