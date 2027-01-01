// Mesures d'une sortie partagée en direct (LiveShare#record_samples!) mises sous la forme des
// flux d'une activité, pour que les graphiques et les stats de la page d'activité s'en servent.
import {
  computeElevGain, elevGainOptions, normalizedPower,
} from './activityHelpers'
import { gradeForIndex } from './routeHelpers'

// [epoch, lat, lng, altitude, distance_m, vitesse_mps, cardio, puissance, cadence]
export type LiveSample = (number | null)[]

export interface LiveStream { data: (number | boolean | null)[] }

export interface LiveSummary {
  distanceM: number
  movingS: number
  elapsedS: number
  elevationGainM: number | null
  averageSpeedMps: number | null
  maxSpeedMps: number | null
  averageHeartrate: number | null
  maxHeartrate: number | null
  averageWatts: number | null
  maxWatts: number | null
  normalizedPowerW: number | null
  averageCadence: number | null
  // Dernière mesure reçue.
  current: { speedMps: number | null; heartrate: number | null; watts: number | null; cadence: number | null }
}

const MOVING_SPEED_MPS = 0.5

// Comble les trous (tunnel, capteur muet un instant) avec la valeur précédente, et le début
// avec la première connue : pour l'altitude et la distance, un `null` fausserait la pente.
function filled(values: (number | null)[]): number[] | null {
  let last = values.find((v) => v != null)
  if (last == null) return null
  return values.map((v) => (last = v ?? last) as number)
}

export function liveStreams(samples: LiveSample[]): Record<string, LiveStream> {
  if (samples.length === 0) return {}
  const column = (i: number) => samples.map((s) => s[i] ?? null)
  const t0 = samples[0][0] as number
  const streams: Record<string, LiveStream> = {
    time: { data: samples.map((s) => (s[0] as number) - t0) },
  }
  const add = (key: string, data: (number | boolean | null)[] | null) => {
    if (data && data.some((v) => v != null)) streams[key] = { data }
  }
  const altitude = filled(column(3))
  const distance = filled(column(4))
  const speed = column(5)
  add('altitude', altitude)
  add('distance', distance)
  add('velocity_smooth', speed)
  add('heartrate', column(6))
  add('watts', column(7))
  add('cadence', column(8))
  if (speed.some((v) => v != null)) add('moving', speed.map((v) => v == null || v > MOVING_SPEED_MPS))
  if (altitude && distance && altitude.length >= 2) {
    add('grade_smooth', altitude.map((_, i) => gradeForIndex(Math.min(i, altitude.length - 2), altitude, distance)))
  }
  return streams
}

function stats(values: (number | boolean | null)[] | undefined, skipZero = false) {
  let sum = 0
  let count = 0
  let max: number | null = null
  for (const v of values ?? []) {
    if (typeof v !== 'number') continue
    if (max == null || v > max) max = v
    if (skipZero && v === 0) continue
    sum += v
    count++
  }
  return { average: count > 0 ? sum / count : null, max }
}

export function liveSummary(samples: LiveSample[], streams: Record<string, LiveStream>): LiveSummary | null {
  if (samples.length === 0) return null
  const last = samples[samples.length - 1]
  const distance = streams.distance?.data as number[] | undefined
  const distanceM = distance ? distance[distance.length - 1] : 0
  // Une mesure par seconde enregistrée, rien en pause : les compter donne le temps
  // enregistré, dont on retire les secondes à l'arrêt.
  const movingS = streams.moving ? streams.moving.data.filter(Boolean).length : samples.length
  // La première seconde compte aussi, comme pour le temps roulé.
  const elapsedS = (last[0] as number) - (samples[0][0] as number) + 1
  const altitude = streams.altitude?.data as number[] | undefined
  const heartrate = stats(streams.heartrate?.data)
  const watts = stats(streams.watts?.data)
  return {
    distanceM,
    movingS,
    elapsedS,
    elevationGainM: altitude ? computeElevGain(altitude, elevGainOptions(streams as any)).gain : null,
    averageSpeedMps: movingS > 0 && distance ? distanceM / movingS : null,
    maxSpeedMps: stats(streams.velocity_smooth?.data).max,
    averageHeartrate: heartrate.average,
    maxHeartrate: heartrate.max,
    averageWatts: watts.average,
    maxWatts: watts.max,
    normalizedPowerW: normalizedPower(streams.watts?.data as (number | null)[] | undefined),
    // Les secondes sans pédaler ne comptent pas dans la cadence moyenne.
    averageCadence: stats(streams.cadence?.data, true).average,
    current: { speedMps: last[5] ?? null, heartrate: last[6] ?? null, watts: last[7] ?? null, cadence: last[8] ?? null },
  }
}

// La fiche « activité » qu'attendent les composants. `start_date_local` suit la convention
// Strava (heure locale suffixée Z), ici celle de qui regarde.
const ACTIVITY_TYPES: Record<string, string> = {
  cycling: 'Ride', gravel: 'GravelRide', mtb: 'MountainBikeRide', ebike: 'EBikeRide', running: 'Run', trail: 'TrailRun', walking: 'Walk', hiking: 'Hike', snowshoe: 'Snowshoe',
  nordic: 'NordicSki', skitour: 'BackcountrySki', alpine_ski: 'AlpineSki', snowboard: 'Snowboard',
}

// À pied, la cadence ne viendrait que d'un capteur de vélo resté connecté : l'appli n'en lit
// aucun pour la course.
export function liveStreamsFor(streams: Record<string, LiveStream>, sport: string | null) {
  if (!['running', 'trail', 'walking', 'hiking'].includes(sport ?? '')) return streams
  const { cadence: _cadence, ...rest } = streams
  return rest
}

// `sport` : celui du profil de sortie de l'appli ; inconnu, le vélo.
export function liveActivity(samples: LiveSample[], summary: LiveSummary, sport: string | null = null) {
  const start = new Date((samples[0][0] as number) * 1000)
  const local = new Date(start.getTime() - start.getTimezoneOffset() * 60_000)
  return {
    type: ACTIVITY_TYPES[sport ?? ''] ?? 'Ride',
    start_date: start.toISOString(),
    start_date_local: local.toISOString(),
    distance: summary.distanceM,
    moving_time: summary.movingS,
    elapsed_time: summary.elapsedS,
    total_elevation_gain: summary.elevationGainM,
    average_speed: summary.averageSpeedMps,
    average_heartrate: summary.averageHeartrate,
    average_watts: summary.averageWatts,
  }
}
