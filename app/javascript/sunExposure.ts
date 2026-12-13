// Soleil ou ombre le long d'un itinéraire, à l'heure où l'on y passe.
//
// Pour chaque point du tracé : heure de passage (départ + distance / vitesse moyenne, la
// même hypothèse que le temps estimé du créateur), position du soleil à cette heure et à
// cet endroit, puis on suit un rayon vers le soleil :
//
// - sur le relief (tuiles terrarium) : si le terrain passe au-dessus du rayon, le point
//   est à l'ombre (`shade`) ;
// - sur les forêts OSM (masque de poi-sync, forestTiles.ts) : un point sous les arbres,
//   ou dont le rayon traverse des arbres proches assez hauts pour le couvrir (lisière,
//   soleil bas), est « sous les arbres » (`forest`). Hauteur supposée CANOPY_M, faute de
//   donnée : OSM ne dit que où sont les forêts et leur type de feuillage. Les feuillus
//   sont considérés nus de novembre à mi-avril et ne font alors plus d'ombre.
//
// Ni bâtiments ni nuages. Une route large qui traverse une forêt est dans le contour de
// la forêt pour OSM, et sera donc donnée « sous les arbres » même en plein midi.
import { haversine } from './routeHelpers'
import type { Coord, LngLat } from './routeHelpers'
import { elevationAt, loadTerrainTiles, tileKeyAt } from './terrainTiles'
import type { TerrainTile } from './terrainTiles'
import { FOREST_BROAD, FOREST_NONE, forestAt, forestTileKeyAt, loadForestTiles } from './forestTiles'
import type { ForestClass, ForestTile } from './forestTiles'

export type SunState = 'sun' | 'shade' | 'forest' | 'night' | 'unknown'

export const SUN_STATES: readonly SunState[] = ['sun', 'forest', 'shade', 'night', 'unknown']

export const SUN_COLORS: Record<SunState, string> = {
  sun: '#f5b301',
  forest: '#2e7d32',
  shade: '#4f6d8a',
  night: '#2b2d42',
  unknown: '#9ca3af',
}

const RAD = Math.PI / 180
const EARTH_R = 6_371_000
const M_PER_DEG = 111_320

/** Tuiles fines près du point (pente qui nous fait face, versant d'en face), grossières au loin. */
const Z_NEAR = 12
const Z_FAR = 10
const NEAR_LIMIT_M = 3_000
/** Premier pas sur le relief : au-delà d'un pixel z12 (~26 m en Suisse), sinon le bruit du MNT fait de l'ombre. */
const FIRST_STEP_M = 60
const MIN_STEP_M = 30
const STEP_GROWTH = 0.025
const MAX_RANGE_M = 25_000
/** Dénivelé maximal plausible au-dessus du point : borne la portée quand le soleil est haut. */
const MAX_RELIEF_M = 3_500
/** Hauteur des yeux au-dessus du sol. */
const EYE_M = 2
/** Réfraction terrestre : la courbure apparente de la Terre est réduite d'environ 13 %. */
const REFRACTION_K = 0.13
/** Deux points de calcul au moins aussi espacés ; entre deux, l'état est recopié. */
const SAMPLE_SPACING_M = 80

/** Hauteur supposée des arbres (au-dessus des yeux), et portée maximale de leur ombre. */
const CANOPY_M = 20
const FOREST_MAX_RANGE_M = 500
/** Pas des sondages de lisière avant le premier pas sur le relief (sol supposé plat). */
const EDGE_STEP_M = 10

// ─── Position du soleil (formules de SunCalc, V. Agafonkin, d'après astronomyanswers) ──

const DAY_MS = 86_400_000
const J1970 = 2_440_588
const J2000 = 2_451_545
const OBLIQUITY = RAD * 23.4397

