// Suivi d'un chemin des cartes swisstopo qu'OSM (donc BRouter) ne connaît pas : on lit les
// lignes de la couche `transportation` des tuiles vectorielles `ch.swisstopo.base.vt`
// (swissTLM3D en Suisse), on en fait un graphe et on cherche le plus court chemin entre deux
// points. Le résultat est rangé dans le waypoint (`path`), cf. brouterLegs.ts.
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'
import { tileXY } from './terrainTiles'

const TILES = 'https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0'
const Z = 14
const MAX_TILES = 64
// Marge autour des deux points : un chemin en lacets sort largement de leur rectangle.
const MIN_MARGIN_M = 500
// Distance maximale entre un point d'étape et le chemin auquel on le raccroche.
const MAX_SNAP_M = 50
// Deux sommets plus proches que ceci sont le même nœud (raccords entre tuiles voisines).
const MERGE_M = 1.5
// Cul-de-sac à moins de ceci d'une ligne : embranchement sans sommet commun, on raccorde.
const JOIN_M = 2
const EXCLUDED = /rail|transit|ferry|aerialway|gondola|cable|pier|motorway|trunk|runway|taxiway/
// À longueur proche, on préfère le sentier à la route : c'est lui qu'on vient chercher.
const TRAILS = new Set(['path', 'track'])
const ROAD_PENALTY = 1.5
// Cap d'une branche d'embranchement : relevé à cette distance du nœud.
const BRANCH_M = 15
// Branche en cul-de-sac plus courte que ceci : débord de tracé, pas un embranchement.
const STUB_M = 8

// Coordonnées de travail : mètres locaux autour du point de départ.
type Pt = [number, number]
// `back` : pénalité dans le sens b → a, quand elle diffère de `factor`.
interface Edge { a: number; b: number; factor: number; back: number }

export class Graph {
  readonly nodes: Pt[] = []
  readonly edges: Edge[] = []
  private readonly cells = new Map<string, number[]>()

