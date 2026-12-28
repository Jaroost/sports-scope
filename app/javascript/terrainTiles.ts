// Lecture d'altitudes dans les tuiles terrarium (AWS, les mêmes que la 3D des cartes),
// côté JS et sans moteur de carte : détection de sommet en navigation libre
// (freeClimbSummit.ts), calcul soleil / ombre (sunExposure.ts) et altitudes d'un
// itinéraire à points libres (RouteBuilder.vue).
//
// Les tuiles sont décodées une fois en altitudes (Float32Array) et gardées en mémoire,
// toutes zooms confondues, dans la limite de MAX_CACHED (les plus anciennes sortent).

import { haversine } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'

const TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
const MAX_CACHED = 400

export type TerrainTile = { ele: Float32Array; size: number }

const cache = new Map<string, Promise<TerrainTile | null>>()

export function tileKey(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`
}

/** Position fractionnaire (en tuiles) d'un point au zoom z. */
export function tileXY(z: number, lng: number, lat: number): { x: number; y: number } {
  const n = 2 ** z
  const x = ((lng + 180) / 360) * n
  const latR = (lat * Math.PI) / 180
  const y = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n
  return { x, y }
}

/** Clé de la tuile qui contient le point au zoom z. */
export function tileKeyAt(z: number, lng: number, lat: number): string {
  const { x, y } = tileXY(z, lng, lat)
  return tileKey(z, Math.floor(x), Math.floor(y))
}

export function loadTerrainTile(z: number, x: number, y: number): Promise<TerrainTile | null> {
  const key = tileKey(z, x, y)
  let p = cache.get(key)
  if (p) {
    // Réinsertion : la tuile redevient la plus récente pour l'éviction.
    cache.delete(key)
    cache.set(key, p)
    return p
  }
  p = (async () => {
    try {
      const url = TILES.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
      const res = await fetch(url)
      if (!res.ok) return null
      const bmp = await createImageBitmap(await res.blob())
      const canvas = document.createElement('canvas')
      canvas.width = bmp.width
      canvas.height = bmp.height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null
      ctx.drawImage(bmp, 0, 0)
      const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data
      const ele = new Float32Array(bmp.width * bmp.height)
      for (let i = 0, j = 0; i < ele.length; i++, j += 4) {
        ele[i] = rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256 - 32768
      }
      return { ele, size: bmp.width }
    } catch { return null }
  })()
  // Un échec ne doit pas rester en cache : on retentera au prochain appel.
  p.then((v) => { if (!v) cache.delete(key) })
  cache.set(key, p)
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next().value
    if (oldest == null) break
    cache.delete(oldest)
  }
  return p
}

/** Charge un ensemble de tuiles (clés `z/x/y`), quelques-unes à la fois. */
export async function loadTerrainTiles(keys: Iterable<string>, concurrency = 6): Promise<Map<string, TerrainTile>> {
  const queue = [...keys]
  const loaded = new Map<string, TerrainTile>()
  const worker = async () => {
    for (let k = queue.shift(); k != null; k = queue.shift()) {
      const [z, x, y] = k.split('/').map(Number)
      const tile = await loadTerrainTile(z, x, y)
      if (tile) loaded.set(k, tile)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  return loaded
}

/** Altitude (m) au pixel le plus proche, depuis des tuiles déjà chargées ; null si absente. */
export function elevationAt(loaded: Map<string, TerrainTile>, z: number, lng: number, lat: number): number | null {
  const { x, y } = tileXY(z, lng, lat)
  const tx = Math.floor(x)
  const ty = Math.floor(y)
  const tile = loaded.get(tileKey(z, tx, ty))
  if (!tile) return null
  const px = Math.min(tile.size - 1, Math.floor((x - tx) * tile.size))
  const py = Math.min(tile.size - 1, Math.floor((y - ty) * tile.size))
  return tile.ele[py * tile.size + px]
}

// Zoom et pas d'échantillonnage du profil d'un itinéraire. Le pas évite que le bruit du
// modèle de terrain, lu à chaque sommet du tracé, gonfle le dénivelé.
const PROFILE_Z = 12
const PROFILE_STEP_M = 100

/** Altitude interpolée entre les quatre pixels voisins (sans marches d'un pixel à l'autre). */
export function smoothElevationAt(loaded: Map<string, TerrainTile>, z: number, lng: number, lat: number): number | null {
  const { x, y } = tileXY(z, lng, lat)
  const tx = Math.floor(x)
  const ty = Math.floor(y)
  const tile = loaded.get(tileKey(z, tx, ty))
  if (!tile) return null
  // Aux bords de la tuile on reste sur le dernier pixel : pas besoin de la voisine.
  const max = tile.size - 1
  const px = Math.max(0, Math.min(max, (x - tx) * tile.size - 0.5))
  const py = Math.max(0, Math.min(max, (y - ty) * tile.size - 0.5))
  const x0 = Math.floor(px)
  const y0 = Math.floor(py)
  const x1 = Math.min(max, x0 + 1)
  const y1 = Math.min(max, y0 + 1)
  const at = (i: number, j: number) => tile.ele[j * tile.size + i]
  const top = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * (px - x0)
  const bottom = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * (px - x0)
  return top + (bottom - top) * (py - y0)
}

/**
 * Altitude de chaque sommet d'un tracé : le relief est lu tous les PROFILE_STEP_M puis
 * interpolé selon la distance. Rejette si une tuile manque (profil troué = dénivelé faux).
 */
export async function routeElevations(coords: Coord[]): Promise<number[]> {
  const dist = [0]
  for (let i = 1; i < coords.length; i++) dist.push(dist[i - 1] + haversine(coords[i - 1], coords[i]))

  const samples: number[] = [0]
  for (let i = 1; i < coords.length; i++) {
    if (i === coords.length - 1 || dist[i] - dist[samples[samples.length - 1]] >= PROFILE_STEP_M) samples.push(i)
  }

  const points: LngLat[] = samples.map((i) => [coords[i][0], coords[i][1]])
  const keys = new Set(points.map((p) => tileKeyAt(PROFILE_Z, p[0], p[1])))
  const tiles = await loadTerrainTiles(keys)
  if (tiles.size < keys.size) throw new Error('terrain tiles unavailable')
  const ele = points.map((p) => smoothElevationAt(tiles, PROFILE_Z, p[0], p[1]) as number)

  let s = 0
  return dist.map((d) => {
    while (s < samples.length - 2 && d > dist[samples[s + 1]]) s++
    const next = Math.min(s + 1, samples.length - 1)
    const span = dist[samples[next]] - dist[samples[s]]
    const f = span > 0 ? (d - dist[samples[s]]) / span : 0
    return ele[s] + (ele[next] - ele[s]) * f
  })
}
