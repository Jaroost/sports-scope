import { haversine } from './routeHelpers'
import type { LngLat } from './routeHelpers'
import { POI_CATEGORIES } from './poiCategories'

// « La boulangerie la plus proche », « la gare d'Auvernier » dictés dans l'appli compagnon :
// pas un nom de lieu que Nominatim saurait trouver, mais une catégorie de POI — autour de
// la position, ou autour d'une localité nommée. Même catalogue et même route que les POI
// de la carte (/api/geocode/places), donc mêmes données, servies par notre base.

// Mots que le cycliste dit → clé de catégorie (`key` de poiCategories.ts). Volontairement
// restreint aux catégories ponctuelles : « la localité la plus proche » n'a pas de sens
// comme destination. Les motifs s'appliquent au texte de `simplify` (minuscules,
// apostrophes en espaces, accents gardés).
const KEYWORDS: Array<[key: string, pattern: string]> = [
  ['bakeries', 'boulangeries?|boulanger|p[âa]tisseries?'],
  ['supermarkets', 'supermarch[ée]s?|[ée]piceries?|sup[ée]rettes?|magasins?|commerces?'],
  // Avant les gares : « station » seule n'y est pas, mais l'ordre protège d'un ajout futur.
  ['fuel', 'stations?[ -](?:d )?essence|stations?[ -]services?|pompes? [àa] essence|essence|benzin|carburant'],
  ['stations', 'gares?|haltes?|stations? de train'],
  ['water', 'fontaines?|points? d eau|eau potable'],
  ['food', 'restaurants?|restos?|caf[ée]s?|manger|auberges?|bistrots?'],
  ['viewpoints', 'points? de vue|belv[ée]d[èe]res?'],
  ['cols', 'cols?'],
  ['toilets', 'toilettes?|wc'],
  ['picnic', 'pique-?niques?|aires? de pique-?nique'],
  ['parking', 'parkings?'],
  ['cemeteries', 'cimeti[èe]res?'],
]

// Enseignes : dire le nom suffit (« la Migros la plus proche ») — POI dont le nom contient
// l'enseigne (`extract.py` y ajoute le tag `brand` quand le nom l'omet). Les stations-service
// avant les supermarchés : « Coop Pronto » est une station, « Coop » un supermarché.
const SUPERMARKET_BRANDS = [
  'migrolino', 'migros', 'coop', 'denner', 'volg', 'lidl', 'aldi', 'spar', 'manor',
  'carrefour', 'intermarch[ée]', 'leclerc', 'casino', 'super u', 'auchan', 'monoprix',
  'franprix', 'edeka', 'rewe', 'penny', 'netto', 'billa', 'hofer', 'conad', 'esselunga',
]
const FUEL_BRANDS = [
  'coop pronto', 'shell', 'bp', 'agrola', 'avia', 'tamoil', 'esso', 'socar',
  'migrol', 'ruedi r[üu]ssel', 'totalenergies', 'total', 'aral', 'q8',
]
const BRANDS: Array<[brand: string, key: string]> = [
  ...FUEL_BRANDS.map((b): [string, string] => [b, 'fuel']),
  ...SUPERMARKET_BRANDS.map((b): [string, string] => [b, 'supermarkets']),
]

// Catégories dont les POI portent un nom propre qui *est* le lieu : « col de la Forclaz »,
// « point de vue du Chasseral » nomment un endroit, ils ne demandent pas le col le plus
// proche de « la Forclaz ». Pas de lecture « catégorie + localité » pour elles.
const NAMED_PLACES = new Set(['cols', 'viewpoints'])

// « …le/la plus proche », « près d'ici », « à proximité », « autour de moi ».
const NEAREST = '(?:(?:le |la |les )?plus (?:proches?|pr[èe]s)|proches?|pas loin|pr[èe]s d ici|pr[èe]s de moi|[àa] proximit[ée]|autour(?: de moi)?|dans le coin|du coin|ici)'

const ARTICLE = '(?:(?:le|la|les|l|un|une|des|du|au|aux) )?'

// « de la Brévine », « d'Auvernier », « à Couvet », « près de Fleurier » : préposition puis
// la localité, article compris (« La Brévine » s'appelle ainsi).
const NEAR_PLACE = /^(?:proches? de|proches? d|pr[èe]s de|pr[èe]s d|[àa] c[ôo]t[ée] de|[àa] c[ôo]t[ée] d|vers|de|d|du|des|[àa]|au|aux|en|dans|sur) (.+)$/

/** Minuscules, apostrophes et ponctuation en espaces ; les accents et tirets restent. */
function simplify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface PoiIntent {
  /** Clé de catégorie (`key` de poiCategories.ts). */
  key: string
  /** Enseigne à retrouver dans le nom (« migros »), si la phrase en nomme une. */
  brand?: string
  /** Localité autour de laquelle chercher, telle que dite ; absente = autour de la position. */
  near?: string
}

/**
 * Ce que vise une demande de POI, ou `null` si la phrase n'en est pas une (c'est alors un
 * nom de lieu, cherché tel quel). Trois formes, catégorie (ou enseigne) **en tête** :
 *   - seule : « une boulangerie », « la Migros » → la plus proche ;
 *   - suivie d'une proximité : « le restaurant proche », « la Migros la plus proche » ;
 *   - suivie d'une localité : « la boulangerie de la Brévine », « gare d'Auvernier ».
 * Toute autre suite (« restaurant Le Cerf ») est un nom propre. En dehors de ça, une
 * proximité et une catégorie n'importe où (« une fontaine près d'ici, vite ») suffisent.
 */
