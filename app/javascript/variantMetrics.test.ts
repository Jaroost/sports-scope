import { describe, expect, it } from 'vitest'
import { localMetrics } from './variantMetrics'
import { DEFAULT_SPEED_MODELS } from './speedModel'
import type { EdgeClass } from './surfaces'
import type { Coord } from './routeHelpers'

const coords: Coord[] = Array.from({ length: 4 }, (_, i) => [6 + i * 0.01, 46.5, 500] as Coord)
const ctx = { sport: 'cycling', speedKmh: 20, model: DEFAULT_SPEED_MODELS.cycling, departure: new Date('2026-07-01T08:00:00Z') }

describe('localMetrics', () => {
  it('donne la durée à l’allure demandée', () => {
    const m = localMetrics(coords, undefined, ctx)
    // ~2,3 km à 20 km/h ≈ 7 min.
    expect(m.durationS).toBeGreaterThan(300)
    expect(m.durationS).toBeLessThan(600)
    expect(m.paved).toBeUndefined()
  })

  it('tire revêtement et sérénité des classes de voie', () => {
    const classes: EdgeClass[] = [
      { surface: 'paved', way: 'cycleway' }, { surface: 'gravel', way: 'track' }, { surface: 'unpaved', way: 'path' },
    ]
    const m = localMetrics(coords, classes, ctx)
    expect(m.paved).toBeCloseTo(1 / 3, 1)
    expect(m.unpaved).toBeCloseTo(2 / 3, 1)
    expect(m.comfort).toBeCloseTo(1)
  })

  it('ignore des classes qui ne correspondent pas au tracé', () => {
    expect(localMetrics(coords, [{ surface: 'paved', way: 'road' }], ctx).paved).toBeUndefined()
  })
})
