// Préférences utilisateur injectées dans la page via <meta name="user-preferences">
// (cf. layouts/application.html.erb, rempli pour les utilisateurs connectés).
//
// Lisible à la fois par les composants Vue et par les modules hors-Vue
// (placesStore, routeHelpers). Tombe sur des valeurs par défaut sûres quand la
// balise est absente — page publique, utilisateur déconnecté, navigation partagée.
//
// Le schéma reflète User::DEFAULT_PREFERENCES côté serveur.

import { isProfileValidForSport, catalogDefaultForSport } from './brouter'
import { csrfToken } from './csrf'

export type MapStyleId = 'cyclosm' | 'topo' | 'swisstopo' | 'swissgrau' | 'swissimage' | 'liberty' | 'ignplan' | 'ignortho' | 'atbasemap' | 'atgrau' | 'atortho' | 'debasemap' | 'degrau' | 'detopplus'
export type Sport = 'cycling' | 'mtb' | 'hiking' | 'snowshoe' | 'nordic' | 'skitour'

export const SPORTS: Sport[] = ['cycling', 'mtb', 'hiking', 'snowshoe', 'nordic', 'skitour']

// Les sports par saison : les sélecteurs les montrent sur deux lignes.
export const SPORT_SEASONS: { key: 'summer' | 'winter'; sports: Sport[] }[] = [
  { key: 'summer', sports: ['cycling', 'mtb', 'hiking'] },
  { key: 'winter', sports: ['snowshoe', 'nordic', 'skitour'] },
]

// Réglages d'un sport. Tout ce qui dépend de la pratique vit ici plutôt qu'au premier
// niveau : le sport courant (cf. currentSport) sélectionne le bloc à lire.
export interface SportPreferences {
  speed: number
  route_profile: string
  // Diamètre (m) de détection d'amas de virages dans le créateur.
  turn_anomaly_m: number
  // Écart (m) au-delà duquel un point d'étape accroché loin du clic est signalé.
  snap_warn_m: number
  map: { overlays: string[] }
  route: { color: string; opacity: number; width: number }
  climb_detection: {
    min_grade: number
    min_gain_m: number
    min_length_m: number
    grade_smoothing_m: number
    merge_gap_m: number
  }
  // Navigation guidée : aspect du tracé, indicateurs de direction, distances et cadences
  // des annonces de virage.
  navigation: {
    line_width: number
    line_color: string
    line_opacity: number
    turn_marker_size: number
    turn_marker_color: string
    turn_marker_icon_color: string
    turn_alert_m: number
    turn_hint_m: number
    turn_urgent_m: number
    turn_now_m: number
    turn_repeat_count: number
    turn_repeat: boolean
    turn_repeat_ms: number
    turn_repeat_urgent_count: number
    turn_repeat_urgent: boolean
    turn_repeat_urgent_ms: number
    turn_green_hold_m: number
    turn_green_hold_s: number
  }
}

// Objectif d'entraînement et sortie visée. Miroir de User::DEFAULT_PREFERENCES["training"],
// et liste blanche partagée avec ProfilesController::ALLOWED_TRAINING_GOALS.
//
// Réglages de compte et non de navigateur (ils ont vécu dans le localStorage) : c'est
// ce couple qui fixe le plancher de fatigue, donc le plafond de charge que l'app
// compagnon affiche au guidon. Deux stockages locaux donneraient deux plafonds.
export interface TargetEventPref {
  date: string
  distance_km: number
  intensity: EventIntensity
}

export const TRAINING_GOALS = ['improve_fast', 'improve_slow', 'maintain', 'peak'] as const
export const EVENT_INTENSITIES = ['easy', 'tempo', 'race'] as const

export type TrainingGoal = typeof TRAINING_GOALS[number]
export type EventIntensity = typeof EVENT_INTENSITIES[number]

export interface TrainingPreferences {
  goal: TrainingGoal
  event: TargetEventPref | null
}

