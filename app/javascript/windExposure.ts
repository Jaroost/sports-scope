// Vent le long d'un itinéraire, à l'heure où l'on y passe (même hypothèse que le soleil :
// départ + distance / vitesse moyenne). Le vent prévu (Open-Meteo, /api/route_wind) est
// échantillonné tous les ~15 km ; chaque sommet prend le point le plus proche sur le tracé,
// interpolé entre deux heures, et le compare au cap suivi.
//
// Vent à 10 m du sol : au guidon, derrière haies et maisons, il est plus faible. Le relief
// qui canalise les vallées n'est vu qu'à la maille du modèle.
import { haversine } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'

export type WindState = 'head' | 'cross' | 'tail' | 'calm' | 'unknown'

export const WIND_STATES: readonly WindState[] = ['head', 'cross', 'tail', 'calm', 'unknown']

export const WIND_COLORS: Record<WindState, string> = {
  head: '#d62828',
  cross: '#f4a100',
  tail: '#2a9d55',
  calm: '#7aa6c2',
  unknown: '#9ca3af',
}

/** En dessous, la direction ne se sent pas. */
const CALM_KMH = 8
const SAMPLE_M = 15_000
const MAX_POINTS = 24
/** Distance de part et d'autre d'un sommet pour relever le cap. */
const HEADING_SPAN_M = 60
const RAD = Math.PI / 180

export interface Series {
  times: number[]
  speed: Array<number | null>
  direction: Array<number | null>
  /** °C, mm/h et code météo WMO : absents d'une réponse ancienne. */
  temp?: Array<number | null>
  precip?: Array<number | null>
  code?: Array<number | null>
}

export interface WindField {
  /** Distance le long du tracé de référence et position de chaque point de prévision. */
  points: Array<{ at: LngLat; series: Series }>
}

export interface WindExposure {
  /** Un état par sommet. */
  states: WindState[]
  /** Part de la distance par état. */
  shares: Record<WindState, number>
  /** Vitesse moyenne du vent (km/h). */
  meanSpeed: number
  /** Distance (m) vent de face. */
  headM: number
  /** Composante de face moyenne (km/h, négative = porté) de chaque moitié. */
  headFirst: number
  headSecond: number
}

