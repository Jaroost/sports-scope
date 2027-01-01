import { describe, expect, it } from 'vitest'
import { NO_PROGRESS, advanceProgress, cumulativeGain, routeForShare, valueAt } from './liveProgress'
import { buildDistancesM } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'

// ~76 m entre deux points en longitude à cette latitude.
const at = (x: number, y = 0, ele: number | null = 500): Coord => [7 + x * 0.001, 47 + y * 0.001, ele]

function ride(route: Coord[], positions: Coord[]) {
  const cum = buildDistancesM(route)
  let state = NO_PROGRESS
  const seen = positions.map((p) => {
    state = advanceProgress(state, [p[0], p[1]] as LngLat, route, cum)
    return state.doneM
  })
  return { cum, seen, total: cum[cum.length - 1] }
}

describe('advanceProgress', () => {
  it('avance le long du tracé, entre les sommets compris', () => {
    const { seen, total } = ride([at(0), at(10)], [at(0), at(5)])
    expect(seen[1]).toBeCloseTo(total / 2, 0)
  })

  it("au départ d'une boucle, ne saute pas à l'arrivée", () => {
    const loop = [at(0), at(5), at(5, 5), at(0, 5), at(0)]
    expect(ride(loop, [at(0)]).seen[0]).toBe(0)
  })

  it('continue au retour d\'un aller-retour', () => {
    const route = [at(0), at(2), at(4), at(6), at(4), at(2), at(0)]
    const { seen, total } = ride(route, [at(0), at(2), at(4), at(6), at(4), at(2)])
    expect(seen[4]).toBeCloseTo((total * 8) / 12, 0)
    expect(seen[5]).toBeCloseTo((total * 10) / 12, 0)
  })

  it('garde le dernier avancement hors du tracé', () => {
    const { seen } = ride([at(0), at(10)], [at(3), at(4, 5)])
    expect(seen[1]).toBe(seen[0])
  })

  it('vise le début tant que le tracé n\'a pas été rejoint', () => {
    const loop = [at(0), at(5), at(5, 5), at(0, 5), at(0)]
    expect(ride(loop, [at(-40), at(-20), at(0)]).seen[2]).toBe(0)
  })
})

describe('dénivelé', () => {
  it('fait et restant se complètent', () => {
    const route = [at(0, 0, 500), at(1, 0, 600), at(2, 0, 550), at(3, 0, 650)]
    const gain = cumulativeGain(route)
    const cum = buildDistancesM(route)
    expect(gain).toEqual([0, 100, 100, 200])
    expect(valueAt(gain, cum, cum[1] / 2)).toBeCloseTo(50, 0)
    expect(valueAt(gain, cum, cum[3])).toBe(200)
  })
})

describe('routeForShare', () => {
  it("garde l'altitude le long d'une ligne droite", () => {
    const route = Array.from({ length: 101 }, (_, i) => at(i / 10, 0, 500 + (i === 50 ? 80 : 0)))
    const shared = routeForShare(route)
    expect(shared.length).toBeGreaterThan(10)
    const cum = buildDistancesM(shared as unknown as Coord[])
    const gaps = cum.slice(1).map((d, i) => d - cum[i])
    expect(Math.max(...gaps)).toBeLessThanOrEqual(51)
  })

  it("laisse en 2D un point sans altitude", () => {
    expect(routeForShare([at(0, 0, null), at(1)])[0]).toHaveLength(2)
  })
})