  node(p: Pt): number {
    const cx = Math.floor(p[0] / MERGE_M)
    const cy = Math.floor(p[1] / MERGE_M)
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (const i of this.cells.get(`${x},${y}`) ?? []) {
          if (Math.hypot(this.nodes[i][0] - p[0], this.nodes[i][1] - p[1]) <= MERGE_M) return i
        }
      }
    }
    const i = this.nodes.push(p) - 1
    const key = `${cx},${cy}`
    const cell = this.cells.get(key)
    if (cell) cell.push(i)
    else this.cells.set(key, [i])
    return i
  }

  edge(a: number, b: number, factor: number, back = factor): void {
    if (a !== b) this.edges.push({ a, b, factor, back })
  }

  /** Arête la plus proche de `p` (hors celles qui touchent `skip`), dans un rayon `max`. */
  nearest(p: Pt, max: number, skip = -1): { edge: Edge; point: Pt } | null {
    let best: { edge: Edge; point: Pt } | null = null
    let bestD = max
    for (const edge of this.edges) {
      if (edge.a === skip || edge.b === skip) continue
      const a = this.nodes[edge.a]
      const b = this.nodes[edge.b]
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const len2 = dx * dx + dy * dy
      const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0
      const point: Pt = [a[0] + t * dx, a[1] + t * dy]
      const d = Math.hypot(point[0] - p[0], point[1] - p[1])
      if (d <= bestD) { best = { edge, point }; bestD = d }
    }
    return best
  }

  /** Insère un nœud sur une arête, qui se retrouve coupée en deux. */
  split(edge: Edge, point: Pt): number {
    const n = this.node(point)
    if (n !== edge.a && n !== edge.b) {
      this.edges.push({ a: n, b: edge.b, factor: edge.factor, back: edge.back })
      edge.b = n
    }
    return n
  }

  joinDeadEnds(): void {
    const degree = new Array<number>(this.nodes.length).fill(0)
    for (const e of this.edges) { degree[e.a]++; degree[e.b]++ }
    for (let i = 0; i < degree.length; i++) {
      if (degree[i] !== 1) continue
      const hit = this.nearest(this.nodes[i], JOIN_M, i)
      if (hit) this.edge(i, this.split(hit.edge, hit.point), Math.max(hit.edge.factor, hit.edge.back))
    }
  }

  /**
   * Embranchements d'un chemin (suite de nœuds) : le point et le cap (degrés, 0 = nord)
   * de chaque branche que le chemin ne prend pas.
   */
  forks(path: number[]): Array<{ point: Pt; bearings: number[] }> {
    const adj = this.nodes.map(() => new Set<number>())
    for (const { a, b } of this.edges) {
      adj[a].add(b)
      adj[b].add(a)
    }
    const out: Array<{ point: Pt; bearings: number[] }> = []
    for (let i = 1; i < path.length - 1; i++) {
      const origin = this.nodes[path[i]]
      const bearings: number[] = []
      for (const first of adj[path[i]]) {
        if (first === path[i - 1] || first === path[i + 1]) continue
        let prev = path[i]
        let node = first
        let length = 0
        const seen = new Set([prev])
        for (;;) {
          length += Math.hypot(this.nodes[node][0] - this.nodes[prev][0], this.nodes[node][1] - this.nodes[prev][1])
          if (length >= BRANCH_M || seen.has(node)) break
          seen.add(node)
          const next = [...adj[node]].find((n) => n !== prev)
          if (next === undefined) break
          prev = node
          node = next
        }
        if (length < STUB_M && adj[node].size === 1) continue
        const [x, y] = this.nodes[node]
        bearings.push(Math.round((Math.atan2(x - origin[0], y - origin[1]) * 180) / Math.PI))
      }
      if (bearings.length) out.push({ point: origin, bearings })
    }
    return out
  }

  /** Dijkstra ; renvoie la suite des nœuds, ou null si les deux ne sont pas reliés. */
  shortest(from: number, to: number): number[] | null {
    const adj: Array<Array<[number, number]>> = this.nodes.map(() => [])
    for (const { a, b, factor, back } of this.edges) {
      const len = Math.hypot(this.nodes[a][0] - this.nodes[b][0], this.nodes[a][1] - this.nodes[b][1])
      adj[a].push([b, len * factor])
      adj[b].push([a, len * back])
    }
    const dist = new Array<number>(this.nodes.length).fill(Infinity)
    const prev = new Array<number>(this.nodes.length).fill(-1)
    const heap: Array<[number, number]> = [[0, from]]
    dist[from] = 0
    const push = (item: [number, number]) => {
      let i = heap.push(item) - 1
      while (i > 0) {
        const up = (i - 1) >> 1
        if (heap[up][0] <= item[0]) break
        heap[i] = heap[up]
        i = up
      }
      heap[i] = item
    }
    const pop = (): [number, number] => {
      const top = heap[0]
      const last = heap.pop()!
      if (heap.length) {
        let i = 0
        for (;;) {
          let c = 2 * i + 1
          if (c >= heap.length) break
          if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++
          if (heap[c][0] >= last[0]) break
          heap[i] = heap[c]
          i = c
        }
        heap[i] = last
      }
      return top
    }
    while (heap.length) {
      const [d, n] = pop()
      if (n === to) break
      if (d > dist[n]) continue
      for (const [m, w] of adj[n]) {
        if (d + w < dist[m]) {
          dist[m] = d + w
          prev[m] = n
          push([dist[m], m])
        }
      }
    }
    if (dist[to] === Infinity) return null
    const path: number[] = []
    for (let n = to; n !== -1; n = prev[n]) path.push(n)
    return path.reverse()
  }
}

