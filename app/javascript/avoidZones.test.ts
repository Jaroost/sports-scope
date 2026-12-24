import { describe, expect, it, vi } from 'vitest'
import { avoidZones, circleRing, fetchBrouter, nogosParam, zoneAt } from './avoidZones'
import { haversine } from './routeHelpers'

const zone = (id: string, radius_m: number) => ({ id, name: '', lng: 6.9, lat: 46.99, radius_m })

describe('zones à éviter', () => {
  it('compose le paramètre nogos, zones du compte puis blocages de passage', async () => {
    avoidZones.value = []
    expect(await nogosParam([])).toBe('')
    avoidZones.value = [zone('a', 100)]
    expect(await nogosParam([[7, 47]], ['7,47,250'])).toBe('&nogos=6.900000,46.990000,100|7,47,250')
    avoidZones.value = []
  })

  it('écarte les zones qui contiennent un point de la requête', async () => {
    avoidZones.value = [zone('a', 100)]
    expect(await nogosParam([[6.9, 46.99], [7, 47]])).toBe('')
    expect(await nogosParam([[6.95, 46.99], [7, 47]])).toContain('nogos=')
    avoidZones.value = []
  })

  it('relance sans les zones proches quand BRouter refuse le point accroché', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return url.includes('nogos=')
        ? new Response('last wpt in restricted area', { status: 400 })
        : new Response('{}', { status: 200 })
    })
    avoidZones.value = [zone('a', 100)]
    // Arrivée à environ 150 m de la zone : hors d'elle, mais dans la marge d'accrochage.
    const res = await fetchBrouter('/brouter?x=1', [[6.902, 46.99], [7, 47]])
    expect(res.status).toBe(200)
    expect(calls).toHaveLength(2)
    avoidZones.value = []
    vi.unstubAllGlobals()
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
