import { describe, expect, it } from 'vitest'
import { matchPiste } from './skiPisteNow'
import type { PisteWay } from './skiPisteNow'

const way = (name: string | null, coords: [number, number][]): PisteWay =>
  ({ difficulty: 'easy', name, ref: null, coords })

describe('matchPiste', () => {
  // ~111 m par millième de degré de latitude.
  const top = way('Bleue', [[7, 46.01], [7, 46.005]])
  const bottom = way('Bleue', [[7, 46.005], [7, 46]])
  const other = way('Rouge', [[7.01, 46.01], [7.01, 46]])

  it('additionne les tronçons de même nom jusqu’au bas', () => {
    const m = matchPiste([7.0001, 46.0075], [top, bottom, other])
    expect(m?.way.name).toBe('Bleue')
    expect(m?.distM).toBeGreaterThan(800)
    expect(m?.distM).toBeLessThan(870)
    expect(m?.end).toEqual([7, 46])
  })

  it('rend null hors piste', () => {
    expect(matchPiste([7.005, 46.005], [top, bottom, other])).toBeNull()
  })
})
