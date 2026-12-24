// Horaires des transports publics suisses (transport.opendata.ch, sans clé) pour rejoindre le
// départ d'un itinéraire et revenir de son arrivée.
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'

const API = 'https://transport.opendata.ch/v1'

export interface Station { name: string; distanceM: number }
export interface Connection { departure: Date; arrival: Date; transfers: number; products: string[]; platform: string | null }

export function stationsFrom(body: any, near: LngLat, max = 4): Station[] {
  // L'API met la latitude dans `x`.
  return (body?.stations ?? [])
    .filter((s: any) => s?.id && s.name && s.coordinate?.x != null)
    .map((s: any) => ({ name: s.name as string, distanceM: haversine(near, [s.coordinate.y, s.coordinate.x]) }))
    .sort((a: Station, b: Station) => a.distanceM - b.distanceM)
    .slice(0, max)
}

export function connectionsFrom(body: any): Connection[] {
  return (body?.connections ?? []).flatMap((c: any) => {
    if (!c?.from?.departure || !c?.to?.arrival) return []
    return [{
      departure: new Date(c.from.departure), arrival: new Date(c.to.arrival),
      transfers: c.transfers ?? 0, products: c.products ?? [], platform: c.from.platform || null,
    }]
  })
}

async function get(path: string, query: Record<string, string>): Promise<any> {
  const res = await fetch(`${API}/${path}?${new URLSearchParams(query)}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export async function fetchStations(at: LngLat): Promise<Station[]> {
  return stationsFrom(await get('locations', { x: at[1].toFixed(5), y: at[0].toFixed(5), type: 'station' }), at)
}

const two = (n: number) => String(n).padStart(2, '0')

/** `arriveBy` : `when` est l'heure d'arrivée voulue, sinon l'heure de départ au plus tôt. */
export async function fetchConnections(from: string, to: string, when: Date, arriveBy: boolean): Promise<Connection[]> {
  return connectionsFrom(await get('connections', {
    from, to, limit: '4',
    date: `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())}`,
    time: `${two(when.getHours())}:${two(when.getMinutes())}`,
    isArrivalTime: arriveBy ? '1' : '0',
  }))
}