/** Hauteur apparente (rad, réfraction comprise) et azimut (degrés depuis le nord, horaire). */
export function sunPosition(date: Date, lng: number, lat: number): { altitude: number; bearing: number } {
  const d = date.valueOf() / DAY_MS - 0.5 + J1970 - J2000
  const M = RAD * (357.5291 + 0.98560028 * d)
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M))
  const L = M + C + RAD * 102.9372 + Math.PI
  const dec = Math.asin(Math.sin(OBLIQUITY) * Math.sin(L))
  const ra = Math.atan2(Math.sin(L) * Math.cos(OBLIQUITY), Math.cos(L))
  const H = RAD * (280.16 + 360.9856235 * d) + RAD * lng - ra
  const phi = RAD * lat
  let altitude = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H))
  const azimuthFromSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi))
  if (altitude >= 0) altitude += 0.0002967 / Math.tan(altitude + 0.00312536 / (altitude + 0.08901179))
  const bearing = ((azimuthFromSouth / RAD + 180) % 360 + 360) % 360
  return { altitude, bearing }
}

/** Feuillus sans feuilles (hémisphère nord) : du 1er novembre au 15 avril. */
function leavesOff(date: Date): boolean {
  const m = date.getMonth()
  return m >= 10 || m <= 2 || (m === 3 && date.getDate() < 15)
}

// ─── Rayon vers le soleil ────────────────────────────────────────────────────

function destination(from: LngLat, bearingDeg: number, distM: number): LngLat {
  const r = bearingDeg * RAD
  const lat = from[1] + (Math.cos(r) * distM) / M_PER_DEG
  const lng = from[0] + (Math.sin(r) * distM) / (M_PER_DEG * Math.cos(from[1] * RAD))
  return [lng, lat]
}

/** Altitude du terrain, ou null quand la tuile manque. */
type TerrainLookup = (z: number, p: LngLat) => number | null
/** Classe de forêt, ou null quand la tuile manque. */
type ForestLookup = (p: LngLat) => ForestClass | null

interface Sample { idx: number; here: LngLat; altitude: number; bearing: number; leavesOff: boolean }

interface MarchResult { state: SunState; forestMissing: boolean }

/**
 * Suit le rayon depuis le point vers le soleil. Une tuile manquante (null) ne
 * l'arrête pas, ce qui permet aussi, avec des lookups qui ne font que noter les
 * tuiles demandées, de savoir quoi charger avant de calculer.
 */
function march(s: Sample, terrain: TerrainLookup, forest: ForestLookup): MarchResult {
  if (s.altitude <= 0) return { state: 'night', forestMissing: false }
  let forestMissing = false
  const shades = (p: LngLat): boolean => {
    const c = forest(p)
    if (c == null) { forestMissing = true; return false }
    return c !== FOREST_NONE && !(c === FOREST_BROAD && s.leavesOff)
  }

  const tanA = Math.tan(s.altitude)
  const treeRange = Math.min(FOREST_MAX_RANGE_M, CANOPY_M / tanA)
  // Sous les arbres, ou arbres tout proches (sol supposé plat à cette distance).
  let underTrees = shades(s.here)
  for (let d = EDGE_STEP_M; d < FIRST_STEP_M && d <= treeRange && !underTrees; d += EDGE_STEP_M) {
    if (shades(destination(s.here, s.bearing, d))) underTrees = true
  }

  const h0 = terrain(Z_NEAR, s.here)
  const eye = (h0 ?? 0) + EYE_M
  const maxD = Math.min(MAX_RANGE_M, MAX_RELIEF_M / tanA)
  let terrainMissing = h0 == null
  for (let d = FIRST_STEP_M; d <= maxD; d += Math.max(MIN_STEP_M, d * STEP_GROWTH)) {
    const p = destination(s.here, s.bearing, d)
    // Lu avant le terrain : la passe de collecte doit noter ces tuiles aussi.
    const treesHere = !underTrees && d <= treeRange && shades(p)
    const e = terrain(d < NEAR_LIMIT_M ? Z_NEAR : Z_FAR, p)
    if (e == null) { terrainMissing = true; continue }
    if (h0 == null) continue
    const rayH = eye + d * tanA - (d * d * (1 - REFRACTION_K)) / (2 * EARTH_R)
    // Le relief l'emporte : c'est l'ombre la plus sûre des deux.
    if (e > rayH) return { state: 'shade', forestMissing }
    if (treesHere && e + CANOPY_M > rayH) underTrees = true
  }
  if (underTrees) return { state: 'forest', forestMissing }
  return { state: terrainMissing ? 'unknown' : 'sun', forestMissing }
}