// Sections réorganisables de l'onglet Statistiques d'une activité, dans leur ordre par
// défaut. Miroir de User::ACTIVITY_STATS_SECTION_KEYS (liste blanche côté serveur).
export const ACTIVITY_STATS_SECTION_KEYS = [
  'intervals', 'efforts', 'segment', 'runs', 'tour', 'swim', 'training', 'overview', 'climbs', 'thresholds',
  'power_curve', 'peak_powers', 'splits', 'laps',
] as const
export type ActivityStatsSectionKey = typeof ACTIVITY_STATS_SECTION_KEYS[number]
export interface ActivityStatsSection {
  key: ActivityStatsSectionKey
  visible: boolean
}

export interface UserPreferences {
  // Fond favori et bascule automatique, communs à tous les sports : `default_style` = favori,
  // `fallback_styles` = fonds de secours par ordre de préférence, pris quand `auto_switch` est
  // actif et que le favori (`default_style`) n'a plus de tuiles lisibles sous la vue ; le
  // premier lisible gagne, le dernier sert de dernier recours.
  map_switch: { default_style: MapStyleId; fallback_styles: MapStyleId[]; auto_switch: boolean }
  training: TrainingPreferences
  activity_stats: { sections: ActivityStatsSection[] }
  friends: { default_visibility: 'private' | 'friends'; discoverable: boolean }
  points_of_interest: {
    show_cemeteries: boolean
    show_bakeries: boolean
    show_localities: boolean
    show_water: boolean
    show_food: boolean
    show_viewpoints: boolean
    show_cols: boolean
    show_toilets: boolean
    show_picnic: boolean
    show_parking: boolean
    show_supermarkets: boolean
    show_stations: boolean
    show_fuel: boolean
    radius_m: number
    alert_m: number
  }
  search: { country_codes: string[]; worldwide_fallback: boolean }
  navigation: { default_style: MapStyleId; zoom: number; nav_fps: number; sound_volume: number; show_climb_card: boolean; auto_map_style: boolean; auto_reroute: boolean; auto_reroute_cooldown_s: number }
  display: {
    default_sport: Sport
    show_grade_colors: boolean
    show_elevation_chart: boolean
    show_chain_widget: boolean
    show_performance_widget: boolean
    show_friends_feed: boolean
    home_order: string[]
  }
  sports: Record<Sport, SportPreferences>
}

