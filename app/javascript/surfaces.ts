// Revêtement et type de voie d'un tracé, d'après les tags OSM que BRouter renvoie avec
// chaque tronçon (cf. parseRuns, routingDebug.ts).
import { haversine } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'

export type Surface = 'paved' | 'gravel' | 'unpaved' | 'unknown'
export type WayType = 'road' | 'street' | 'cycleway' | 'track' | 'path' | 'other'

export const SURFACES: readonly Surface[] = ['paved', 'gravel', 'unpaved', 'unknown']
export const WAY_TYPES: readonly WayType[] = ['road', 'street', 'cycleway', 'track', 'path', 'other']

export const SURFACE_COLORS: Record<Surface, string> = {
  paved: '#2563eb',
  gravel: '#f59e0b',
  unpaved: '#92400e',
  unknown: '#9ca3af',
}

export const WAY_COLORS: Record<WayType, string> = {
  road: '#ef4444',
  street: '#60a5fa',
  cycleway: '#22c55e',
  track: '#b45309',
  path: '#a16207',
  other: '#9ca3af',
}

export interface TaggedWay {
  coords: LngLat[]
  tags: Record<string, string>
}

export interface EdgeClass {
  surface: Surface
  way: WayType
}

const PAVED = /^(paved|asphalt|concrete|paving_stones|sett|cobblestone|unhewn_cobblestone|chipseal|metal|wood|bricks?)(:|$)/
const GRAVEL = /^(gravel|fine_gravel|compacted|pebblestone)(:|$)/
const UNPAVED = /^(unpaved|ground|dirt|earth|grass|grass_paver|sand|mud|rock|stone|woodchips|snow|ice)(:|$)/

function wayType(tags: Record<string, string>): WayType {
  const h = (tags.highway ?? '').replace(/_link$/, '')
  if (['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(h)) return 'road'
  if (['unclassified', 'residential', 'living_street', 'service', 'pedestrian', 'road'].includes(h)) return 'street'
  if (h === 'cycleway' || ((h === 'path' || h === 'footway') && tags.bicycle === 'designated')) return 'cycleway'
  if (h === 'track') return 'track'
  if (['path', 'footway', 'bridleway', 'steps'].includes(h)) return 'path'
  return 'other'
}

export function classifyWay(tags: Record<string, string>): EdgeClass {
  const way = wayType(tags)
  const s = tags.surface ?? ''
  let surface: Surface = 'unknown'
  if (PAVED.test(s)) surface = 'paved'
  else if (GRAVEL.test(s)) surface = 'gravel'
  else if (UNPAVED.test(s)) surface = 'unpaved'
  else if (tags.tracktype === 'grade1') surface = 'paved'
  else if (tags.tracktype === 'grade2') surface = 'gravel'
  else if (/^grade[345]$/.test(tags.tracktype ?? '')) surface = 'unpaved'
  // Sans tag : routes, rues et pistes cyclables sont tenues pour revêtues ; dessertes,
  // chemins et sentiers restent « inconnus ».
  else if (way === 'road' || way === 'cycleway' || (way === 'street' && tags.highway !== 'service')) surface = 'paved'
  return { surface, way }
}

const UNKNOWN: EdgeClass = { surface: 'unknown', way: 'other' }
/** Au-delà, une arête du tracé n'est rattachée à aucune voie (ligne droite, chemin hors OSM). */
const MATCH_M = 12
const CELL_DEG = 0.001

/**
 * Classe de chaque arête de `geom` (longueur `geom.length - 1`), par proximité avec les
 * voies renvoyées par BRouter. Spatial plutôt que par index : le tracé peut avoir été
 * densifié, ou venir d'un itinéraire enregistré.
 */
export function classifyEdges(geom: Coord[], ways: TaggedWay[]): EdgeClass[] {
  if (geom.length < 2) return []
  const kx = Math.cos((geom[0][1] * Math.PI) / 180) * 111_320
  const ky = 110_540
  const grid = new Map<string, Array<{ a: LngLat; b: LngLat; cls: EdgeClass }>>()
  const cell = (v: number) => Math.floor(v / CELL_DEG)
  for (const w of ways) {
    const cls = classifyWay(w.tags)
    for (let i = 1; i < w.coords.length; i++) {
      const a = w.coords[i - 1]
      const b = w.coords[i]
      const seg = { a, b, cls }
      for (let x = cell(Math.min(a[0], b[0])); x <= cell(Math.max(a[0], b[0])); x++) {
        for (let y = cell(Math.min(a[1], b[1])); y <= cell(Math.max(a[1], b[1])); y++) {
          const key = `${x},${y}`
          const list = grid.get(key)
          if (list) list.push(seg)
          else grid.set(key, [seg])
        }
      }
    }
  }
  const out: EdgeClass[] = []
  for (let i = 1; i < geom.length; i++) {
    const lng = (geom[i - 1][0] + geom[i][0]) / 2
    const lat = (geom[i - 1][1] + geom[i][1]) / 2
    let best = MATCH_M
    let found = UNKNOWN
    for (let x = cell(lng) - 1; x <= cell(lng) + 1; x++) {
      for (let y = cell(lat) - 1; y <= cell(lat) + 1; y++) {
        for (const { a, b, cls } of grid.get(`${x},${y}`) ?? []) {
          const ax = (a[0] - lng) * kx, ay = (a[1] - lat) * ky
          const dx = (b[0] - a[0]) * kx, dy = (b[1] - a[1]) * ky
          const len2 = dx * dx + dy * dy
          const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0
          const d = Math.hypot(ax + t * dx, ay + t * dy)
          if (d < best) { best = d; found = cls }
        }
      }
    }
    out.push(found)
  }
  return out
}

/** Part de la distance par valeur de `key`, de la plus longue à la plus courte. */
export function shares<K extends string>(geom: Coord[], classes: EdgeClass[], key: (c: EdgeClass) => K) {
  const acc = new Map<K, number>()
  let total = 0
  for (let i = 0; i < classes.length; i++) {
    const d = haversine(geom[i], geom[i + 1])
    acc.set(key(classes[i]), (acc.get(key(classes[i])) ?? 0) + d)
    total += d
  }
  if (total <= 0) return []
  return [...acc].map(([k, m]) => ({ key: k, meters: m, share: m / total })).sort((a, b) => b.meters - a.meters)
}

/** Arêtes regroupées par revêtement, en features pour MapLibre. */
export function buildSurfaceSegments(coords: LngLat[], surfaces: Surface[]): any[] {
  const features: any[] = []
  let j = 0
  while (j < coords.length - 1) {
    const surface = surfaces[j] ?? 'unknown'
    let k = j + 1
    while (k < coords.length - 1 && (surfaces[k] ?? 'unknown') === surface) k++
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords.slice(j, k + 1) }, properties: { surface } })
    j = k
  }
  return features
}

