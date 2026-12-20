// Pluie et température le long d'un itinéraire, à l'heure où l'on y passe (même hypothèse
// que le soleil et le vent : départ + temps de parcours). Lit la prévision de windExposure
// (Open-Meteo, un point tous les ~15 km, interpolée entre deux heures).
//
// Niveaux d'après le cumul horaire : on ne s'arrête pas pour une bruine, on s'équipe pour
// une pluie, on renonce sous un orage.
import { haversine } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'
import type { Series, WindField } from './windExposure'

export type WeatherState = 'dry' | 'light' | 'rain' | 'heavy' | 'storm' | 'unknown'

export const WEATHER_STATES: readonly WeatherState[] = ['dry', 'light', 'rain', 'heavy', 'storm', 'unknown']

export const WEATHER_COLORS: Record<WeatherState, string> = {
  dry: '#f4c542',
  light: '#7fb8e6',
  rain: '#2f6fd0',
  heavy: '#1f3b8a',
  storm: '#7e22ce',
  unknown: '#9ca3af',
}

/** mm/h : en dessous, sec ; jusqu'à `RAIN_MM` bruine ; jusqu'à `HEAVY_MM` pluie ; au-delà, forte pluie. */
const DRY_MM = 0.1
const RAIN_MM = 1
const HEAVY_MM = 4

/** Codes météo WMO d'orage (95 à 99). */
const isStormCode = (c: number | null | undefined) => c != null && c >= 95

export interface WeatherExposure {
  states: WeatherState[]
  shares: Record<WeatherState, number>
  /** °C au passage de chaque sommet (null si inconnu). */
  temps: Array<number | null>
  tempMin: number | null
  tempMax: number | null
  /** Distance (m) sous la pluie (bruine comprise). */
  wetM: number
  /** Premier sommet mouillé (index), pour le situer. */
  firstWetIdx: number | null
}

function levelOf(mm: number, code: number | null | undefined): WeatherState {
  if (isStormCode(code)) return 'storm'
  if (mm >= HEAVY_MM) return 'heavy'
  if (mm >= RAIN_MM) return 'rain'
  if (mm >= DRY_MM) return 'light'
  return 'dry'
}

/** Valeur interpolée de `values` à l'instant t (s epoch) ; le code, lui, prend l'heure la plus proche. */
function at(series: Series, values: Array<number | null> | undefined, t: number, nearest = false): number | null {
  const { times } = series
  if (!values || !times.length || t < times[0] - 3600 || t > times[times.length - 1] + 3600) return null
  let i = 0
  while (i < times.length - 2 && times[i + 1] <= t) i++
  const j = Math.min(i + 1, times.length - 1)
  const a = values[i]
  const b = values[j]
  if (a == null || b == null) return a ?? b ?? null
  const span = times[j] - times[i]
  const f = span > 0 ? Math.min(1, Math.max(0, (t - times[i]) / span)) : 0
  return nearest ? (f < 0.5 ? a : b) : a + (b - a) * f
}

export function computeWeatherExposure(
  geom: Coord[], departure: Date, speedKmh: number, field: WindField, times?: number[],
): WeatherExposure {
  const mps = speedKmh / 3.6
  const t0 = departure.valueOf() / 1000
  const states: WeatherState[] = new Array(geom.length).fill('unknown')
  const temps: Array<number | null> = new Array(geom.length).fill(null)
  const shares: Record<WeatherState, number> = { dry: 0, light: 0, rain: 0, heavy: 0, storm: 0, unknown: 0 }
  let total = 0
  let wetM = 0
  let tempMin: number | null = null
  let tempMax: number | null = null
  let firstWetIdx: number | null = null
  let cum = 0

  for (let i = 0; i < geom.length; i++) {
    if (i > 0) cum += haversine(geom[i - 1], geom[i])
    const here: LngLat = [geom[i][0], geom[i][1]]
    let best = Infinity
    let nearest = 0
    for (let k = 0; k < field.points.length; k++) {
      const d = haversine(here, field.points[k].at)
      if (d < best) { best = d; nearest = k }
    }
    const series = field.points[nearest].series
    const t = t0 + (times?.[i] ?? cum / mps)
    const precip = at(series, series.precip, t)
    const code = at(series, series.code, t, true)
    const temp = at(series, series.temp, t)
    temps[i] = temp
    if (temp != null) {
      tempMin = tempMin == null ? temp : Math.min(tempMin, temp)
      tempMax = tempMax == null ? temp : Math.max(tempMax, temp)
    }
    const state: WeatherState = precip == null ? 'unknown' : levelOf(precip, code)
    states[i] = state
    const seg = i < geom.length - 1 ? haversine(geom[i], geom[i + 1]) : 0
    shares[state] += seg
    total += seg
    if (state !== 'dry' && state !== 'unknown') {
      wetM += seg
      if (firstWetIdx == null) firstWetIdx = i
    }
  }
  for (const k of WEATHER_STATES) shares[k] = total > 0 ? shares[k] / total : 0
  return { states, shares, temps, tempMin, tempMax, wetM, firstWetIdx }
}

/** Arêtes regroupées par état (celui du sommet de départ), en features pour MapLibre. */
export function buildWeatherSegments(coords: LngLat[], states: WeatherState[]): any[] {
  const features: any[] = []
  let j = 0
  while (j < coords.length - 1) {
    const state = states[j] ?? 'unknown'
    let k = j + 1
    while (k < coords.length - 1 && (states[k] ?? 'unknown') === state) k++
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords.slice(j, k + 1) }, properties: { weather: state } })
    j = k
  }
  return features
}

export function weatherPaintExpression(): any[] {
  return [
    'match', ['coalesce', ['get', 'weather'], 'unknown'],
    'dry', WEATHER_COLORS.dry, 'light', WEATHER_COLORS.light, 'rain', WEATHER_COLORS.rain,
    'heavy', WEATHER_COLORS.heavy, 'storm', WEATHER_COLORS.storm,
    WEATHER_COLORS.unknown,
  ]
}
