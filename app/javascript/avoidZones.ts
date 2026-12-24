// Zones à éviter du compte : des disques que BRouter contourne (`nogos`), ajoutés à tout
// calcul d'itinéraire (créateur, boucles, variantes, reroutage en navigation). Le réseau à
// skis, les raquettes et le ski de fond ne passent pas par BRouter et les ignorent.
//
// BRouter écarte de lui-même une zone qui contient un point d'étape : y poser un point
// revient à demander d'y passer.
import { shallowRef } from 'vue'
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

/** Paramètre `&nogos=…` d'une requête BRouter, `extra` compris ; vide s'il n'y a rien à éviter. */
export async function nogosParam(extra: string[] = []): Promise<string> {
  await loadAvoidZones()
  const all = [...avoidZones.value.map(nogoEntry), ...extra]
  return all.length ? `&nogos=${all.join('|')}` : ''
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