// ─── Itinéraire ──────────────────────────────────────────────────────────────

export interface SunExposure {
  /** Un état par sommet de la géométrie. */
  states: SunState[]
  /** Faux si des tuiles de forêt manquaient (masque pas encore publié, hors ligne). */
  forestAvailable: boolean
}

/**
 * État soleil / ombre de chaque sommet de `geom`, pour un départ à `departure` et une
 * vitesse moyenne constante `speedKmh`.
 */
export async function computeSunExposure(
  geom: Coord[], departure: Date, speedKmh: number,
  // Secondes depuis le départ à chaque sommet ; à défaut, allure constante.
  times?: number[],
): Promise<SunExposure> {
  if (geom.length === 0 || !(speedKmh > 0)) return { states: geom.map(() => 'unknown'), forestAvailable: true }
  const mps = speedKmh / 3.6
  const t0 = departure.valueOf()

  // Points de calcul, au plus tous les SAMPLE_SPACING_M (le dernier sommet toujours).
  const samples: Sample[] = []
  let cum = 0
  let lastSampled = -Infinity
  for (let i = 0; i < geom.length; i++) {
    if (i > 0) cum += haversine(geom[i - 1], geom[i])
    if (cum - lastSampled < SAMPLE_SPACING_M && i !== geom.length - 1) continue
    lastSampled = cum
    const here: LngLat = [geom[i][0], geom[i][1]]
    const at = new Date(t0 + (times?.[i] ?? cum / mps) * 1000)
    const { altitude, bearing } = sunPosition(at, here[0], here[1])
    samples.push({ idx: i, here, altitude, bearing, leavesOff: leavesOff(at) })
  }

  // Passe 1 : les tuiles dont les rayons ont besoin. Les lookups rendent « pas de
  // forêt » pour que le rayon soit suivi jusqu'au bout (toutes les tuiles possibles).
  const terrainKeys = new Set<string>()
  const forestKeys = new Set<string>()
  for (const s of samples) {
    march(
      s,
      (z, p) => { terrainKeys.add(tileKeyAt(z, p[0], p[1])); return null },
      (p) => { forestKeys.add(forestTileKeyAt(p[0], p[1])); return FOREST_NONE },
    )
  }
  const [terrainTiles, forestTiles]: [Map<string, TerrainTile>, Map<string, ForestTile>] = await Promise.all([
    loadTerrainTiles(terrainKeys),
    loadForestTiles(forestKeys),
  ])

  // Passe 2 : le calcul, puis chaque sommet reprend l'état du dernier point calculé.
  const terrain: TerrainLookup = (z, p) => elevationAt(terrainTiles, z, p[0], p[1])
  const forest: ForestLookup = (p) => forestAt(forestTiles, p[0], p[1])
  const states: SunState[] = new Array(geom.length)
  let forestAvailable = true
  let k = 0
  let current: SunState = 'unknown'
  for (let i = 0; i < geom.length; i++) {
    if (k < samples.length && samples[k].idx === i) {
      const r = march(samples[k++], terrain, forest)
      current = r.state
      if (r.forestMissing) forestAvailable = false
    }
    states[i] = current
  }
  return { states, forestAvailable }
}

/** Arêtes regroupées par état (celui du sommet de départ), en features pour MapLibre. */
export function buildSunSegments(coords: LngLat[], states: SunState[]): any[] {
  const features: any[] = []
  let j = 0
  while (j < coords.length - 1) {
    const state = states[j] ?? 'unknown'
    let k = j + 1
    while (k < coords.length - 1 && (states[k] ?? 'unknown') === state) k++
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords.slice(j, k + 1) },
      properties: { sun: state },
    })
    j = k
  }
  return features
}

export function sunPaintExpression(): any[] {
  return [
    'match', ['coalesce', ['get', 'sun'], 'unknown'],
    'sun', SUN_COLORS.sun, 'forest', SUN_COLORS.forest, 'shade', SUN_COLORS.shade,
    'night', SUN_COLORS.night,
    SUN_COLORS.unknown,
  ]
}