// Réglages communs à tous les sports ; seuls ceux qu'on différencie sont passés en
// argument (miroir de User.sport_defaults).
function sportDefaults(
  speed: number,
  route_profile: string,
  turn_anomaly_m: number,
  climb_detection: SportPreferences['climb_detection'],
  overlays: string[] = [],
): SportPreferences {
  return {
    speed,
    route_profile,
    turn_anomaly_m,
    snap_warn_m: 25,
    map: { overlays },
    route: { color: '#7c3aed', opacity: 0.8, width: 5 },
    climb_detection,
    navigation: {
      line_width: 40,
      line_color: '#7c3aed',
      line_opacity: 0.8,
      turn_marker_size: 25,
      turn_marker_color: '#f97316',
      turn_marker_icon_color: '#ffffff',
      turn_alert_m: 100,
      turn_hint_m: 150,
      turn_urgent_m: 50,
      turn_now_m: 15,
      turn_repeat_count: 3,
      turn_repeat: false,
      turn_repeat_ms: 2000,
      turn_repeat_urgent_count: 5,
      turn_repeat_urgent: false,
      turn_repeat_urgent_ms: 1000,
      turn_green_hold_m: 100,
      turn_green_hold_s: 10,
    },
  }
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  map_switch: { default_style: 'cyclosm', fallback_styles: [], auto_switch: false },
  training: { goal: 'improve_slow', event: null },
  activity_stats: { sections: ACTIVITY_STATS_SECTION_KEYS.map((key) => ({ key, visible: true })) },
  friends: { default_visibility: 'private', discoverable: false },
  points_of_interest: {
    show_cemeteries: true,
    show_bakeries: true,
    show_localities: false,
    show_water: true,
    show_food: false,
    show_viewpoints: false,
    show_cols: true,
    show_toilets: false,
    show_picnic: false,
    show_parking: false,
    show_supermarkets: false,
    show_stations: false,
    show_fuel: false,
    radius_m: 1500,
    alert_m: 100,
  },
  search: {
    country_codes: ['ch', 'fr', 'it', 'at', 'de'],
    worldwide_fallback: false,
  },
  navigation: { default_style: 'liberty', zoom: 17, nav_fps: 8, sound_volume: 100, show_climb_card: true, auto_map_style: true, auto_reroute: true, auto_reroute_cooldown_s: 10 },
  display: {
    default_sport: 'cycling',
    show_grade_colors: true,
    show_elevation_chart: true,
    show_chain_widget: true,
    show_performance_widget: true,
    show_friends_feed: true,
    home_order: ['actions', 'chain', 'plan', 'friends_feed', 'buttons'],
  },
  // Sur climb_detection, `min_grade` ouvre et ferme une montée en comparant la pente lissée
  // point par point. L'altitude étant quantifiée au mètre, une fenêtre de w mètres laisse un
  // bruit de ±100/w % : le couple (grade_smoothing_m, min_grade) est calé sur
  // min_grade ≈ 2 × 100/grade_smoothing_m, sinon le bruit hache la montée. Miroir de
  // User::DEFAULT_PREFERENCES.
  sports: {
    cycling: sportDefaults(18, 'preset-cycling-trekking', 100,
      { min_grade: 3, min_gain_m: 50, min_length_m: 500, grade_smoothing_m: 60, merge_gap_m: 500 }),
    mtb: sportDefaults(14, 'preset-mtb-gravel', 80,
      { min_grade: 4, min_gain_m: 50, min_length_m: 300, grade_smoothing_m: 40, merge_gap_m: 300 }),
    hiking: sportDefaults(4.5, 'preset-hiking-mountain', 60,
      { min_grade: 6, min_gain_m: 100, min_length_m: 250, grade_smoothing_m: 30, merge_gap_m: 200 }),
    snowshoe: sportDefaults(3, 'snowshoe', 60,
      { min_grade: 6, min_gain_m: 100, min_length_m: 250, grade_smoothing_m: 30, merge_gap_m: 200 }, ['schneeschuhrouten']),
    nordic: sportDefaults(10, 'nordic', 80,
      { min_grade: 4, min_gain_m: 50, min_length_m: 300, grade_smoothing_m: 40, merge_gap_m: 300 }, ['nordic_pistes']),
    skitour: sportDefaults(4, 'skitour', 60,
      { min_grade: 6, min_gain_m: 100, min_length_m: 250, grade_smoothing_m: 30, merge_gap_m: 200 }, ['skitouren']),
  },
}

let cached: UserPreferences | null = null

export function userPreferences(): UserPreferences {
  if (cached) return cached
  cached = parse()
  return cached
}

// ─── Sport courant ────────────────────────────────────────────────────────────
// Les réglages par sport sont lus depuis des modules sans accès au sport (routeHelpers,
// pageState) autant que depuis des composants qui, eux, le connaissent. Plutôt que de
// faire descendre le sport dans chaque appel, la page déclare le sien une fois — celui
// de l'itinéraire ouvert — et tout le monde lit le même. Hors page d'itinéraire (résumé
// d'activité, liste), c'est le sport par défaut du profil qui sert.

let activeSport: Sport | null = null

// À appeler dès que le sport de la page est connu (chargement d'un itinéraire, choix
// du sport dans le créateur). Sans effet sur les préférences enregistrées.
export function setActiveSport(sport: Sport): void {
  activeSport = sport
}

export function currentSport(): Sport {
  return activeSport ?? userPreferences().display.default_sport
}

// Bloc de réglages d'un sport (celui de la page par défaut), défauts compris.
export function sportPreferences(sport: Sport = currentSport()): SportPreferences {
  return userPreferences().sports[sport] ?? DEFAULT_PREFERENCES.sports[sport] ?? DEFAULT_PREFERENCES.sports.cycling
}

// Présence de la balise = utilisateur connecté (cf. layouts/application.html.erb).
// Les visiteurs déconnectés tombent sur les valeurs par défaut, sans profil à mettre
// à jour côté serveur.
// Le test du `document` n'est pas de la superstition : les composables qui appellent
// les miroirs ci-dessous tournent aussi hors DOM (tests unitaires en environnement
// node), et un réglage best-effort ne doit pas faire échouer son appelant.
export function isLoggedIn(): boolean {
  if (typeof document === 'undefined') return false
  return !!document.querySelector('meta[name="user-preferences"]')
}

