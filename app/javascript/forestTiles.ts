// Masque des forêts OSM (tuiles produites par poi-sync, deploy/osm-pois/forest.sh, et
// servies par ForestTilesController). Pixel : 0 pas de forêt, 1 résineux, 2 feuillus,
// 3 mixte ou non renseigné.
import { tileKey, tileXY } from './terrainTiles'

export const FOREST_ZOOM = 13
const URL_TEMPLATE = '/forest/{z}/{x}/{y}.png'
const MAX_CACHED = 400

export const FOREST_NONE = 0
export const FOREST_NEEDLE = 1
export const FOREST_BROAD = 2
export const FOREST_MIXED = 3
export type ForestClass = 0 | 1 | 2 | 3

/** `cls` vide = tuile sans aucune forêt (réponse 204). */
export type ForestTile = { cls: Uint8Array; size: number }
const EMPTY: ForestTile = { cls: new Uint8Array(0), size: 0 }

const cache = new Map<string, Promise<ForestTile | null>>()

function loadForestTile(x: number, y: number): Promise<ForestTile | null> {
  const key = tileKey(FOREST_ZOOM, x, y)
  let p = cache.get(key)
  if (p) {
    cache.delete(key)
    cache.set(key, p)
    return p
  }
  p = (async () => {
    try {
      const url = URL_TEMPLATE.replace('{z}', String(FOREST_ZOOM)).replace('{x}', String(x)).replace('{y}', String(y))
      const res = await fetch(url)
      if (res.status === 204) return EMPTY
      if (!res.ok) return null
      const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
      const canvas = document.createElement('canvas')
      canvas.width = bmp.width
      canvas.height = bmp.height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null
      ctx.drawImage(bmp, 0, 0)
      const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data
      const cls = new Uint8Array(bmp.width * bmp.height)
      for (let i = 0, j = 0; i < cls.length; i++, j += 4) cls[i] = rgba[j + 3] === 0 ? 0 : rgba[j]
      return { cls, size: bmp.width }
    } catch { return null }
  })()
  p.then((v) => { if (!v) cache.delete(key) })
  cache.set(key, p)
  while (cache.size > MAX_CACHED) {
    const oldest = cache.keys().next().value
    if (oldest == null) break
    cache.delete(oldest)
  }
  return p
}

export function forestTileKeyAt(lng: number, lat: number): string {
  const { x, y } = tileXY(FOREST_ZOOM, lng, lat)
  return tileKey(FOREST_ZOOM, Math.floor(x), Math.floor(y))
}

/** Charge les tuiles demandées ; une tuile introuvable (masque non publié, hors ligne) est absente du résultat. */
export async function loadForestTiles(keys: Iterable<string>, concurrency = 6): Promise<Map<string, ForestTile>> {
  const queue = [...keys]
  const loaded = new Map<string, ForestTile>()
  const worker = async () => {
    for (let k = queue.shift(); k != null; k = queue.shift()) {
      const [, x, y] = k.split('/').map(Number)
      const tile = await loadForestTile(x, y)
      if (tile) loaded.set(k, tile)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  return loaded
}

/** Classe de forêt au point, ou null si la tuile n'a pas pu être chargée. */
export function forestAt(loaded: Map<string, ForestTile>, lng: number, lat: number): ForestClass | null {
  const { x, y } = tileXY(FOREST_ZOOM, lng, lat)
  const tx = Math.floor(x)
  const ty = Math.floor(y)
  const tile = loaded.get(tileKey(FOREST_ZOOM, tx, ty))
  if (!tile) return null
  if (tile.size === 0) return FOREST_NONE
  const px = Math.min(tile.size - 1, Math.floor((x - tx) * tile.size))
  const py = Math.min(tile.size - 1, Math.floor((y - ty) * tile.size))
  return tile.cls[py * tile.size + px] as ForestClass
}
