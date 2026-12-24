// Natation : allure aux 100 m, séries, efficacité (SWOLF, coups de bras) et zones.
// Tout est calculé à partir de la sortie elle-même ; la CSS et les records viennent du
// serveur (`SwimMetrics`). Deux sources : les longueurs d'un .fit de bassin (détail
// complet), sinon les tours de l'appareil (.fit ou Strava).

export interface SwimLength {
  start: number // s depuis le départ
  duration: number // s
  active: boolean // false = pause au mur
  strokes: number | null
  stroke: string | null
  lap: number
}

export interface SwimData {
  pool_length: number // m
  lengths: SwimLength[]
}

export interface SwimRep {
  distance: number // m
  duration: number // s de nage
  rest: number // s de repos après
  stroke: string | null // nage dominante
  strokes: number | null
  start: number | null // s depuis le départ (longueurs seulement)
}

export interface SwimSet {
  count: number
  distance: number
  stroke: string | null
  pace: number // s aux 100 m, moyenne
  best: number
  worst: number
  rest: number | null // s, moyenne entre répétitions
  fade: number | null // % entre la première et la dernière répétition
  reps: SwimRep[]
}

export interface SwimCss { s_per_100: number; source: 'manual' | 'recent' | 'alltime' }

export interface SwimReport {
  css: SwimCss | null
  bests: { distance: number; seconds: number; rank: number; count: number; previous_best: number | null }[]
}

export const STROKE_COLORS: Record<string, string> = {
  freestyle: '#0d6efd',
  backstroke: '#20c997',
  breaststroke: '#198754',
  butterfly: '#6f42c1',
  drill: '#fd7e14',
  mixed: '#6c757d',
  im: '#d63384',
}

export function isSwim(activity: Record<string, unknown> | null | undefined): boolean {
  return String(activity?.sport_type || activity?.type || '').toLowerCase().includes('swim')
}

// Secondes aux 100 m ; null à l'arrêt.
export function pace100(distanceM: number, seconds: number): number | null {
  return distanceM > 0 && seconds > 0 ? (seconds * 100) / distanceM : null
}