// Reporte sur le profil le style de carte choisi dans le créateur d'itinéraire : il
// devient le fond favori du compte, commun à tous les sports. Met à jour le cache local puis envoie l'objet
// complet de préférences (PATCH /api/profile/preferences attend tout l'objet et assainit
// le reste). Best-effort : silencieux pour les visiteurs déconnectés et tolérant aux
// erreurs réseau — ce n'est qu'un miroir d'un réglage de vue.
export function persistDefaultMapStyle(styleId: MapStyleId): void {
  if (!isLoggedIn()) return
  const prefs = userPreferences()
  const map = prefs.map_switch
  if (map.default_style === styleId) return
  map.default_style = styleId
  patchPreferencesQuietly(prefs)
}

// Chaîne d'essai de la bascule automatique : favori, puis secours dans l'ordre, sans doublon.
// Moins de deux éléments = rien à basculer.
export function mapStyleChain(): string[] {
  const { default_style, fallback_styles } = userPreferences().map_switch
  return [...new Set([default_style as string, ...(fallback_styles as string[])])]
}

// Interrupteur « bascule automatique » du créateur (même réglage que dans le profil).
export function persistAutoSwitch(value: boolean, _sport?: Sport): void {
  if (!isLoggedIn()) return
  const prefs = userPreferences()
  const map = prefs.map_switch
  if (map.auto_switch === value) return
  map.auto_switch = value
  patchPreferencesQuietly(prefs)
}

// Style de carte de la navigation guidée : global, contrairement à celui du créateur.
export function persistNavigationStyle(styleId: MapStyleId): void {
  if (!isLoggedIn()) return
  const prefs = userPreferences()
  if (prefs.navigation.default_style === styleId) return
  prefs.navigation.default_style = styleId
  patchPreferencesQuietly(prefs)
}

// Reporte sur le profil le zoom de la caméra réglé en cours de navigation : il devient
// le réglage par défaut du compte (même contrat best-effort que persistDefaultMapStyle).
export function persistNavCamera(zoom: number): void {
  if (!isLoggedIn()) return
  const prefs = userPreferences()
  if (prefs.navigation.zoom === zoom) return
  prefs.navigation.zoom = zoom
  patchPreferencesQuietly(prefs)
}

// Miroir des overlays actifs sur le profil, pour le sport courant (même contrat que
// persistDefaultMapStyle).
export function persistOverlays(overlays: string[], sport: Sport = currentSport()): void {
  if (!isLoggedIn()) return
  const prefs = userPreferences()
  prefs.sports[sport].map.overlays = [...overlays]
  patchPreferencesQuietly(prefs)
}

// Vitesse moyenne d'un sport, enregistrée sur le profil depuis la page des
// itinéraires (elle pilote le temps de parcours estimé ET le TSS estimé, cf.
// routeLoad.ts). Contrairement aux miroirs de réglages de vue ci-dessus, c'est ici
// une saisie explicite de l'utilisateur : on renvoie la promesse pour que
// l'appelant puisse signaler l'échec plutôt que de le perdre en silence.
export function persistSportSpeed(sport: Sport, speed: number): Promise<void> {
  if (!isLoggedIn()) return Promise.resolve()
  const prefs = userPreferences()
  const previous = prefs.sports[sport].speed
  if (previous === speed) return Promise.resolve()

  // Le cache doit porter la nouvelle valeur pour être envoyé — mais un échec doit
  // la remettre comme avant, sinon la garde ci-dessus prendrait une nouvelle
  // tentative pour un no-op et la vitesse ne serait jamais enregistrée.
  prefs.sports[sport].speed = speed
  return patchPreferences(prefs).catch((e) => {
    prefs.sports[sport].speed = previous
    throw e
  })
}

