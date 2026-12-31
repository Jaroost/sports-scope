import { describe, it, expect, vi, afterEach } from 'vitest'
import { fetchImportantPlaces } from './builderPlaces'
import { routeStore } from './stores/routeStore'
import { placesStore } from './stores/placesStore'

// ~111 m par pas de 0.001° de latitude.
const northward = (steps: number) => Array.from({ length: steps + 1 }, (_, i) => [7, 46 + i * 0.001, 0] as [number, number, number])

async function search(geometry: [number, number, number][], lat: number) {
  routeStore.geometry.value = geometry
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true,
    json: async () => [{ name: 'Fournil', type: 'bakery', lat, lng: 7.001 }],
  })))
  await fetchImportantPlaces()
  return placesStore.importantPlaces.value.map((p) => Math.round(p.distanceM / 1000))
}

describe('fetchImportantPlaces', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('rattache un lieu à l’aller et au retour', async () => {
    const out = northward(200) // 22 km
    expect(await search([...out, ...out.slice(0, -1).reverse()], 46.05)).toEqual([6, 39])
  })

  it('ne compte qu’un passage près du demi-tour', async () => {
    const out = northward(200)
    expect(await search([...out, ...out.slice(0, -1).reverse()], 46.199)).toHaveLength(1)
  })
})
