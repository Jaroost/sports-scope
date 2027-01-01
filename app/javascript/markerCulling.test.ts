import { describe, expect, it } from 'vitest'
import { selectMarkers } from './markerCulling'

const bounds = { west: 0, south: 0, east: 10, north: 10 }
const at = (lng: number, extra = {}) => ({ lng, lat: 5, ...extra })

describe('selectMarkers', () => {
  it('garde la vue et sa marge, pas le reste', () => {
    expect([...selectMarkers([at(5), at(11), at(13)], bounds, 10)]).toEqual([0, 1])
  })

  it('plafonne en répartissant sur toute la liste', () => {
    const all = Array.from({ length: 100 }, (_, i) => at(i / 10))
    expect([...selectMarkers(all, bounds, 4)]).toEqual([0, 25, 50, 75])
  })

  it('ignore les masqués et pose toujours les épinglés', () => {
    const kept = selectMarkers([at(1, { hidden: true }), at(50, { pinned: true }), at(2), at(3)], bounds, 2)
    expect([...kept]).toEqual([1, 2])
  })
})
