// Chemins parcourus mais absents de la carte : on compare la trace GPS d'une sortie aux lignes
// de la couche `transportation` des tuiles vectorielles swisstopo (les mêmes que `swissPaths.ts`)
// et on garde les portions restées loin de tout chemin connu. Chaque portion est nettoyée (lissage
// + simplification) et raccordée au réseau connu à ses extrémités, pour servir de guide à un
// tracé manuel dans iD / JOSM — jamais d'import tel quel : sous couvert, le GPS dérive de 10 à 20 m.
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'
import { tileXY } from './terrainTiles'

const TILES = 'https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0'
const Z = 14
const MAX_TILES = 200
// Au-delà de cette distance à tout chemin connu, un point est « hors carte ». Large : il
// absorbe la dérive GPS sous les arbres sans prendre un chemin voisin pour un chemin neuf.
export const OFF_MAP_M = 30
// Une portion plus courte est du bruit (traversée de clairière, dérive ponctuelle).
export const MIN_RUN_M = 100
// Trou toléré à l'intérieur d'une portion (quelques points retombés près d'un chemin).
const GAP_M = 40
// Rayon de raccord aux extrémités avec le réseau connu.
const SNAP_M = 60
const SMOOTH_HALF_WINDOW = 2
const SIMPLIFY_M = 3
const EXCLUDED = /rail|transit|ferry|aerialway|gondola|cable|pier|runway|taxiway/
const CELL_M = 60

export type Run = { from: number; to: number; path: LngLat[]; lengthM: number }

export class UnmappedTrailsError extends Error {
  constructor(readonly reason: 'outside' | 'too_large' | 'unavailable') {
    super(reason)
    this.name = 'UnmappedTrailsError'
  }
}

type Pt = [number, number]
type Seg = [number, number, number, number]

/** Rectangle approximatif de la Suisse : la couche n'existe qu'ici. */
export function insideSwitzerland(lat: number, lng: number): boolean {
  return lat > 45.8 && lat < 47.85 && lng > 5.9 && lng < 10.55
}

function pointSegDist(p: Pt, s: Seg): { d: number; q: Pt } {
  const dx = s[2] - s[0]
  const dy = s[3] - s[1]
  const len2 = dx * dx + dy * dy
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy) / len2)) : 0
  const q: Pt = [s[0] + t * dx, s[1] + t * dy]
  return { d: Math.hypot(q[0] - p[0], q[1] - p[1]), q }
}

class SegIndex {
  private readonly cells = new Map<string, Seg[]>()

  add(s: Seg): void {
    const x0 = Math.floor(Math.min(s[0], s[2]) / CELL_M)
    const x1 = Math.floor(Math.max(s[0], s[2]) / CELL_M)
    const y0 = Math.floor(Math.min(s[1], s[3]) / CELL_M)
    const y1 = Math.floor(Math.max(s[1], s[3]) / CELL_M)
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const k = `${x},${y}`
        const c = this.cells.get(k)
        if (c) c.push(s)
        else this.cells.set(k, [s])
      }
    }
  }

  /** Point le plus proche d'un segment connu dans un rayon `max` (au-delà : null). */
  nearest(p: Pt, max: number): { d: number; q: Pt } | null {
    const r = Math.ceil(max / CELL_M)
    const cx = Math.floor(p[0] / CELL_M)
    const cy = Math.floor(p[1] / CELL_M)
    let best: { d: number; q: Pt } | null = null
    for (let x = cx - r; x <= cx + r; x++) {
      for (let y = cy - r; y <= cy + r; y++) {
        for (const s of this.cells.get(`${x},${y}`) ?? []) {
          const hit = pointSegDist(p, s)
          if (hit.d <= max && (!best || hit.d < best.d)) best = hit
        }
      }
    }
    return best
  }
}