// Objectif d'entraînement / sortie visée, enregistrés sur le profil depuis la page
// Performances et le widget d'accueil.
//
// Best-effort comme les miroirs de réglages de vue, et pour la même raison : le
// composable a déjà mis à jour son état, l'écran montre le nouvel objectif, et une
// coupure réseau ne doit pas ramener l'utilisateur en arrière au milieu d'un réglage.
// Ce qu'on perd alors est un choix d'un clic, que le prochain rechargement propose à
// nouveau — pas une donnée qu'on ne peut pas reconstituer.
export function persistTrainingPlan(training: TrainingPreferences): void {
  if (!isLoggedIn()) return
  const prefs = userPreferences()
  prefs.training = { goal: training.goal, event: training.event }
  patchPreferencesQuietly(prefs)
}

// Ordre et visibilité des sections de l'onglet Statistiques d'une activité. Endpoint
// dédié en fusion (comme /api/athlete) : n'envoie que ce réglage. Best-effort — la page
// a déjà réarrangé ses sections, un échec réseau ne fait que perdre la disposition au
// prochain chargement.
export function persistActivityStatsSections(sections: ActivityStatsSection[]): void {
  const prefs = userPreferences()
  prefs.activity_stats = { sections: sections.map(({ key, visible }) => ({ key, visible })) }
  if (!isLoggedIn()) return
  void fetch('/api/profile/activity_stats', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-CSRF-Token': csrfToken(),
    },
    credentials: 'same-origin',
    body: JSON.stringify({ activity_stats: prefs.activity_stats }),
  }).catch(() => { /* ignore — miroir best-effort */ })
}

// Même contrat que User.normalize_activity_stats_sections : clés connues, dédoublonnées,
// dans l'ordre reçu ; une section connue absente (ajoutée après l'enregistrement de la
// disposition) est rajoutée visible juste après sa voisine de la liste par défaut.
export function normalizeActivityStatsSections(raw: unknown): ActivityStatsSection[] {
  const out: ActivityStatsSection[] = []
  const seen = new Set<string>()
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const key = item?.key
      if (!ACTIVITY_STATS_SECTION_KEYS.includes(key) || seen.has(key)) continue
      seen.add(key)
      out.push({ key, visible: item.visible !== false })
    }
  }
  ACTIVITY_STATS_SECTION_KEYS.forEach((key, i) => {
    if (seen.has(key)) return
    const prev = i > 0 ? out.findIndex((s) => s.key === ACTIVITY_STATS_SECTION_KEYS[i - 1]) : -1
    out.splice(prev + 1, 0, { key, visible: true })
    seen.add(key)
  })
  return out
}

// PATCH de l'objet complet de préférences — l'endpoint attend tout l'objet et
// assainit le reste. Rejette sur échec : à l'appelant de décider quoi en faire.
function patchPreferences(prefs: UserPreferences): Promise<void> {
  return fetch('/api/profile/preferences', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-CSRF-Token': csrfToken(),
    },
    credentials: 'same-origin',
    body: JSON.stringify({ preferences: prefs }),
  }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  })
}

// Variante des miroirs de réglages de vue : silencieuse pour les visiteurs
// déconnectés (garde en amont) et tolérante aux erreurs réseau — perdre le miroir
// d'un fond de carte ne mérite pas d'embêter l'utilisateur.
function patchPreferencesQuietly(prefs: UserPreferences): void {
  void patchPreferences(prefs).catch(() => { /* ignore — miroir best-effort */ })
}