export function poiIntent(query: string): PoiIntent | null {
  const text = simplify(query)
  if (!text) return null

  for (const [brand, key] of BRANDS) {
    const m = new RegExp(`^${ARTICLE}(${brand})(?: (.+))?$`).exec(text)
    if (m) {
      const intent = withRest({ key, brand: m[1] }, m[2])
      if (intent) return intent
    }
  }
  for (const [key, pattern] of KEYWORDS) {
    const m = new RegExp(`^${ARTICLE}(?:${pattern})(?: (.+))?$`).exec(text)
    if (!m) continue
    const intent = withRest({ key }, m[1])
    if (intent) return intent
  }

  // Forme libre, comme avant : une proximité ET une catégorie quelque part. Bornes de mot
  // écrites à la main : `\b` ne connaît que l'ASCII (« épicerie » n'en aurait pas).
  const has = (pattern: string) => new RegExp(`(?:^| )(?:${pattern})(?= |$)`).test(text)
  if (!has(NEAREST)) return null
  for (const [brand, key] of BRANDS) if (has(brand)) return { key, brand }
  for (const [key, pattern] of KEYWORDS) if (has(pattern)) return { key }
  return null
}

// La suite de la phrase après la catégorie : rien ou une proximité → autour de soi ;
// une préposition et un nom → autour de cette localité ; autre chose → pas un POI.
function withRest(intent: PoiIntent, rest: string | undefined): PoiIntent | null {
  if (!rest || new RegExp(`^${NEAREST}$`).test(rest)) {
    // « Le col » seul est bien « le col le plus proche » ; c'est « col de X » qui nomme.
    return intent
  }
  if (NAMED_PLACES.has(intent.key)) return null
  const place = NEAR_PLACE.exec(rest)?.[1]
  return place ? { ...intent, near: place } : null
}

export interface NearestPoi {
  name: string
  lat: number
  lng: number
  distM: number
}

// Rayons essayés de proche en proche : une boulangerie est presque toujours à 5 km, une
// aire de pique-nique rarement. Évite de tirer tout un massif pour trouver ce qui est en
// bas de la rue.
const RADII_KM = [3, 10, 30]

function bboxAround([lng, lat]: LngLat, km: number) {
  const dLat = km / 111
  const dLng = km / (111 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)))
  return { south: lat - dLat, north: lat + dLat, west: lng - dLng, east: lng + dLng }
}

/**
 * Le POI de la catégorie [key] le plus proche de [from] à vol d'oiseau, ou `null`
 * (rien dans 30 km, catalogue indisponible). À vol d'oiseau et pas à l'itinéraire :
 * un calcul BRouter par candidat serait disproportionné, et c'est le trajet lancé
 * ensuite qui donnera la vraie distance. [brand] : ne garder que les POI dont le nom
 * contient cette enseigne (accents ignorés). [exactName] : dans le rayon où l'on trouve,
 * un POI portant exactement ce nom passe devant les autres — « la gare d'Auvernier » est la
 * gare « Auvernier », pas l'arrêt de tram « Auvernier Littorail » plus proche du centre.
 */
export async function findNearestPoi(
  key: string, from: LngLat, brand?: string, exactName?: string,
): Promise<NearestPoi | null> {
  const category = POI_CATEGORIES.find((c) => c.key === key)
  if (!category) return null
  for (const km of RADII_KM) {
    const { south, west, north, east } = bboxAround(from, km)
    const res = await fetch(
      `/api/geocode/places?south=${south}&west=${west}&north=${north}&east=${east}&types=${key}`,
    )
    if (!res.ok) return null
    const places: Array<{ lat: number; lng: number; name: string }> = await res.json()
    let best: NearestPoi | null = null
    let bestExact: NearestPoi | null = null
    const wanted = exactName ? fold(exactName).trim() : null
    for (const p of places) {
      if (brand && !fold(p.name).includes(fold(brand))) continue
      const distM = haversine(from, [p.lng, p.lat])
      if (distM > km * 1000) continue
      const poi = { name: p.name, lat: p.lat, lng: p.lng, distM }
      if (!best || distM < best.distM) best = poi
      if (wanted && fold(p.name) === wanted && (!bestExact || distM < bestExact.distM)) bestExact = poi
    }
    if (bestExact) return bestExact
    // Le carré déborde du rayon dans ses coins : on n'a retenu que ce qui est
    // réellement dans le cercle, sinon on élargit.
    if (best) return best
  }
  return null
}

function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

/**
 * Le nom à dire et à donner à la destination. Une gare s'appelle dans OSM du nom de sa
 * localité (« Auvernier ») : seul, il se confondrait avec le village — on dit « Gare
 * d'Auvernier ».
 */
export function poiDisplayName(key: string, name: string): string {
  if (key !== 'stations' || /\bgare\b/i.test(name)) return name
  return /^[aeiouyhàâéèêëîïôûü]/i.test(name) ? `Gare d'${name}` : `Gare de ${name}`
}

/** « 850 m », « 1,2 km », « 14 km » — dit à voix haute par l'appli. */
export function spokenDistance(distM: number): string {
  if (distM < 1000) return `${Math.round(distM / 10) * 10} mètres`
  const km = distM / 1000
  return `${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} kilomètres`
}