export function formatPace100(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '–'
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function dominant(values: (string | null)[]): string | null {
  const counts = new Map<string, number>()
  for (const v of values) if (v) counts.set(v, (counts.get(v) ?? 0) + 1)
  if (!counts.size) return null
  const sorted = [...counts].sort((a, b) => b[1] - a[1])
  // Aucune nage majoritaire : la répétition est « mixte ».
  return sorted[0][1] * 2 > values.length ? sorted[0][0] : 'mixed'
}

// Répétition = longueurs nagées à la suite, dans un même tour et sans pause au mur.
export function repsFromLengths(swim: SwimData, maxGapS = 3): SwimRep[] {
  const reps: SwimRep[] = []
  let current: SwimLength[] = []
  let previousEnd: number | null = null
  const flush = () => {
    if (!current.length) return
    const strokes = current.every((l) => l.strokes != null)
      ? current.reduce((s, l) => s + (l.strokes as number), 0) : null
    reps.push({
      distance: current.length * swim.pool_length,
      duration: current.reduce((s, l) => s + l.duration, 0),
      rest: 0,
      stroke: dominant(current.map((l) => l.stroke)),
      strokes,
      start: current[0].start,
    })
    current = []
  }
  for (const length of swim.lengths) {
    const gap = previousEnd == null ? 0 : Math.max(0, length.start - previousEnd)
    previousEnd = length.start + length.duration
    if (!length.active) {
      flush()
      if (reps.length) reps[reps.length - 1].rest += gap + length.duration
      continue
    }
    const newRep = current.length > 0 && (gap > maxGapS || length.lap !== current[0].lap)
    if (newRep) flush()
    if (reps.length && !current.length) reps[reps.length - 1].rest += gap
    current.push(length)
  }
  flush()
  return reps
}

// Tours de l'appareil : un tour sans distance est une pause, qui s'ajoute au repos.
export function repsFromLaps(laps: unknown): SwimRep[] {
  if (!Array.isArray(laps) || laps.length < 2) return []
  const reps: SwimRep[] = []
  for (const lap of laps as Record<string, unknown>[]) {
    const distance = Number(lap?.distance) || 0
    const moving = Number(lap?.moving_time) || 0
    const elapsed = Number(lap?.elapsed_time) || moving
    if (distance <= 0 || moving <= 0) {
      if (reps.length) reps[reps.length - 1].rest += elapsed
      continue
    }
    reps.push({ distance, duration: moving, rest: Math.max(0, elapsed - moving), stroke: null, strokes: null, start: null })
  }
  return reps
}

const mean = (values: number[]): number => values.reduce((s, v) => s + v, 0) / values.length

// Séries : répétitions consécutives de même distance (à 5 m près) et de même nage.
export function groupSets(reps: SwimRep[]): SwimSet[] {
  const groups: SwimRep[][] = []
  const key = (r: SwimRep) => `${Math.round(r.distance / 5)}|${r.stroke ?? ''}`
  for (const rep of reps) {
    const last = groups[groups.length - 1]
    if (last && key(last[0]) === key(rep)) last.push(rep)
    else groups.push([rep])
  }
  return groups.map((list) => {
    const paces = list.map((r) => pace100(r.distance, r.duration) as number)
    const rests = list.slice(0, -1).map((r) => r.rest)
    return {
      count: list.length,
      distance: Math.round(list[0].distance),
      stroke: list[0].stroke,
      pace: mean(paces),
      best: Math.min(...paces),
      worst: Math.max(...paces),
      rest: rests.length ? mean(rests) : null,
      fade: paces.length > 1 ? ((paces[paces.length - 1] - paces[0]) / paces[0]) * 100 : null,
      reps: list,
    }
  })
}

export interface StrokeShare {
  stroke: string
  distance: number
  pace: number | null
  swolf: number | null
  strokesPerLength: number | null
  distancePerStroke: number | null // m
}

// SWOLF d'une longueur : secondes + coups de bras. Ne se compare qu'à bassin égal.
function efficiency(lengths: SwimLength[], poolLength: number) {
  const counted = lengths.filter((l) => l.strokes != null && l.strokes > 0)
  if (!counted.length) return { swolf: null, strokesPerLength: null, distancePerStroke: null }
  const strokes = counted.reduce((s, l) => s + (l.strokes as number), 0)
  return {
    swolf: mean(counted.map((l) => l.duration + (l.strokes as number))),
    strokesPerLength: strokes / counted.length,
    distancePerStroke: (counted.length * poolLength) / strokes,
  }
}

export function lengthStats(swim: SwimData) {
  const active = swim.lengths.filter((l) => l.active)
  // Les éducatifs (battements, un bras…) fausseraient l'efficacité d'ensemble.
  const overall = efficiency(active.filter((l) => l.stroke !== 'drill'), swim.pool_length)
  const byStroke = new Map<string, SwimLength[]>()
  for (const l of active) {
    if (!l.stroke) continue
    byStroke.set(l.stroke, [...(byStroke.get(l.stroke) ?? []), l])
  }
  const strokes: StrokeShare[] = [...byStroke].map(([stroke, list]) => ({
    stroke,
    distance: list.length * swim.pool_length,
    pace: pace100(list.length * swim.pool_length, list.reduce((s, l) => s + l.duration, 0)),
    ...efficiency(list, swim.pool_length),
  })).sort((a, b) => b.distance - a.distance)
  return { count: active.length, ...overall, strokes }
}

// Zones d'allure autour de la CSS (écart en secondes aux 100 m).
export const SWIM_ZONES = [
  { key: 'z1', from: 12, to: Infinity, color: '#6c757d' },
  { key: 'z2', from: 6, to: 12, color: '#0d6efd' },
  { key: 'z3', from: 2, to: 6, color: '#198754' },
  { key: 'z4', from: -2, to: 2, color: '#fd7e14' },
  { key: 'z5', from: -Infinity, to: -2, color: '#dc3545' },
] as const

// Temps et distance nagés par zone, d'après l'allure de chaque répétition.
export function zoneTimes(reps: SwimRep[], css: number) {
  return SWIM_ZONES.map((zone) => {
    const inside = reps.filter((r) => {
      const pace = pace100(r.distance, r.duration)
      if (pace == null) return false
      const delta = pace - css
      return delta >= zone.from && delta < zone.to
    })
    return {
      ...zone,
      paceFrom: Number.isFinite(zone.from) ? css + zone.from : null,
      paceTo: Number.isFinite(zone.to) ? css + zone.to : null,
      duration: inside.reduce((s, r) => s + r.duration, 0),
      distance: inside.reduce((s, r) => s + r.distance, 0),
    }
  })
}

// Vitesse lissée sur `windowS` secondes : le flux brut est en marches d'escalier en
// bassin et bruité par le GPS en eau libre.
export function smoothSpeed(speed: number[], time: number[], windowS = 20): number[] {
  const out: number[] = []
  let lo = 0
  let hi = 0
  let sum = 0
  for (let i = 0; i < speed.length; i++) {
    while (hi < speed.length && time[hi] <= time[i] + windowS / 2) sum += speed[hi++] || 0
    while (time[lo] < time[i] - windowS / 2) sum -= speed[lo++] || 0
    out.push(sum / (hi - lo))
  }
  return out
}
