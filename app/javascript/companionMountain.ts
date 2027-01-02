// Ce que la page de navigation calcule pour les blocs de montagne de l'appli compagnon :
// pente sous les skis, bulletin d'avalanche et piste de ski en cours, plus les pistes
// alentour dessinées sur la carte. Chacun est éteint tant que l'appli ne l'a pas demandé
// (son profil porte le bloc, ou son sport est à skis) ; un échec réseau laisse le
// dernier message, que l'appli date et finit par abandonner.
import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'
import { terrainDrop, terrainSlope } from './terrainSlope'
import { matchPiste } from './skiPisteNow'
import type { PisteWay } from './skiPisteNow'

export interface MountainWants {
  slope: boolean
  avalanche: boolean
  piste: boolean
  /** Pistes alentour sur la carte : le même chargement que `piste`, sans message. */
  map: boolean
}

const SLOPE_MS = 4000
const PISTE_MS = 4000
const AVALANCHE_MS = 30 * 60_000
const AVALANCHE_MOVE_M = 3000
const RETRY_MS = 60_000
/** Demi-côté de l'emprise de pistes chargée (degrés), rechargée avant d'en sortir. */
const PISTE_SPAN = 0.04

export function createCompanionMountain(publish: (message: Record<string, unknown>) => void) {
  const wants: MountainWants = { slope: false, avalanche: false, piste: false, map: false }
  let slopeAt = 0
  let pisteAt = 0
  let avalancheAt = 0
  let avalancheFrom: LngLat | null = null
  let ways: PisteWay[] = []
  let waysListener: ((ways: PisteWay[]) => void) | null = null
  let waysFrom: LngLat | null = null
  let waysAt = 0
  const busy = new Set<string>()

  async function once(key: string, work: () => Promise<void>) {
    if (busy.has(key)) return
    busy.add(key)
    try {
      await work()
    } catch {
      // Hors réseau : on retentera.
    } finally {
      busy.delete(key)
    }
  }

  async function json<T>(url: string): Promise<T | null> {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    return res.ok ? ((await res.json()) as T) : null
  }

  async function slope(here: LngLat) {
    const result = await terrainSlope(here)
    if (result) publish({ type: 'terrain_slope', ...result })
  }

  async function avalanche(here: LngLat, now: number) {
    const bulletin = await json<object>(`/api/avalanche?lat=${here[1].toFixed(3)}&lng=${here[0].toFixed(3)}`)
    if (!bulletin) return
    avalancheAt = now
    avalancheFrom = here
    publish({ type: 'avalanche', ...bulletin })
  }

  async function piste(here: LngLat, now: number) {
    const stale = !waysFrom || haversine(waysFrom, here) > 1500
    if (stale && now - waysAt >= RETRY_MS) {
      waysAt = now
      const [lng, lat] = here
      const bbox = [lat - PISTE_SPAN, lng - PISTE_SPAN, lat + PISTE_SPAN, lng + PISTE_SPAN].map((v) => v.toFixed(4))
      const data = await json<{ pistes: PisteWay[] }>(`/api/ski_pistes?bbox=${bbox.join(',')}`)
      if (data) {
        ways = data.pistes
        waysFrom = here
        waysListener?.(ways)
      }
    }
    if (!wants.piste || !waysFrom) return
    const match = matchPiste(here, ways)
    if (!match) {
      publish({ type: 'ski_piste', onPiste: false })
      return
    }
    publish({
      type: 'ski_piste',
      onPiste: true,
      name: match.way.name,
      ref: match.way.ref,
      difficulty: match.way.difficulty,
      distM: match.distM,
      dropM: await terrainDrop(here, match.end),
    })
  }

  return {
    /** La carte reçoit les pistes chargées, celles déjà là comprises. */
    onWays(listener: ((ways: PisteWay[]) => void) | null) {
      waysListener = listener
      listener?.(ways)
    },
    want(key: keyof MountainWants, enabled: boolean) {
      wants[key] = enabled
      // La page vient d'être (re)demandée : publier dès la prochaine position.
      if (key === 'avalanche') avalancheAt = 0
    },
    onFix(here: LngLat, now = Date.now()) {
      if (wants.slope && now - slopeAt >= SLOPE_MS) {
        slopeAt = now
        void once('slope', () => slope(here))
      }
      if ((wants.piste || wants.map) && now - pisteAt >= PISTE_MS) {
        pisteAt = now
        void once('piste', () => piste(here, now))
      }
      if (wants.avalanche && (now - avalancheAt >= AVALANCHE_MS
        || (avalancheFrom && haversine(avalancheFrom, here) > AVALANCHE_MOVE_M))) {
        // En cas d'échec, pas de nouvel essai avant RETRY_MS.
        avalancheAt = now - AVALANCHE_MS + RETRY_MS
        avalancheFrom = here
        void once('avalanche', () => avalanche(here, now))
      }
    },
  }
}
