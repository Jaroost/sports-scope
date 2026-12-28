import { describe, it, expect } from 'vitest'
import { slopeAspect, slopeDistances, legTerrain, type TerrainSample } from './tourTerrain'
import type { TourLeg } from './tourReport'

const leg = { dir: 'down', startIdx: 0, endIdx: 10 } as TourLeg
const sample = (idx: number, slope: number, aspect: number | null, sun: TerrainSample['sun']): TerrainSample =>
  ({ idx, dist: 40, slope, aspect, sun })

describe('slopeAspect', () => {
  it('oriente le versant vers le bas de la pente', () => {
    // Le terrain monte vers le sud : le versant regarde au nord, à 45°.
    const { slope, aspect } = slopeAspect(0, -1)
    expect(slope).toBeCloseTo(45)
    expect(aspect).toBe(0)
    expect(slopeAspect(-1, 0).aspect).toBe(2) // monte vers l'ouest : regarde à l'est
  })

  it('ne donne pas d’orientation au plat', () => {
    expect(slopeAspect(0.05, 0).aspect).toBeNull()
  })
})

describe('résumés par descente', () => {
  const samples = [sample(1, 20, 0, 'sun'), sample(2, 32, 0, 'shade'), sample(3, 41, 2, 'night'), sample(20, 50, 4, 'sun')]

  it('répartit la distance par tranche, sur la descente seulement', () => {
    expect(slopeDistances(samples, [leg])).toEqual([40, 0, 40, 0, 40])
  })

  it('donne pente max, orientation dominante et soleil de jour', () => {
    expect(legTerrain(samples, leg)).toEqual({ maxSlope: 41, aspect: 0, sunPct: 50 })
  })
})
