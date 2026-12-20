// Chiffres de comparaison d'une variante de tronçon : ce qu'on gagne ou perd en la choisissant,
// au-delà de la distance et du dénivelé. Les uns sont immédiats (durée, revêtement, sérénité,
// d'après les tags que BRouter a renvoyés avec la variante), les autres demandent le réseau
// (routes nouvelles, vent, soleil) et arrivent un par un, chacun pouvant échouer sans gêner
// les autres.
import { csrfToken } from './csrf'
import { haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'
import { passageSeconds } from './speedModel'
import type { SpeedModel } from './speedModel'
import { comfortOf, shares } from './surfaces'
import type { EdgeClass } from './surfaces'
import { computeSunExposure } from './sunExposure'
import { computeWindExposure, fetchWindField } from './windExposure'

export interface VariantMetrics {
  durationS: number | null
  /** Parts (0..1) de la distance. */
  paved: number | null
  unpaved: number | null
  /** « Sérénité » (surfaces.comfortOf). */
  comfort: number | null
  /** Part de routes jamais faites. */
  fresh: number | null
  /** Part de la distance par vent de face. */
  head: number | null
  /** Part de la distance au soleil. */
  sun: number | null
}

export type MetricKey = keyof VariantMetrics

export const EMPTY_METRICS: VariantMetrics = {
  durationS: null, paved: null, unpaved: null, comfort: null, fresh: null, head: null, sun: null,
}

export interface MetricsContext {
  sport: string
  speedKmh: number
  model: SpeedModel
  departure: Date
}

/** Ce qui se calcule sans réseau. */
export function localMetrics(coords: Coord[], classes: EdgeClass[] | undefined, ctx: MetricsContext): Partial<VariantMetrics> {
  const times = passageSeconds(coords, ctx.speedKmh, ctx.model)
  const out: Partial<VariantMetrics> = { durationS: times.length ? times[times.length - 1] : null }
  if (classes && classes.length === coords.length - 1) {
    const bySurface = shares(coords, classes, (c) => c.surface)
    const pick = (k: string) => bySurface.find((s) => s.key === k)?.share ?? 0
    out.paved = pick('paved')
    out.unpaved = pick('unpaved') + pick('gravel')
    out.comfort = comfortOf(coords, classes)?.score ?? null
  }
  return out
}

/** Ce qui demande le réseau ; chaque résultat est remis à `set` dès qu'il arrive. */
export async function networkMetrics(
  coords: Coord[], ctx: MetricsContext, signal: AbortSignal, set: (key: MetricKey, value: number | null) => void,
): Promise<void> {
  if (coords.length < 2) return
  const times = passageSeconds(coords, ctx.speedKmh, ctx.model)
  const durationS = times[times.length - 1] ?? 0
  const guard = async (key: MetricKey, fn: () => Promise<number | null>) => {
    try {
      const v = await fn()
      if (!signal.aborted) set(key, v)
    } catch {
      if (!signal.aborted) set(key, null)
    }
  }

  await Promise.all([
    guard('fresh', async () => {
      const res = await fetch('/api/explored_share/edges', {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
        body: JSON.stringify({ sport: ctx.sport, track: coords.map((c) => [c[0], c[1]]) }),
      })
      if (!res.ok) return null
      const flags: number[] = (await res.json()).flags
      let fresh = 0, total = 0
      for (let i = 0; i < flags.length; i++) {
        const d = haversine(coords[i], coords[i + 1])
        total += d
        if (flags[i] === 1) fresh += d
      }
      return total > 0 ? fresh / total : null
    }),
    guard('head', async () => {
      const field = await fetchWindField(coords, ctx.departure, durationS, signal)
      if (!field) return null
      return computeWindExposure(coords, ctx.departure, ctx.speedKmh, field, times).shares.head
    }),
    guard('sun', async () => {
      const { states } = await computeSunExposure(coords, ctx.departure, ctx.speedKmh, times)
      let sun = 0, total = 0
      for (let i = 1; i < coords.length; i++) {
        const d = haversine(coords[i - 1], coords[i])
        total += d
        if (states[i - 1] === 'sun') sun += d
      }
      return total > 0 ? sun / total : null
    }),
  ])
}
