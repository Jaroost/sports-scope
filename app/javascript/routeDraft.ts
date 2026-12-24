// Brouillon local du créateur : ce qui n'est pas enregistré survit à un onglet tué (mobile en
// arrière-plan, plantage, batterie), cas où `beforeunload` ne se déclenche pas. Un brouillon par
// compte et par itinéraire (`new` tant qu'il n'a pas d'identifiant), dans le navigateur seul.

import type { RouteSnapshot } from './stores/routeHistory'

export interface RouteDraftData extends RouteSnapshot {
  name: string
  avgSpeed: number | null
}

export interface RouteDraft {
  savedAt: number
  data: RouteDraftData
}

const PREFIX = 'sportsScope.routeDraft'
export const DRAFT_MAX_AGE_MS = 30 * 24 * 3600 * 1000

export function draftKey(userId: string, routeId: number | null): string {
  return `${PREFIX}.${userId || 'anon'}.${routeId ?? 'new'}`
}

// Rien qui vaille d'être repris : un nom seul ou un changement de sport ne font pas un tracé.
export function isEmptyDraft(data: RouteDraftData): boolean {
  return data.waypoints.length === 0 && data.markers.length === 0
}

// La vitesse est ignorée : elle peut s'ajuster toute seule après le chargement.
export function sameDraftContent(a: RouteDraftData, b: RouteDraftData): boolean {
  const content = (d: RouteDraftData) =>
    JSON.stringify([d.name, d.sport, d.profile, d.waypoints, d.markers, d.climbNames, d.acceptedUturns])
  return content(a) === content(b)
}

export function readDraft(storage: Storage, key: string, now = Date.now()): RouteDraft | null {
  try {
    const draft = JSON.parse(storage.getItem(key) ?? 'null') as RouteDraft | null
    const d = draft?.data
    const valid = !!d && [d.waypoints, d.markers, d.climbNames, d.acceptedUturns].every(Array.isArray) &&
      now - draft!.savedAt <= DRAFT_MAX_AGE_MS
    if (!valid) storage.removeItem(key)
    return valid ? draft : null
  } catch {
    return null
  }
}

export function writeDraft(storage: Storage, key: string, data: RouteDraftData, now = Date.now()) {
  try {
    if (isEmptyDraft(data)) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify({ savedAt: now, data }))
  } catch { /* stockage plein ou interdit : le brouillon n'est qu'un filet */ }
}

export function removeDraft(storage: Storage, key: string) {
  try { storage.removeItem(key) } catch { /* stockage interdit */ }
}
