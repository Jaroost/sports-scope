// Découpe d'un itinéraire en étapes : à temps de parcours égal (le relief compte), bornes
// ajustables au kilomètre, un GPX par étape.
import { computeGainLoss, haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'

export const MAX_STAGES = 7

export interface Stage {
  fromIdx: number
  toIdx: number
  fromM: number
  toM: number
  gain: number
  loss: number
  durationS: number
}

export function cumulative(geom: Coord[]): number[] {
  const cum = [0]
  for (let i = 1; i < geom.length; i++) cum.push(cum[i - 1] + haversine(geom[i - 1], geom[i]))
  return cum
}

const indexAt = (values: number[], target: number) => {
  let i = 0
  while (i < values.length - 1 && values[i] < target) i++
  return i
}

/** Bornes (m) entre les étapes, à temps égal. */
export function equalTimeBoundaries(cum: number[], times: number[], count: number): number[] {
  const total = times[times.length - 1]
  return Array.from({ length: count - 1 }, (_, i) => cum[indexAt(times, (total * (i + 1)) / count)])
}

export function buildStages(geom: Coord[], times: number[], boundariesM: number[]): Stage[] {
  if (geom.length < 2 || times.length !== geom.length) return []
  const cum = cumulative(geom)
  const cuts = [0]
  for (const m of [...boundariesM].sort((a, b) => a - b)) {
    const i = indexAt(cum, m)
    if (i > cuts[cuts.length - 1] && i < geom.length - 1) cuts.push(i)
  }
  cuts.push(geom.length - 1)
  return cuts.slice(1).map((toIdx, k) => {
    const fromIdx = cuts[k]
    const { gain, loss } = computeGainLoss(geom.slice(fromIdx, toIdx + 1))
    return { fromIdx, toIdx, fromM: cum[fromIdx], toM: cum[toIdx], gain, loss, durationS: times[toIdx] - times[fromIdx] }
  })
}

const escape = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c] as string)

export function stageGpx(geom: Coord[], stage: Stage, name: string): string {
  const points = geom.slice(stage.fromIdx, stage.toIdx + 1)
    .map(([lng, lat, ele]) => `<trkpt lat="${lat.toFixed(6)}" lon="${lng.toFixed(6)}">${ele != null ? `<ele>${Math.round(ele)}</ele>` : ''}</trkpt>`)
    .join('')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Sports Scope" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${escape(name)}</name><trkseg>${points}</trkseg></trk></gpx>\n`
}
