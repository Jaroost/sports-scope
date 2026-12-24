import { describe, expect, it } from 'vitest'
import { buildRoadbook, cumulativeM, sunEvents, thinSupply } from './roadbook'
import type { Coord } from './routeHelpers'

// 11 sommets d'environ 1,1 km vers le nord, qui montent de 20 m à chaque pas.
const geom: Coord[] = Array.from({ length: 11 }, (_, i) => [6.9, 46.9 + i * 0.01, 400 + i * 20])
const times = geom.map((_, i) => i * 600)

describe('feuille de route', () => {
  it('ordonne les lignes et leur donne heure et dénivelé', () => {
    const total = cumulativeM(geom)[10]
    const rows = buildRoadbook(geom, times, [
      { distM: total + 500, kind: 'finish', label: 'Arrivée' },
      { distM: 0, kind: 'start', label: 'Départ' },
      { distM: total / 2, kind: 'supply', label: 'Fontaine' },
    ])

    expect(rows.map((r) => r.label)).toEqual(['Départ', 'Fontaine', 'Arrivée'])
    expect(rows[0].timeS).toBe(0)
    expect(rows[2].distM).toBe(total)
    expect(rows[2].timeS).toBe(6000)
    expect(rows[2].gainM).toBeGreaterThan(rows[1].gainM)
  })

  it('signale le coucher du soleil pendant la sortie', () => {
    // 21 décembre, 15 h 30 à Neuchâtel (UTC+1) : le soleil se couche vers 16 h 45.
    const events = sunEvents(geom, cumulativeM(geom), times, new Date('2026-12-21T14:30:00Z'))
    expect(events.map((e) => e.kind)).toEqual(['sunset'])
    expect(events[0].distM).toBeGreaterThan(0)
  })

  it('ne garde qu’un ravitaillement du même type par secteur', () => {
    const stops = [{ distM: 0, type: 'water' }, { distM: 500, type: 'water' }, { distM: 600, type: 'food' }, { distM: 2500, type: 'water' }]
    expect(thinSupply(stops).map((s) => s.distM)).toEqual([0, 600, 2500])
  })
})