export function surfacePaintExpression(): any[] {
  return [
    'match', ['coalesce', ['get', 'surface'], 'unknown'],
    'paved', SURFACE_COLORS.paved, 'gravel', SURFACE_COLORS.gravel, 'unpaved', SURFACE_COLORS.unpaved,
    SURFACE_COLORS.unknown,
  ]
}

/** Arêtes regroupées par type de voie, en features pour MapLibre. */
export function buildWaySegments(coords: LngLat[], ways: WayType[]): any[] {
  const features: any[] = []
  let j = 0
  while (j < coords.length - 1) {
    const way = ways[j] ?? 'other'
    let k = j + 1
    while (k < coords.length - 1 && (ways[k] ?? 'other') === way) k++
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords.slice(j, k + 1) }, properties: { way } })
    j = k
  }
  return features
}

export function wayPaintExpression(): any[] {
  return [
    'match', ['coalesce', ['get', 'way'], 'other'],
    'road', WAY_COLORS.road, 'street', WAY_COLORS.street, 'cycleway', WAY_COLORS.cycleway,
    'track', WAY_COLORS.track, 'path', WAY_COLORS.path,
    WAY_COLORS.other,
  ]
}

export interface Comfort {
  /** Parts de la distance classée (hors tronçons sans voie connue, lignes droites comprises). */
  calm: number
  shared: number
  busy: number
  /** 0 (tout sur route) à 1 (tout à l'écart des routes). */
  score: number
}

/**
 * « Sérénité » du tracé : ce qui est à l'écart des routes (pistes cyclables, chemins,
 * sentiers) pèse 1, les rues et petites routes 0,5, les routes (de la tertiaire à
 * l'autoroute) 0. D'après la seule classe OSM : aucun comptage de trafic, ni vitesse.
 * null si rien n'est classé.
 */
export function comfortOf(geom: Coord[], classes: EdgeClass[]): Comfort | null {
  let calm = 0, shared = 0, busy = 0
  for (let i = 0; i < classes.length; i++) {
    const d = haversine(geom[i], geom[i + 1])
    switch (classes[i].way) {
      case 'cycleway': case 'track': case 'path': calm += d; break
      case 'street': shared += d; break
      case 'road': busy += d; break
    }
  }
  const total = calm + shared + busy
  if (total <= 0) return null
  return { calm: calm / total, shared: shared / total, busy: busy / total, score: (calm + shared / 2) / total }
}