function parse(): UserPreferences {
  try {
    const raw = document
      .querySelector('meta[name="user-preferences"]')
      ?.getAttribute('content')
    if (!raw) return DEFAULT_PREFERENCES
    const incoming = JSON.parse(raw) as Partial<UserPreferences>
    const d = DEFAULT_PREFERENCES
    return {
      map_switch: {
        default_style: incoming.map_switch?.default_style || d.map_switch.default_style,
        fallback_styles: Array.isArray(incoming.map_switch?.fallback_styles) ? incoming.map_switch.fallback_styles : [],
        auto_switch: incoming.map_switch?.auto_switch === true,
      },
      training: parseTraining(incoming.training),
      activity_stats: { sections: normalizeActivityStatsSections(incoming.activity_stats?.sections) },
      friends: {
        default_visibility: incoming.friends?.default_visibility === 'friends' ? 'friends' : 'private',
        discoverable: incoming.friends?.discoverable === true,
      },
      points_of_interest: { ...d.points_of_interest, ...incoming.points_of_interest },
      search: {
        country_codes: Array.isArray(incoming.search?.country_codes)
          ? incoming.search.country_codes
          : d.search.country_codes,
        worldwide_fallback: typeof incoming.search?.worldwide_fallback === 'boolean'
          ? incoming.search.worldwide_fallback
          : d.search.worldwide_fallback,
      },
      navigation: { ...d.navigation, ...incoming.navigation },
      display: { ...d.display, ...incoming.display },
      sports: Object.fromEntries(
        SPORTS.map((sport) => [sport, parseSport(d.sports[sport], incoming.sports?.[sport])]),
      ) as Record<Sport, SportPreferences>,
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

// L'objectif d'un compte, tel que le serveur l'a assaini. Un événement incomplet vaut
// « pas d'objectif daté » (même arbitrage que ProfilesController#sanitize_target_event) :
// l'affûtage se compte en jours et le TSS visé se déduit de la distance, donc un
// événement à moitié rempli ferait dériver la charge au lieu de la piloter.
function parseTraining(incoming?: Partial<TrainingPreferences>): TrainingPreferences {
  const goal = incoming?.goal
  const event = incoming?.event
  const distance = Number(event?.distance_km)
  return {
    goal: TRAINING_GOALS.includes(goal!) ? goal! : DEFAULT_PREFERENCES.training.goal,
    event:
      event && typeof event.date === 'string' && Number.isFinite(distance) && distance > 0
        ? {
            date: event.date,
            distance_km: distance,
            intensity: EVENT_INTENSITIES.includes(event.intensity) ? event.intensity : 'tempo',
          }
        : null,
  }
}

function parseSport(defaults: SportPreferences, incoming?: Partial<SportPreferences>): SportPreferences {
  return {
    ...defaults,
    ...incoming,
    map: {
      ...defaults.map,
      ...incoming?.map,
      overlays: Array.isArray(incoming?.map?.overlays) ? incoming.map.overlays : defaults.map.overlays,
    },
    route: { ...defaults.route, ...incoming?.route },
    climb_detection: { ...defaults.climb_detection, ...incoming?.climb_detection },
    navigation: { ...defaults.navigation, ...incoming?.navigation },
  }
}

// Vitesse moyenne (km/h) configurée pour une catégorie d'activité, avec repli sur
// la valeur par défaut du sport. Source unique pour l'estimation du temps de parcours
// (créateur d'itinéraire + liste).
export function speedForSport(sport: Sport): number {
  const v = sportPreferences(sport).speed
  if (Number.isFinite(v) && v >= 3 && v <= 80) return v
  return DEFAULT_PREFERENCES.sports[sport]?.speed ?? 18
}

// Diamètre (m) de détection d'amas de virages configuré pour une catégorie d'activité,
// avec repli sur la valeur par défaut du sport. Source unique pour le créateur
// d'itinéraire (cf. detectTurnAnomalies).
export function turnAnomalyDiameterForSport(sport: Sport): number {
  const v = sportPreferences(sport).turn_anomaly_m
  if (Number.isFinite(v) && v >= 30 && v <= 200) return v
  return DEFAULT_PREFERENCES.sports[sport]?.turn_anomaly_m ?? 100
}

// Écart (m) au-delà duquel un point d'étape accroché loin de l'endroit cliqué est signalé
// dans le créateur, configuré pour une catégorie d'activité. Bornes alignées sur
// ProfilesController::SNAP_WARN_RANGE.
export function snapWarnDistanceForSport(sport: Sport): number {
  const v = sportPreferences(sport).snap_warn_m
  if (Number.isFinite(v) && v >= 10 && v <= 200) return v
  return DEFAULT_PREFERENCES.sports[sport]?.snap_warn_m ?? 25
}

// Profil de routage BRouter par défaut pour un sport : préférence compte si elle
// désigne un profil valide pour ce sport, sinon défaut catalogue. Source unique
// pour l'initialisation du store et le changement de sport dans le créateur.
export function routeProfileForSport(sport: Sport): string {
  const pref = sportPreferences(sport).route_profile
  if (pref && isProfileValidForSport(pref, sport)) return pref
  return catalogDefaultForSport(sport)
}