function simplify(points: Pt[], tol: number): Pt[] {
  if (points.length < 3) return points
  const keep = new Array<boolean>(points.length).fill(false)
  keep[0] = keep[points.length - 1] = true
  const stack: Array<[number, number]> = [[0, points.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let worst = -1
    let worstD = tol
    for (let i = a + 1; i < b; i++) {
      const d = pointSegDist(points[i], [...points[a], ...points[b]] as Seg).d
      if (d > worstD) { worst = i; worstD = d }
    }
    if (worst !== -1) {
      keep[worst] = true
      stack.push([a, worst], [worst, b])
    }
  }
  return points.filter((_, i) => keep[i])
}

/**
 * Portions de `latlng` (paires [lat, lng] du stream) qui s'écartent de plus de `OFF_MAP_M` de
 * tout chemin swisstopo sur au moins `MIN_RUN_M`. Lève `UnmappedTrailsError` hors Suisse, sur
 * une trace trop étendue ou si une tuile manque (une tuile absente ferait croire à un chemin neuf).
 */
export async function findUnmappedTrails(latlng: Array<[number, number]>): Promise<Run[]> {
  if (latlng.length < 2) return []
  const [lat0, lng0] = latlng[0]
  if (!insideSwitzerland(lat0, lng0)) throw new UnmappedTrailsError('outside')

  const mPerLat = 111_320
  const mPerLng = mPerLat * Math.cos((lat0 * Math.PI) / 180)
  const local = (lat: number, lng: number): Pt => [(lng - lng0) * mPerLng, (lat - lat0) * mPerLat]
  const geo = (p: Pt): LngLat => [lng0 + p[0] / mPerLng, lat0 + p[1] / mPerLat]

  // Seules les tuiles que la trace traverse (± la marge de raccord), pas son rectangle : une
  // longue sortie couvrirait des centaines de tuiles inutiles.
  const wanted = new Set<string>()
  const margin = SNAP_M
  for (const [lat, lng] of latlng) {
    if (!insideSwitzerland(lat, lng)) continue
    for (const [dy, dx] of [[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]]) {
      const t = tileXY(Z, lng + dx / mPerLng, lat + dy / mPerLat)
      wanted.add(`${Math.floor(t.x)},${Math.floor(t.y)}`)
    }
    if (wanted.size > MAX_TILES) throw new UnmappedTrailsError('too_large')
  }

  const index = new SegIndex()
  await Promise.all([...wanted].map(async (key) => {
    const [x, y] = key.split(',').map(Number)
    const res = await fetch(`${TILES}/${Z}/${x}/${y}.pbf`).catch(() => null)
    if (!res?.ok) throw new UnmappedTrailsError('unavailable')
    const layer = new VectorTile(new Pbf(new Uint8Array(await res.arrayBuffer()))).layers.transportation
    if (!layer) return
    const size = layer.extent
    const n = 2 ** Z
    const toLocal = (px: number, py: number): Pt => {
      const lng = ((x + px / size) / n) * 360 - 180
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / n))) * 180) / Math.PI
      return local(lat, lng)
    }
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i)
      if (feature.type !== 2) continue
      if (EXCLUDED.test(`${feature.properties.class ?? ''} ${feature.properties.subclass ?? ''}`)) continue
      for (const line of feature.loadGeometry()) {
        for (let j = 1; j < line.length; j++) {
          // Les tuiles partagent une marge : des doublons n'ont aucun effet sur une distance.
          index.add([...toLocal(line[j - 1].x, line[j - 1].y), ...toLocal(line[j].x, line[j].y)] as Seg)
        }
      }
    }
  }))

  const pts = latlng.map(([lat, lng]) => local(lat, lng))
  // Distance cumulée le long de la trace : les seuils sont en mètres, pas en nombre de points.
  const cum: number[] = [0]
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  }
  const off = pts.map((p, i) => insideSwitzerland(latlng[i][0], latlng[i][1]) && !index.nearest(p, OFF_MAP_M))

  // Regroupe les points hors carte ; un trou de moins de GAP_M n'interrompt pas la portion.
  const ranges: Array<[number, number]> = []
  let i = 0
  while (i < pts.length) {
    if (!off[i]) { i++; continue }
    let end = i
    for (let j = i + 1; j < pts.length && cum[j] - cum[end] <= GAP_M; j++) if (off[j]) end = j
    ranges.push([i, end])
    i = end + 1
  }

  const runs: Run[] = []
  for (const [from, to] of ranges) {
    if (cum[to] - cum[from] < MIN_RUN_M) continue
    // Lissage par moyenne glissante, puis simplification.
    const raw = pts.slice(from, to + 1)
    const smooth = raw.map((_, k): Pt => {
      const a = Math.max(0, k - SMOOTH_HALF_WINDOW)
      const b = Math.min(raw.length - 1, k + SMOOTH_HALF_WINDOW)
      let sx = 0
      let sy = 0
      for (let m = a; m <= b; m++) { sx += raw[m][0]; sy += raw[m][1] }
      return [sx / (b - a + 1), sy / (b - a + 1)]
    })
    // Les extrémités gardent leur place : on les raccorde au réseau connu juste après.
    smooth[0] = raw[0]
    smooth[smooth.length - 1] = raw[raw.length - 1]
    const path = simplify(smooth, SIMPLIFY_M)
    const head = index.nearest(path[0], SNAP_M)
    const tail = index.nearest(path[path.length - 1], SNAP_M)
    if (head) path.unshift(head.q)
    if (tail) path.push(tail.q)
    const lngLat = path.map(geo)
    let lengthM = 0
    for (let k = 1; k < lngLat.length; k++) lengthM += haversine(lngLat[k - 1], lngLat[k])
    runs.push({ from, to, path: lngLat, lengthM })
  }
  return runs
}

/** GPX d'une portion : une trace (`trk`), à glisser en fond de carte dans iD ou JOSM. */
export function runToGpx(run: Run, name: string): string {
  const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)
  const pts = run.path.map(([lng, lat]) => `<trkpt lat="${lat.toFixed(7)}" lon="${lng.toFixed(7)}"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Sports Scope" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(name)}</name><trkseg>${pts}</trkseg></trk></gpx>`
}

export function downloadGpx(run: Run, name: string): void {
  const blob = new Blob([runToGpx(run, name)], { type: 'application/gpx+xml' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/[^\w.-]+/g, '_') || 'chemin'}.gpx`
  a.click()
  URL.revokeObjectURL(url)
}