function cumulative(geom: Coord[]): number[] {
  const cum = [0]
  for (let i = 1; i < geom.length; i++) cum.push(cum[i - 1] + haversine(geom[i - 1], geom[i]))
  return cum
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Prévision le long de `geom` pour la période [departure, departure + durationS].
 * null si indisponible (au-delà de l'horizon de prévision, hors ligne).
 */
export async function fetchWindField(
  geom: Coord[], departure: Date, durationS: number, signal?: AbortSignal,
): Promise<WindField | null> {
  if (geom.length < 2) return null
  const cum = cumulative(geom)
  const total = cum[cum.length - 1]
  const n = Math.min(MAX_POINTS, Math.max(2, Math.ceil(total / SAMPLE_M) + 1))
  const at: LngLat[] = []
  let j = 0
  for (let i = 0; i < n; i++) {
    const d = (total * i) / (n - 1)
    while (j < geom.length - 1 && cum[j] < d) j++
    at.push([geom[j][0], geom[j][1]])
  }
  // Une heure de marge pour l'interpolation en fin de parcours.
  const end = new Date(departure.valueOf() + (durationS + 3600) * 1000)
  const points = at.map((p) => `${p[1].toFixed(2)},${p[0].toFixed(2)}`).join(';')
  const url = `/api/route_wind?points=${points}&from=${isoDay(departure)}&to=${isoDay(end)}`
  try {
    // Le vent et la météo lisent la même prévision : une seule requête pour les deux.
    const series = await sharedForecast(url)
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
    return series ? { points: series.map((s, i) => ({ at: at[i], series: s })) } : null
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e
    return null
  }
}

/** Série horaire d'un seul point (`lat,lng`) autour de l'instant `when`. */
export async function fetchPointForecast(point: string, when: Date): Promise<Series | null> {
  // Une demi-heure de part et d'autre : l'heure la plus proche peut être la veille ou le lendemain (UTC).
  const from = isoDay(new Date(when.valueOf() - 1_800_000))
  const to = isoDay(new Date(when.valueOf() + 1_800_000))
  const series = await sharedForecast(`/api/route_wind?points=${point}&from=${from}&to=${to}`)
  return series?.[0] ?? null
}

const FORECAST_TTL_MS = 60_000
const forecasts = new Map<string, { at: number; promise: Promise<Series[] | null> }>()

function sharedForecast(url: string): Promise<Series[] | null> {
  const hit = forecasts.get(url)
  if (hit && Date.now() - hit.at < FORECAST_TTL_MS) return hit.promise
  const promise = fetch(url, { headers: { Accept: 'application/json' } })
    .then(async (res) => (res.status === 200 ? ((await res.json()).series as Series[]) : null))
    .catch(() => null)
  forecasts.set(url, { at: Date.now(), promise })
  // Un échec ne reste pas en mémoire : le prochain essai refait la requête.
  promise.then((r) => { if (!r) forecasts.delete(url) })
  if (forecasts.size > 32) forecasts.delete(forecasts.keys().next().value as string)
  return promise
}

/** Vecteur « d'où vient le vent » (est, nord) interpolé à l'instant `t` (s epoch). */
function windAt(s: Series, t: number): { x: number; y: number } | null {
  const { times } = s
  if (!times.length || t < times[0] - 3600 || t > times[times.length - 1] + 3600) return null
  let i = 0
  while (i < times.length - 2 && times[i + 1] <= t) i++
  const vec = (k: number) => {
    const v = s.speed[k]
    const d = s.direction[k]
    return v == null || d == null ? null : { x: v * Math.sin(d * RAD), y: v * Math.cos(d * RAD) }
  }
  const a = vec(i)
  const b = vec(Math.min(i + 1, times.length - 1))
  if (!a || !b) return null
  const f = times[i + 1] ? Math.min(1, Math.max(0, (t - times[i]) / (times[i + 1] - times[i]))) : 0
  return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f }
}

export function computeWindExposure(
  geom: Coord[], departure: Date, speedKmh: number, field: WindField,
  // Secondes depuis le départ à chaque sommet ; à défaut, allure constante.
  times?: number[],
): WindExposure {
  const cum = cumulative(geom)
  const total = cum[cum.length - 1] || 0
  const mps = speedKmh / 3.6
  const t0 = departure.valueOf() / 1000
  const states: WindState[] = new Array(geom.length).fill('unknown')
  const shares: Record<WindState, number> = { head: 0, cross: 0, tail: 0, calm: 0, unknown: 0 }
  let speedSum = 0
  let speedDist = 0
  const half = [{ sum: 0, d: 0 }, { sum: 0, d: 0 }]
  let nearest = 0
  let before = 0
  let after = 0

  for (let i = 0; i < geom.length; i++) {
    const here: LngLat = [geom[i][0], geom[i][1]]
    // Point de prévision : le plus proche à vol d'oiseau.
    let best = Infinity
    for (let k = 0; k < field.points.length; k++) {
      const d = haversine(here, field.points[k].at)
      if (d < best) { best = d; nearest = k }
    }
    while (before < i && cum[i] - cum[before + 1] >= HEADING_SPAN_M) before++
    while (after < geom.length - 1 && cum[after] - cum[i] < HEADING_SPAN_M) after++
    const wind = windAt(field.points[nearest].series, t0 + (times?.[i] ?? cum[i] / mps))
    const dx = (geom[after][0] - geom[before][0]) * Math.cos(here[1] * RAD)
    const dy = geom[after][1] - geom[before][1]
    const norm = Math.hypot(dx, dy)
    const seg = i < geom.length - 1 ? cum[i + 1] - cum[i] : 0
    let state: WindState = 'unknown'
    if (wind) {
      const speed = Math.hypot(wind.x, wind.y)
      // Projection du « d'où vient le vent » sur le cap : positif = de face.
      const head = norm > 0 ? (wind.x * dx + wind.y * dy) / norm : 0
      if (speed < CALM_KMH) state = 'calm'
      else if (head >= speed / 2) state = 'head'
      else if (head <= -speed / 2) state = 'tail'
      else state = 'cross'
      speedSum += speed * seg
      speedDist += seg
      const h = half[cum[i] < total / 2 ? 0 : 1]
      h.sum += head * seg
      h.d += seg
    }
    states[i] = state
    shares[state] += seg
  }

  const headM = shares.head
  for (const k of WIND_STATES) shares[k] = total > 0 ? shares[k] / total : 0
  return {
    states,
    shares,
    meanSpeed: speedDist > 0 ? speedSum / speedDist : 0,
    headM,
    headFirst: half[0].d > 0 ? half[0].sum / half[0].d : 0,
    headSecond: half[1].d > 0 ? half[1].sum / half[1].d : 0,
  }
}

/** Arêtes regroupées par état (celui du sommet de départ), en features pour MapLibre. */
export function buildWindSegments(coords: LngLat[], states: WindState[]): any[] {
  const features: any[] = []
  let j = 0
  while (j < coords.length - 1) {
    const state = states[j] ?? 'unknown'
    let k = j + 1
    while (k < coords.length - 1 && (states[k] ?? 'unknown') === state) k++
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords.slice(j, k + 1) },
      properties: { wind: state },
    })
    j = k
  }
  return features
}

export function windPaintExpression(): any[] {
  return [
    'match', ['coalesce', ['get', 'wind'], 'unknown'],
    'head', WIND_COLORS.head, 'cross', WIND_COLORS.cross, 'tail', WIND_COLORS.tail,
    'calm', WIND_COLORS.calm,
    WIND_COLORS.unknown,
  ]
}
