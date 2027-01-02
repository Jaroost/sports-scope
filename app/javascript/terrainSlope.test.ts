import { describe, expect, it } from 'vitest'
import { slopeFrom } from './terrainSlope'

describe('slopeFrom', () => {
  it('donne 45° face au nord quand le terrain descend vers le nord', () => {
    expect(slopeFrom(1000, 1000, 975, 1025, 1000)).toEqual({ slopeDeg: 45, aspectDeg: 0, altitudeM: 1000 })
  })

  it('oriente à l’est quand le terrain descend vers l’est', () => {
    expect(slopeFrom(990, 1010, 1000, 1000, 1000).aspectDeg).toBe(90)
  })
})
