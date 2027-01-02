import { describe, expect, it } from 'vitest'
import { pisteFeatures } from './skiPisteLayer'

describe('pisteFeatures', () => {
  it('colore chaque piste selon sa difficulté', () => {
    const coords: [number, number][] = [[7, 46], [7.01, 46.01]]
    const way = { name: null, ref: null, coords }
    const { features } = pisteFeatures([{ ...way, difficulty: 'easy' }, { ...way, difficulty: 'intermediate' }])
    expect(features.map((f) => f.properties.color)).toEqual(['#0d6efd', '#dc3545'])
    expect(features[0].geometry.coordinates).toEqual(coords)
  })
})
