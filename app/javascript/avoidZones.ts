// Zones à éviter du compte : des disques que BRouter contourne (`nogos`), ajoutés à tout
// calcul d'itinéraire (créateur, boucles, variantes, reroutage en navigation). Le réseau à
// skis, les raquettes et le ski de fond ne passent pas par BRouter et les ignorent.
//
// BRouter refuse tout le calcul (HTTP 400, « wpt in restricted area ») si un point de la
// requête est dans une zone : on retire donc de la requête les zones qui en contiennent un.
// Poser un point dans une zone, ou recalculer depuis l'intérieur, revient à y passer.
import { shallowRef } from 'vue'
import { queuedFetch } from './brouterQueue'
import { csrfToken } from './csrf'
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'

export interface AvoidZone {
  id: string
  name: string
  lng: number
  lat: number
  radius_m: number
}

export const AVOID_RADII_M = [50, 100, 250, 500, 1000] as const
export const DEFAULT_AVOID_RADIUS_M = 100

export const avoidZones = shallowRef<AvoidZone[]>([])
/** Faux sans compte : on ne propose alors pas d'enregistrer une zone. */
export const avoidAvailable = shallowRef(false)

let loading: Promise<void> | null = null

async function fetchZones() {
  const res = await fetch('/api/avoid_zones', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
  if (res.status === 401) return
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  avoidZones.value = (await res.json()).zones ?? []
  avoidAvailable.value = true
}

/** Chargement unique, partagé ; un échec réseau sera retenté au calcul suivant. */
export function loadAvoidZones(): Promise<void> {
  // Hors navigateur (tests des modules de routage) : pas de compte, pas de requête.
  if (typeof document === 'undefined') return Promise.resolve()
  loading ??= fetchZones().catch(() => { loading = null })
  return loading
}

export function nogoEntry(z: Pick<AvoidZone, 'lng' | 'lat' | 'radius_m'>): string {
  return `${z.lng.toFixed(6)},${z.lat.toFixed(6)},${Math.round(z.radius_m)}`
}

/**
 * Paramètre `&nogos=…` d'une requête BRouter passant par `points`, `extra` compris ; vide
 * s'il n'y a rien à éviter.
 */
export async function nogosParam(points: ArrayLike<number>[], extra: string[] = [], marginM = 0): Promise<string> {
  await loadAvoidZones()
  const zones = avoidZones.value.filter((z) => points.every((p) => haversine([p[0], p[1]], [z.lng, z.lat]) > z.radius_m + marginM))
  const all = [...zones.map(nogoEntry), ...extra]
  return all.length ? `&nogos=${all.join('|')}` : ''
}

// BRouter juge le point ACCROCHÉ à la voie, qui peut tomber dans une zone alors que le point
// demandé est dehors : sur ce refus, on relance en écartant aussi les zones proches, puis,
// en dernier recours, toutes les zones du compte.
const SNAP_MARGIN_M = 300

async function isRestricted(res: Response): Promise<boolean> {
  if (res.status !== 400) return false
  return (await res.clone().text().catch(() => '')).includes('restricted area')
}

/** Requête BRouter (`url` sans `nogos`) passant par `points`, zones à éviter comprises. */
export async function fetchBrouter(
  url: string, points: ArrayLike<number>[], init?: RequestInit, extra: string[] = [],
): Promise<Response> {
  let res = await queuedFetch(url + await nogosParam(points, extra), init)
  for (const margin of [SNAP_MARGIN_M, Infinity]) {
    if (!(await isRestricted(res))) break
    res = await queuedFetch(url + await nogosParam(points, extra, margin), init)
  }
  return res
}

export async function saveAvoidZones(zones: AvoidZone[]): Promise<boolean> {
  const previous = avoidZones.value
  avoidZones.value = zones
  try {
    const res = await fetch('/api/avoid_zones', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      body: JSON.stringify({ zones }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    avoidZones.value = (await res.json()).zones
    return true
  } catch {
    avoidZones.value = previous
    return false
  }
}

export function newAvoidZone(lng: number, lat: number): AvoidZone {
  const id = Math.random().toString(36).slice(2, 10)
  return { id, name: '', lng, lat, radius_m: DEFAULT_AVOID_RADIUS_M }
}

/** La zone la plus petite qui contient le point, ou null. */
export function zoneAt(zones: AvoidZone[], lng: number, lat: number): AvoidZone | null {
  return zones
    .filter((z) => haversine([lng, lat], [z.lng, z.lat]) <= z.radius_m)
    .sort((a, b) => a.radius_m - b.radius_m)[0] ?? null
}

/** Contour du disque, pour le dessiner sur la carte. */
export function circleRing(lng: number, lat: number, radiusM: number, steps = 48): LngLat[] {
  const dLat = radiusM / 111_320
  const dLng = dLat / Math.cos((lat * Math.PI) / 180)
  return Array.from({ length: steps + 1 }, (_, i) => {
    const a = (i % steps) * ((2 * Math.PI) / steps)
    return [lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)] as LngLat
  })
}
