import { describe, expect, it } from 'vitest'
import { analyseSupply, supplyGapThresholdM } from './resupply'

const stop = (distanceM: number, type = 'water') => ({ name: `p${distanceM}`, type, distanceM })

describe('analyseSupply', () => {
  it('signale le trou entre le départ et le premier ravitaillement', () => {
    const a = analyseSupply([stop(50_000)], 60_000, 35_000)
    expect(a.gaps).toHaveLength(1)
    expect(a.gaps[0]).toMatchObject({ fromM: 0, toM: 50_000, after: null })
    expect(a.longest?.lengthM).toBe(50_000)
  })

  it('signale le trou jusqu’à l’arrivée', () => {
    const a = analyseSupply([stop(10_000)], 60_000, 35_000)
    expect(a.gaps).toHaveLength(1)
    expect(a.gaps[0]).toMatchObject({ fromM: 10_000, toM: 60_000, before: null })
  })

  it('ne signale rien quand les ravitaillements sont rapprochés', () => {
    const a = analyseSupply([stop(20_000), stop(40_000, 'bakery')], 60_000, 35_000)
    expect(a.gaps).toEqual([])
    expect(a.longest).toBeNull()
  })

  it('ignore les POI qui ne ravitaillent pas, et ceux hors du tracé', () => {
    const a = analyseSupply([stop(30_000, 'viewpoint'), stop(90_000)], 60_000, 35_000)
    expect(a.stops).toEqual([])
    expect(a.gaps).toHaveLength(1)
  })

  it('trie les lieux par distance et retient le plus long trou', () => {
    const a = analyseSupply([stop(80_000), stop(30_000)], 140_000, 25_000)
    expect(a.stops.map((s) => s.distanceM)).toEqual([30_000, 80_000])
    expect(a.longest).toMatchObject({ fromM: 80_000, toM: 140_000 })
  })
})

describe('supplyGapThresholdM', () => {
  it('est plus court à pied qu’à vélo', () => {
    expect(supplyGapThresholdM('hiking')).toBeLessThan(supplyGapThresholdM('cycling'))
  })
})
