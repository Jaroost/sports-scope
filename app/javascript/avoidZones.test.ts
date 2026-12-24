import { describe, expect, it } from 'vitest'
import { avoidZones, circleRing, nogosParam, zoneAt } from './avoidZones'
import { haversine } from './routeHelpers'

const zone = (id: string, radius_m: number) => ({ id, name: '', lng: 6.9, lat: 46.99, radius_m })

describe('zones à éviter', () => {
  it('compose le paramètre nogos, zones du compte puis blocages de passage', async () => {
    avoidZones.value = []
    expect(await nogosParam()).toBe('')
    avoidZones.value = [zone('a', 100)]
    expect(await nogosParam(['7,47,250'])).toBe('&nogos=6.900000,46.990000,100|7,47,250')
    avoidZones.value = []
  })

  it('trouve la plus petite zone contenant un point', () => {
    const zones = [zone('grande', 500), zone('petite', 100)]
    expect(zoneAt(zones, 6.9, 46.99)?.id).toBe('petite')
    expect(zoneAt(zones, 6.9, 46.9925)?.id).toBe('grande')
    expect(zoneAt(zones, 6.9, 47.1)).toBeNull()
  })

  it('dessine un contour fermé au bon rayon', () => {
    const ring = circleRing(6.9, 46.99, 250)
    expect(ring[0]).toEqual(ring[ring.length - 1])
    for (const p of ring) expect(Math.abs(haversine([6.9, 46.99], p) - 250)).toBeLessThan(2)
  })
})
