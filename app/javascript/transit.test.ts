import { describe, it, expect } from 'vitest'
import { connectionsFrom, stationsFrom } from './transit'

describe('transit', () => {
  it('classe les arrêts par distance, latitude dans x', () => {
    const body = { stations: [
      { id: '2', name: 'Loin', coordinate: { x: 46.1, y: 7 } },
      { id: '1', name: 'Près', coordinate: { x: 46.001, y: 7 } },
      { id: null, name: 'Adresse', coordinate: { x: 46, y: 7 } },
    ] }
    const out = stationsFrom(body, [7, 46])
    expect(out.map((s) => s.name)).toEqual(['Près', 'Loin'])
    expect(out[0].distanceM).toBeLessThan(150)
  })

  it('lit les correspondances et écarte les incomplètes', () => {
    const body = { connections: [
      { from: { departure: '2026-01-02T08:04:00+0100', platform: '8' }, to: { arrival: '2026-01-02T08:23:00+0100' }, transfers: 1, products: ['IC'] },
      { from: {}, to: {} },
    ] }
    const out = connectionsFrom(body)
    expect(out).toHaveLength(1)
    expect((out[0].arrival.valueOf() - out[0].departure.valueOf()) / 60000).toBe(19)
  })
})
