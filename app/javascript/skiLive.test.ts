import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSkiLive } from './skiLive'

const day = { runs: 1, drop: 300, waitLast: 60, waitTotal: 60, waitAvg: 60, pistes: {} }
const respond = () => vi.fn(async () => new Response(JSON.stringify(day)))

describe('skiLive', () => {
  beforeEach(() => vi.stubGlobal('document', { querySelector: () => null }))
  afterEach(() => vi.unstubAllGlobals())

  it('cumule les envois et ne redemande pas sans point nouveau', async () => {
    vi.stubGlobal('CompressionStream', undefined)
    const fetch = respond()
    vi.stubGlobal('fetch', fetch)
    const publish = vi.fn()
    const live = createSkiLive(publish)

    await live.push([[1]], true)
    await live.push([[2]], false)
    await live.push([], false)

    expect(fetch).toHaveBeenCalledTimes(2)
    const body = (fetch.mock.calls[1] as unknown as [string, { body: string }])[1].body
    expect(JSON.parse(body).points).toEqual([[1], [2]])
    expect(publish).toHaveBeenCalledWith(day)
  })

  it('réessaie au passage suivant après un échec réseau', async () => {
    vi.stubGlobal('CompressionStream', undefined)
    const fetch = respond().mockRejectedValueOnce(new Error('hors ligne'))
    vi.stubGlobal('fetch', fetch)
    const publish = vi.fn()
    const live = createSkiLive(publish)

    await live.push([[1]], true)
    await live.push([], false)

    expect(publish).toHaveBeenCalledTimes(1)
  })
})