// Découpe un segment au carré de la tuile : la marge que les tuiles partagent donnerait
// sinon des lignes en double, non raccordées.
function clip(a: Pt, b: Pt, size: number): [Pt, Pt] | null {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  let t0 = 0
  let t1 = 1
  for (const [p, q] of [[-dx, a[0]], [dx, size - a[0]], [-dy, a[1]], [dy, size - a[1]]]) {
    if (p === 0) {
      if (q < 0) return null
      continue
    }
    const t = q / p
    if (p < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
    if (t0 > t1) return null
  }
  return [[a[0] + t0 * dx, a[1] + t0 * dy], [a[0] + t1 * dx, a[1] + t1 * dy]]
}

export class SwissPathError extends Error {
  constructor(readonly reason: 'too_far' | 'unavailable' | 'no_path') {
    super(reason)
    this.name = 'SwissPathError'
  }
}

// Embranchement d'un chemin suivi : [lng, lat, cap d'une autre branche, …].
export type Fork = number[]

/**
 * Tracé [lng, lat] de `from` à `to` (extrémités comprises) le long des chemins swisstopo,
 * et les embranchements rencontrés, d'où sont tirées les indications de virage.
 */
export async function followSwissPath(from: LngLat, to: LngLat): Promise<{ path: LngLat[]; forks: Fork[] }> {
  const mPerLat = 111_320
  const mPerLng = mPerLat * Math.cos((from[1] * Math.PI) / 180)
  const local = (p: LngLat): Pt => [(p[0] - from[0]) * mPerLng, (p[1] - from[1]) * mPerLat]
  const geo = (p: Pt): LngLat => [from[0] + p[0] / mPerLng, from[1] + p[1] / mPerLat]

  const margin = Math.max(MIN_MARGIN_M, haversine(from, to) / 2)
  const nw = tileXY(Z, Math.min(from[0], to[0]) - margin / mPerLng, Math.max(from[1], to[1]) + margin / mPerLat)
  const se = tileXY(Z, Math.max(from[0], to[0]) + margin / mPerLng, Math.min(from[1], to[1]) - margin / mPerLat)
  const tiles: Array<[number, number]> = []
  if ((Math.floor(se.x) - Math.floor(nw.x) + 1) * (Math.floor(se.y) - Math.floor(nw.y) + 1) > MAX_TILES) {
    throw new SwissPathError('too_far')
  }
  for (let x = Math.floor(nw.x); x <= Math.floor(se.x); x++) {
    for (let y = Math.floor(nw.y); y <= Math.floor(se.y); y++) tiles.push([x, y])
  }

  const graph = new Graph()
  await Promise.all(tiles.map(async ([x, y]) => {
    const res = await fetch(`${TILES}/${Z}/${x}/${y}.pbf`).catch(() => null)
    // Une tuile manquante couperait le chemin ou en choisirait un autre : on renonce.
    if (!res?.ok) throw new SwissPathError('unavailable')
    const layer = new VectorTile(new Pbf(new Uint8Array(await res.arrayBuffer()))).layers.transportation
    if (!layer) return
    const size = layer.extent
    const toLocal = ([px, py]: Pt): Pt => {
      const n = 2 ** Z
      const lng = ((x + px / size) / n) * 360 - 180
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / size)) / n))) * 180) / Math.PI
      return local([lng, lat])
    }
    for (let i = 0; i < layer.length; i++) {
      const feature = layer.feature(i)
      if (feature.type !== 2) continue
      const kind = String(feature.properties.class ?? '')
      if (EXCLUDED.test(`${kind} ${feature.properties.subclass ?? ''}`)) continue
      const factor = TRAILS.has(kind) ? 1 : ROAD_PENALTY
      for (const line of feature.loadGeometry()) {
        for (let j = 1; j < line.length; j++) {
          const seg = clip([line[j - 1].x, line[j - 1].y], [line[j].x, line[j].y], size)
          if (seg) graph.edge(graph.node(toLocal(seg[0])), graph.node(toLocal(seg[1])), factor)
        }
      }
    }
  }))
  graph.joinDeadEnds()

  const snap = (p: LngLat): number => {
    const hit = graph.nearest(local(p), MAX_SNAP_M)
    if (!hit) throw new SwissPathError('no_path')
    return graph.split(hit.edge, hit.point)
  }
  const start = snap(from)
  const end = snap(to)
  const path = graph.shortest(start, end)
  if (!path) throw new SwissPathError('no_path')
  return {
    path: [from, ...path.map((n) => geo(graph.nodes[n])), to],
    forks: graph.forks(path).map((f) => [...geo(f.point), ...f.bearings]),
  }
}
