// Fermetures temporaires des itinéraires balisés suisses (travaux, éboulements…), publiées par
// l'OFROU sur geo.admin.ch. Seuls les tronçons `closed_way` sont des fermetures : les `detour`
// sont les contournements proposés, les signaler inverserait l'alerte. Suisse et Liechtenstein
// seulement, et « en cours aujourd'hui » : la source ne date pas la fin de façon exploitable.
import type { Coord, LngLat } from './routeHelpers'
import type { Sport } from './userPreferences'
import type { RawClosure } from './roadClosures'

const LAYERS: Partial<Record<Sport, string[]>> = {
  hiking: ['wanderland'],
  cycling: ['veloland'],
  mtb: ['mountainbikeland', 'veloland'],
}
const PAGE = 200
const MAX_PAGES = 3

export function trailClosuresFrom(results: any[]): RawClosure[] {
  return results.flatMap((f) => {
    const p = f?.properties ?? {}
    const coords = f?.geometry?.coordinates
    if (p.sperrungen_type !== 'closed_way' || f.geometry?.type !== 'LineString' || !(coords?.length >= 2)) return []
    const note = [p.reason_fr, p.duration_fr].filter(Boolean).join(', ')
    return [{
      mode: 'temporary' as const, from: [1, 1] as [number, number], to: [12, 31] as [number, number],
      approx: false, highway: '', name: p.title_fr || null, note, coords: coords as LngLat[],
    }]
  })
}

const cache = new Map<string, RawClosure[]>()

/** null si le service est injoignable. */
export async function fetchTrailClosures(geom: Coord[], sport: Sport, signal?: AbortSignal): Promise<RawClosure[] | null> {
  const layers = LAYERS[sport]
  if (!layers) return []
  const lngs = geom.map((c) => c[0]), lats = geom.map((c) => c[1])
  const box = [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)].map((v) => v.toFixed(3)).join(',')
  const out: RawClosure[] = []
  for (const layer of layers) {
    const key = `${layer}:${box}`
    let found = cache.get(key)
    if (!found) {
      const results: any[] = []
      for (let page = 0; page < MAX_PAGES; page++) {
        const query = new URLSearchParams({
          geometryType: 'esriGeometryEnvelope', geometry: box, mapExtent: box, imageDisplay: '1000,1000,96',
          tolerance: '0', sr: '4326', geometryFormat: 'geojson', limit: String(PAGE), offset: String(page * PAGE),
          layers: `all:ch.astra.${layer}-sperrungen_umleitungen`,
        })
        try {
          const res = await fetch(`https://api3.geo.admin.ch/rest/services/api/MapServer/identify?${query}`, { signal })
          if (!res.ok) return null
          const batch = (await res.json()).results ?? []
          results.push(...batch)
          if (batch.length < PAGE) break
        } catch (e: any) {
          if (e?.name === 'AbortError') throw e
          return null
        }
      }
      found = trailClosuresFrom(results)
      cache.set(key, found)
      if (cache.size > 8) cache.delete(cache.keys().next().value as string)
    }
    out.push(...found)
  }
  return out
}
