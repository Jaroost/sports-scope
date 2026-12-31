import { afterEach, describe, expect, it, vi } from 'vitest'
import { queuedFetch } from './brouterQueue'
import { clearLegCache, routeLegs } from './brouterLegs'

afterEach(() => vi.unstubAllGlobals())

const tick = () => new Promise((r) => setTimeout(r, 0))

// Chaque requête reste en vol jusqu'à `answer()`.
function heldFetch(response: () => unknown = () => ({ status: 200 })) {
  const held: Array<() => void> = []
  const fetchMock = vi.fn(() => new Promise((resolve) => held.push(() => resolve(response()))))
  vi.stubGlobal('fetch', fetchMock)
  const answer = async () => {
    while (held.length) {
      held.shift()!()
      await tick()
    }
  }
  return { fetchMock, answer }
}

describe('queuedFetch', () => {
  it('n’envoie pas plus de 3 requêtes à la fois', async () => {
    const { fetchMock, answer } = heldFetch()
    const all = Promise.all([1, 2, 3, 4, 5].map((i) => queuedFetch(`/b?${i}`)))
    await tick()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    await answer()
    await all
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('garde la place d’une requête envoyée puis annulée, et retire celle en attente', async () => {
    const { fetchMock, answer } = heldFetch()
    const abort = new AbortController()
    const dropped = [1, 2, 3, 4].map((i) => queuedFetch(`/b?${i}`, { signal: abort.signal }).catch((e) => e.name))
    await tick()
    abort.abort()
    const next = queuedFetch('/b?5')
    await tick()
    expect(await Promise.all(dropped)).toEqual(Array(4).fill('AbortError'))
    expect(fetchMock).toHaveBeenCalledTimes(3) // le moteur calcule encore les 3 premières
    await answer()
    await next
    expect(fetchMock).toHaveBeenCalledTimes(4) // la 4e n'est jamais partie
  })

  it('redemande un calcul abandonné par le watchdog', async () => {
    const killed = { status: 400, clone: () => ({ text: async () => 'operation killed by thread-priority-watchdog after 1 seconds' }) }
    const fetchMock = vi.fn().mockResolvedValueOnce(killed).mockResolvedValueOnce({ status: 200 })
    vi.stubGlobal('fetch', fetchMock)
    expect((await queuedFetch('/b')).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('tronçons demandés en même temps', () => {
  it('ne calcule qu’une fois, même si le premier demandeur abandonne', async () => {
    clearLegCache()
    const { fetchMock, answer } = heldFetch(() => ({
      ok: true,
      status: 200,
      json: async () => ({ features: [{ properties: {}, geometry: { coordinates: [[6, 46], [6.1, 46]] } }] }),
    }))
    const wps = [{ lng: 6, lat: 46 }, { lng: 6.1, lat: 46 }]
    const abort = new AbortController()
    const first = routeLegs(wps, 'trekking', abort.signal).catch((e) => e.name)
    const second = routeLegs(wps, 'trekking', new AbortController().signal)
    await tick()
    abort.abort()
    await answer()
    expect(await first).toBe('AbortError')
    expect((await second).geometry).toHaveLength(2)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
