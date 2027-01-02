import { ref, computed, watch, type Ref } from 'vue'
import {
  companionStore,
  type CompanionGears,
  type CompanionTraveledPathPoint,
  type CompanionTraveledPathStyle,
} from './stores/companionStore'
import type {
  CompanionClimbProfile,
  CompanionNavState,
  CompanionPois,
  CompanionResupply,
  CompanionSunAhead,
  CompanionRouteClimbs,
  CompanionRouteProfile,
} from './navHelpers'
import { csrfToken } from './csrf'
import { createSkiLive } from './skiLive'
import { createCompanionMountain } from './companionMountain'
import {
  useTrainingPlan,
  athleteFromSummary,
  type LoadSummary,
  type TrainingBudget,
} from './composables/useTrainingPlan'
import { usePlannedRides, usePlannedLoads } from './composables/usePlannedRides'

// Réception des capteurs de l'application mobile (sports-scope-companion).
//
// L'appli affiche cette page dans un WebView et y pousse l'état de ses capteurs
// BLE en appelant `window.sportsScopeCompanion.push(payload)`. C'est elle qui
// tient les connexions Bluetooth — le navigateur ne sait pas ouvrir le Di2, et
// rien du tout sur iOS.
//
// Le pont est installé sur toutes les pages : dans un navigateur ordinaire il
// n'est jamais appelé, et ne coûte que l'objet global.

interface CompanionPayload {
  at?: string
  source?: string
  heartRate?: number | null
  power?: number | null
  cadence?: number | null
  gears?: CompanionGears | null
  headingDeg?: number | null
  // Le cycliste a explicitement forcé la boussole (couvert forestier, vitesse
  // GPS trop bruitée pour distinguer un arrêt d'un mouvement) : `updateBearing`
  // doit alors priori­ser ce cap avant son propre GPS, pas seulement en dernier
  // recours comme d'habitude — voir sports-scope-companion, `RiderCompass.forced`.
  headingForced?: boolean | null
  sensors?: { name: string; connected: boolean; kinds: string[] }[]
  // Le trajet réellement parcouru, en delta — voir `TraveledPathTracker` côté
  // sports-scope-companion. Contrairement au reste de cette charge utile,
  // absent ou vide ne veut PAS dire « rien à afficher » mais « rien de neuf
  // ce tic » : la ligne déjà affichée reste telle quelle.
  traveledPath?: { points: CompanionTraveledPathPoint[]; reset?: boolean } | null
}

// Canal JavaScript injecté par le WebView de l'appli. Sa seule présence dit
// qu'on tourne dans l'appli, ce qui vaut mieux qu'un reniflage d'user-agent.
interface CompanionChannel { postMessage(message: string): void }

function channel(): CompanionChannel | null {
  const injected = (window as unknown as { SportsScopeCompanion?: CompanionChannel }).SportsScopeCompanion
  return injected ?? null
}

// Vrai quand la page tourne dans l'application mobile.
export function inCompanionApp(): boolean {
  return channel() != null
}

// Veille de la navigation : la page noircit ses pixels mais garde son verrou
// d'écran, donc la dalle reste alimentée — de loin le premier poste de
// consommation sur un guidon, devant le GPS et le BLE. L'appli, elle, peut
// couper le rétroéclairage, ce qu'un navigateur ne sait pas faire.
//
// On envoie l'intention (« je suis en veille »), pas un niveau : le choix du
// réglage appartient à l'appli, qui seule connaît la plateforme. Rien n'est
// endormi au passage — JavaScript, position et détection de virage continuent
// de tourner, et c'est ce qui permet à la page de redemander `normal` d'elle-même
// à l'approche d'un virage.
export function companionScreen(state: 'dimmed' | 'normal'): void {
  channel()?.postMessage(JSON.stringify({ type: 'screen', state }))
}

// ─── Veille demandée par l'appli ───────────────────────────────────────────
//
// L'appui long ne marche que sur la carte : une page de données de l'appli
// peut vouloir la même veille sans avoir de geste à faire sur cette carte-là,
// qu'elle ne montre pas. `sleepEnter()` (installCompanionBridge, plus bas) lui
// donne donc une porte d'entrée, sur le même modèle que les commandes hors
// ligne ci-dessous : RouteNavigation.vue s'enregistre tant que la page de
// navigation est montée, et l'appli n'a qu'à appeler le geste, jamais à
// dupliquer la logique de veille.
interface SleepBridgeHandlers {
  enter(): void
  // Symétrique d'`enter`, pour un bouton Di2 réglé en « sortir de veille »
  // (`ExitSleepAction` côté Dart) — le même geste que le tap sur le voile
  // noir, mais déclenché sans qu'il y ait de voile sous le doigt.
  exit(): void
  // Réveil **automatique** demandé par l'appli, à l'approche d'un virage
  // qu'elle a vu (chien de garde natif, ou retour sur la carte depuis une page
  // de données) : contrairement à `exit`, la page le tient pour l'un des siens
  // et se rendort une fois le virage passé, par la même règle (navAutoWake.ts).
  wake(): void
}

let sleepHandlers: SleepBridgeHandlers | null = null

// Appelé par RouteNavigation.vue au montage et au démontage (`null` alors) : un
// bouton pressé après que la page de navigation a disparu ne doit rien faire.
export function registerSleepHandlers(handlers: SleepBridgeHandlers | null): void {
  sleepHandlers = handlers
}

// Position simulée (page de débug `/routes/:token/simulate`, voir gpsSimulator.ts).
//
// Dans l'appli, `navigator.geolocation` est remplacé côté page : la carte voit donc
// la position simulée, mais Flutter, lui, continuerait de lire le vrai GPS pour le
// tableau de bord, l'enregistrement et le trajet parcouru. On lui renvoie chaque
// fix émis pour qu'il bascule sur la même source que la page.
export interface CompanionSimFix {
  lat: number
  lng: number
  altitudeM: number | null
  speedMps: number | null
  headingDeg: number | null
  accuracyM: number | null
  at: number
}

export function companionSimFix(fix: CompanionSimFix): void {
  channel()?.postMessage(JSON.stringify({ type: 'sim_fix', ...fix }))
}

// Dernier état de navigation publié, pour n'envoyer que ce qui change.
let lastNavJson = ''
let lastNavAt = 0

// Publie l'état de la navigation (virage en cours, hors-trace, arrivée, col) vers
// l'application mobile.
//
// L'appli n'affiche pas forcément la carte : elle peut avoir une page de données
// par-dessus, et c'est ce message qui lui dit de revenir à la carte quand un
// virage approche. Elle n'est donc pas seulement spectatrice — d'où la position du
// virage dans la charge utile, qui lui permet de juger l'approche elle-même si la
// page se tait.
//
// `at` change à chaque fix, donc on compare la charge utile SANS lui : deux fixes
// identiques à l'arrêt ne valent pas deux messages. Le plancher d'une seconde
// garantit malgré tout un signe de vie régulier, sur lequel l'appli s'appuie pour
// savoir si l'information est encore fraîche.
export function companionNav(state: CompanionNavState): void {
  const target = channel()
  if (!target) return

  const { at, ...stable } = state
  const json = JSON.stringify(stable)
  if (json === lastNavJson && at - lastNavAt < 1000) return

  lastNavJson = json
  lastNavAt = at
  target.postMessage(JSON.stringify(state))
}

// Publie le profil gradué d'un col, une fois à l'entrée (voir climbProfileFor
// dans RouteNavigation.vue). Volumineux et statique pour tout le col — c'est
// pourquoi il n'est PAS republié à chaque position comme companionNav, et
// pourquoi il porte son propre `id` (startIdx) : l'appli s'en sert pour ignorer
// un message qui répéterait le col déjà affiché.
export function companionClimbProfile(profile: CompanionClimbProfile): void {
  channel()?.postMessage(JSON.stringify(profile))
}

// Publie la liste ordonnée des cols du tracé, une fois par (re)chargement (voir
// buildCompanionRouteClimbs, appelé depuis RouteNavigation.vue). Vidée
// (climbs: []) quand le tracé est retiré, pour que l'appli n'affiche pas les
// cols d'un tracé qu'on a quitté.
export function companionRouteClimbs(climbs: CompanionRouteClimbs): void {
  channel()?.postMessage(JSON.stringify(climbs))
}

// Publie le profil d'altitude du tracé entier, une fois par (re)chargement —
// même cadence que companionRouteClimbs (voir buildCompanionRouteProfile,
// appelé depuis RouteNavigation.vue), jamais republié par position.
export function companionRouteProfile(profile: CompanionRouteProfile): void {
  channel()?.postMessage(JSON.stringify(profile))
}

// Dernier jeu de POI publié : le jeu est stable tant qu'on n'a ni re-cherché ni
// touché au filtre, inutile de le renvoyer à chaque tic.
let lastPoisJson = ''

// Publie les POI visibles autour du cycliste (voir buildCompanionPois). Émis à
// chaque changement du jeu affiché — nouvelle recherche « autour de moi »,
// bascule de filtre — et vidé (pois: []) au retrait du tracé, pour que l'appli
// n'affiche pas les POI d'un endroit qu'on a quitté. Silencieux hors appli,
// comme companionRouteClimbs.
export function companionPois(payload: CompanionPois): void {
  const target = channel()
  if (!target) return
  const json = JSON.stringify(payload)
  if (json === lastPoisJson) return
  lastPoisJson = json
  target.postMessage(json)
}

// Dernier jeu de ravitaillements publié — même dédoublonnage que
// `companionPois` : sur un tracé chargé, `buildCompanionResupply` ne change
// qu'à mesure qu'on avance (les `remainingM` diminuent) ou que le jeu de POI
// bouge, et on l'appelle au même rythme.
let lastResupplyJson = ''

// Publie les ravitaillements à venir SUR LE TRACÉ (voir `buildCompanionResupply`).
// Émis au même rythme que `companionPois` — jeu de POI qui change, position qui
// avance (débit réduit), retrait du tracé → liste vide. Silencieux hors appli.
export function companionResupply(payload: CompanionResupply): void {
  const target = channel()
  if (!target) return
  const json = JSON.stringify(payload)
  if (json === lastResupplyJson) return
  lastResupplyJson = json
  target.postMessage(json)
}

// Publie l'exposition au soleil des prochains kilomètres (voir
// `buildCompanionSunAhead`). Un message par calcul (toutes les ~10 min ou tous
// les ~8 km), **sans dédoublonnage** : l'appli date le message à sa réception
// et jette un calcul vieux de plus de 25 min, un recalcul identique doit donc
// quand même le rafraîchir. Silencieux hors appli.
export function companionSunAhead(payload: CompanionSunAhead): void {
  channel()?.postMessage(JSON.stringify(payload))
}

// ─── Partage de position en direct ───────────────────────────────────────────
//
// La page fait les appels à Rails (elle a la session et le GPS) ; l'appli commande et
// affiche. `setLiveShare(on)` démarre / arrête, et la page répond par un message
// `live_share` à chaque changement d'état (y compris l'état initial, au `ready`).
// Valable tant que la page est montée, comme registerPoiHandlers.
export interface LiveShareBridgeHandlers {
  set(on: boolean): void
  // L'appli demande l'état courant (rechargement de la page, bloc posé après coup).
  status(): void
}
let liveShareHandlers: LiveShareBridgeHandlers | null = null

export function registerLiveShareHandlers(handlers: LiveShareBridgeHandlers | null): void {
  liveShareHandlers = handlers
}

// `error` : `login` quand le compte n'est pas connecté dans le WebView (rien ne peut être
// partagé), sinon null. L'URL n'est donnée que partage actif.
export function companionLiveShare(state: { active: boolean; url: string | null; error: string | null }): void {
  channel()?.postMessage(JSON.stringify({ type: 'live_share', ...state }))
}

// Le calcul du soleil charge des tuiles de relief et de forêt : l'appli ne le
// demande que si son profil porte le bloc `sun_ahead` (`setSunAhead`, rejoué à
// chaque `ready`). Faux tant qu'elle n'a rien dit — hors appli, rien ne se calcule.
export const sunAheadEnabled = ref(false)

const skiLive = createSkiLive((day) => {
  channel()?.postMessage(JSON.stringify({ type: 'ski_day', ...day }))
})

// Pistes colorées sur la carte : demandées par l'appli selon le sport du profil de sortie
// (ski alpin et snowboard ne sont pas des sports d'itinéraire, la page ne peut pas le deviner).
// `null` = appli qui ne dit rien : la page suit alors le sport du tracé.
export const skiPisteMap = ref<boolean | null>(null)

// Pente, avalanche et piste en cours (`companionMountain.ts`) : la page de navigation lui
// donne chaque position, l'appli choisit ce qui est calculé.
export const companionMountain = createCompanionMountain((message) => {
  channel()?.postMessage(JSON.stringify(message))
})

// ─── POI : commandes venues de l'appli ───────────────────────────────────────
//
// Le panneau de séance qui pilote d'ordinaire les catégories de POI
// (NavControlsPanel) est masqué dans l'appli (`appOwnsChrome`). L'appli a sa
// propre feuille « POI à proximité » d'où elle : (1) pousse la liste des
// catégories à afficher, (2) demande de recadrer la carte sur un POI et d'ouvrir
// son popup. RouteNavigation.vue relaie l'une à useNavPois et l'autre à sa
// caméra. Même modèle que registerSleepHandlers : valable tant que la page de
// navigation est montée, `null` au démontage.
interface PoiBridgeHandlers {
  setFilter(visibleKeys: string[]): void
  focus(lat: number, lng: number): void
}
let poiHandlers: PoiBridgeHandlers | null = null

export function registerPoiHandlers(handlers: PoiBridgeHandlers | null): void {
  poiHandlers = handlers
}

// ─── Caméra : zoom, déplacement, recentrage commandés depuis l'appli ─────────
//
// Touches de télécommande, boutons du D-Fly (Di2) et cases des bandes : tout ce
// qui ne passe pas par le doigt sur la carte. Chaque appel est un pas, transitoire
// (jamais rejoué après un rechargement). `pan` prend des fractions de la taille
// visible de la carte (-1..1) et non des pixels : l'appli ne connaît pas la taille
// du WebView.
interface MapCameraBridgeHandlers {
  zoom(delta: number): void
  pan(fx: number, fy: number): void
  recenter(): void
}
let mapCameraHandlers: MapCameraBridgeHandlers | null = null

export function registerMapCameraHandlers(handlers: MapCameraBridgeHandlers | null): void {
  mapCameraHandlers = handlers
}

// ─── Destination dictée : « itinéraire vers X » ──────────────────────────────
//
// L'appli transcrit la phrase, en extrait le lieu et le confie à la page en deux
// temps, pour pouvoir faire confirmer à voix haute avant de partir :
//   1. `voiceFindPlace(query)` : la page cherche (même recherche que la barre de
//      lieu : pays du profil, repli mondial) et répond par un message
//      `voice_place` (`found: false` si rien, ou si la recherche est coupée).
//   2. `voiceNavigateTo(name, lat, lng)` : l'appli a eu son « oui », la page calcule
//      le trajet depuis la position GPS et le suit (même chemin que « Naviguer ici »).
// Même modèle que registerPoiHandlers : valable tant que la page est montée.
interface VoiceDestinationBridgeHandlers {
  // `spoken` : la phrase que l'appli lit pour confirmer (« Boulangerie X, à 850 mètres ») ;
  // absente, elle lit `name`.
  find(query: string): Promise<{ name: string; label: string; lat: number; lng: number; spoken?: string } | null>
  navigate(name: string, lat: number, lng: number): void
  // « Recalcule l'itinéraire » dit : le détour hors-trace du bouton « Recalculer ».
  // Rend l'issue, que l'appli lit à voix haute (cf. VoiceRerouteResult).
  reroute(): Promise<VoiceRerouteResult>
}
// `on_route` : rien à recalculer, on est sur le tracé — l'appli le dit plutôt que de
// prétendre avoir recalculé. Chaînes et non booléen : en roulant, savoir *pourquoi*
// rien ne s'est passé (pas de GPS, pas de réseau) évite de redemander pour rien.
export type VoiceRerouteResult = 'done' | 'on_route' | 'no_route' | 'no_fix' | 'busy' | 'offline' | 'failed'
let voiceDestinationHandlers: VoiceDestinationBridgeHandlers | null = null

export function registerVoiceDestinationHandlers(handlers: VoiceDestinationBridgeHandlers | null): void {
  voiceDestinationHandlers = handlers
}

// ─── Économie de données : commande venue de l'appli ─────────────────────────
//
// Interrupteur posé par l'appli (feuille « Économie de données », en dehors de la
// page, ou sur une bascule à venir dans le menu ⋮) : le cycliste a téléchargé sa
// carte hors-ligne et ne veut plus consommer son forfait pour des tuiles hors
// couverture, des POI ou une recherche de lieu. Réactif plutôt qu'un simple
// booléen : lu à chaque requête (transformRequest de la carte, fetchPlaces) sans
// avoir à réinstaller quoi que ce soit au changement.
//
// Volontairement grossier — un seul interrupteur pour toute la navigation plutôt
// qu'un réglage par type de requête : c'est exactement ce que demande le cas
// d'usage (itinérance, forfait limité), et un réglage plus fin n'aurait personne
// pour le régler correctement depuis un guidon.
export const dataSaverActive = ref(false)

// ─── Profil du col en navigation libre : réglage venu du profil de sortie ────
//
// `climb.free_profile` (CompanionSettings). L'appli le rejoue à chaque `ready`,
// la page repartant de zéro à chaque chargement ; vrai tant qu'elle n'a rien dit
// (hors appli, ou appli plus ancienne que le réglage) : c'est le comportement
// d'avant. Lu par useFreeClimbProfile à chaque fix.
export const freeClimbProfileEnabled = ref(true)

// `climb.free_detect` : la détection du col en navigation libre elle-même. Même
// règle que ci-dessus (vrai tant que l'appli n'a rien dit).
export const freeClimbDetectEnabled = ref(true)

// ─── Gestes de la carte : réglage venu du profil de sortie ──────────────────
//
// `map_controls` (CompanionSettings, `sanitize_map_controls`). Rejoué par l'appli
// à chaque `ready`. Les défauts sont le comportement d'avant ce réglage (deux
// doigts, appui long, pas de recentrage) : hors appli, rien ne change.
export type MapPanMode = 'two_fingers' | 'one_finger'
export type MapSleepGesture = 'hold' | 'double_tap' | 'both'
export interface MapControlsState { pan: MapPanMode; sleep: MapSleepGesture; autoRecenterS: number }
export const mapControls = ref<MapControlsState>({ pan: 'two_fingers', sleep: 'hold', autoRecenterS: 0 })

function parseMapControls(raw: unknown): MapControlsState {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const delay = Number(r.auto_recenter_s)
  return {
    pan: r.pan === 'one_finger' ? 'one_finger' : 'two_fingers',
    sleep: r.sleep === 'double_tap' || r.sleep === 'both' ? r.sleep : 'hold',
    // Borné : une valeur absurde ne doit pas recentrer en boucle sous le doigt.
    autoRecenterS: Number.isFinite(delay) && delay >= 5 ? Math.min(delay, 600) : 0,
  }
}

// ─── Profil de routage imposé par le profil de sortie ────────────────────────
//
// `navigation.routing_sport` / `routing_profile` (CompanionSettings). Rejoué par
// l'appli à chaque `ready`. `null` tant qu'elle n'a rien dit : on garde alors le
// profil des préférences du compte. RouteNavigation l'applique hors tracé chargé.
export const navigationRouting = ref<{ sport: string; profile: string } | null>(null)

// ─── Fond de carte : commande venue de l'appli ───────────────────────────────
//
// Choisi hors sortie via `PATCH /api/companion_settings/map_style`
// (`ProfilesController#update_navigation_style`) quand `NavControlsPanel` est
// hors d'atteinte (masqué dans l'appli). Cette commande-ci couvre l'autre cas,
// une fois en route : le même geste que le panneau web (`setMapStyle`, plus
// haut dans ce fichier) — bascule en direct la carte déjà ouverte, *et*
// persiste le choix comme préférence de compte (`persistNavigationStyle`,
// appelée par `setMapStyle` lui-même), donc `CompanionSettingsStore` reste
// cohérent avec ce que l'appli a demandé sans repasser par une écriture réseau
// depuis Dart.
interface MapStyleBridgeHandlers {
  set(id: string): void
}
let mapStyleHandlers: MapStyleBridgeHandlers | null = null

export function registerMapStyleHandlers(handlers: MapStyleBridgeHandlers | null): void {
  mapStyleHandlers = handlers
}

// Une page web ne peut pas savoir si l'appli est installée : au mieux on sait
// qu'elle *pourrait* l'être. On se limite donc à Android, et on ne propose rien
// quand on tourne déjà dans l'appli, où le lien n'aurait aucun sens.
export function shouldOfferCompanionApp(): boolean {
  if (inCompanionApp()) return false
  return /Android/i.test(navigator.userAgent)
}

// Affiche les liens « ouvrir dans l'application » (`sportsscope://`), masqués par
// défaut dans le HTML.
export function revealCompanionLinks(): void {
  if (!shouldOfferCompanionApp()) return

  document.querySelectorAll('[data-companion-link]').forEach((el) => {
    el.classList.remove('d-none')
    el.addEventListener('click', onCompanionLinkClick as EventListener)
  })
}

// Passe la session du navigateur à l'appli au moment du tap.
//
// Le WebView de l'appli a son propre pot de cookies : sans ça, un utilisateur connecté
// ici rouvrirait la navigation en anonyme dans l'appli — sans ses itinéraires, sans son
// fond de carte, sans ses POI — et devrait se connecter une deuxième fois. On demande
// donc un jeton à usage unique (cf. SessionHandoff côté Rails) et on le joint au lien ;
// l'appli l'échange contre une vraie session avant d'ouvrir la page.
//
// Le jeton est demandé ici, et pas au rendu de la page : il ne vaut que quelques
// minutes, alors qu'une page de partage peut rester ouverte bien plus longtemps.
//
// Tout échec (hors ligne, session expirée entre-temps) laisse simplement le lien
// d'origine s'ouvrir : la navigation partagée est publique, elle marchera en anonyme.
// Le transfert de session est un confort, jamais une condition.
async function onCompanionLinkClick(event: MouseEvent): Promise<void> {
  const link = (event.currentTarget as HTMLAnchorElement | null)
  // L'attribut n'est posé que pour un utilisateur connecté : sans session à passer,
  // le lien s'ouvre tel quel.
  if (!link || link.dataset.companionHandoff === undefined) return

  event.preventDefault()
  window.location.href = await companionLinkTarget(link.href)
}

// Le lien à ouvrir réellement : celui de la page, plus le jeton de passage si le
// serveur veut bien en émettre un. Séparé du gestionnaire de clic pour être
// testable sans provoquer de navigation.
export async function companionLinkTarget(href: string): Promise<string> {
  let token = ''
  try {
    const res = await fetch('/api/session_handoff', {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
    })
    if (res.ok) token = (await res.json()).token ?? ''
  } catch {
    // Réseau absent : on ouvre l'appli sans passer la session.
  }

  if (!token) return href

  const url = new URL(href)
  url.searchParams.set('handoff', token)
  return url.toString()
}

// ─── Cartes hors-ligne : commandes venues de l'appli ──────────────────────────
//
// Le panneau qui pilote normalement le téléchargement (NavControlsPanel, dans
// RouteNavigation.vue) est masqué dans l'appli mobile (`appOwnsChrome` :
// useControlsHide y est `enabled: false`) — elle a son propre tiroir de commandes
// natif, sous le WebView. On ne réécrit pas le téléchargement côté Dart pour
// autant : RouteNavigation.vue s'enregistre ici tant qu'un trajet est affiché, et
// l'appli se contente d'appeler les quatre gestes que son propre menu propose déjà
// (démarrer, annuler, supprimer, cocher/décocher une couche) et d'écouter l'état
// pour afficher une entrée de menu à jour et la liste des couches disponibles.
//
// Une couche archivable (cf. `OFFLINE_LAYERS`, `offlineMaps.ts`), telle qu'affichée par le
// panneau web : `label` est déjà traduite (t('strava.map_style_<id>')) pour que l'appli n'ait
// pas à tenir sa propre table de libellés — un fond de plus côté site n'exige alors aucune
// mise à jour de l'appli pour s'afficher correctement, seulement pour devenir sélectionnable
// (cf. `toggleLayer` ci-dessous).
export interface OfflineMapsBridgeLayer {
  id: string
  label: string
  ready: boolean
  stale: boolean
  selected: boolean
}

export interface OfflineMapsBridgeState {
  supported: boolean
  ready: boolean
  stale: boolean
  // Une couche cochée reste à télécharger (même si une autre archive est déjà prête) — absent
  // d'un site plus ancien, l'appli retombe alors sur `ready`/`stale` seuls.
  missing: boolean
  // Marge de chaque côté du tracé (m) et celles proposées ; absentes d'un site plus ancien.
  bufferM: number
  bufferChoices: number[]
  downloading: boolean
  pct: number
  mb: number
  tiles: number
  errored: boolean
  // Étape du téléchargement en cours, déjà traduite (avec le fond et l'avancement s'il y en a) ;
  // vide hors téléchargement. Absente d'un site plus ancien : l'appli n'affiche alors que le %.
  phase: string
  layers: OfflineMapsBridgeLayer[]
}

interface OfflineMapsBridgeHandlers {
  start(): void
  cancel(): void
  remove(): void
  toggleLayer(id: string): void
  setBuffer(m: number): void
}

let offlineHandlers: OfflineMapsBridgeHandlers | null = null

// Appelé par RouteNavigation.vue au montage et au démontage (`null` alors) : un
// geste de l'appli qui arriverait après que la page de navigation a disparu (choix
// d'un itinéraire, autre page) ne doit rien faire, plutôt qu'agir sur un trajet
// qu'on ne regarde plus.
export function registerOfflineMapsHandlers(handlers: OfflineMapsBridgeHandlers | null): void {
  offlineHandlers = handlers
}

// Publie l'état des cartes hors-ligne du trajet affiché. Silencieux hors appli,
// comme companionNav.
export function pushOfflineMapsState(state: OfflineMapsBridgeState): void {
  channel()?.postMessage(JSON.stringify({ type: 'offline', ...state }))
}

export function installCompanionBridge(): void {
  // Pont (ré)installé = page (re)chargée : le prochain état de navigation doit
  // partir, même s'il est identique à celui d'avant le rechargement. L'appli n'a
  // gardé aucun contexte, elle attend un état complet.
  lastNavJson = ''
  lastNavAt = 0
  // Idem pour les POI : après un rechargement, le prochain jeu doit repartir même
  // s'il est identique à celui d'avant (l'appli n'a rien gardé).
  lastPoisJson = ''

  const target = window as unknown as {
    sportsScopeCompanion?: {
      push(payload: CompanionPayload): void
      configureTraveledPath(style: CompanionTraveledPathStyle): void
      offlineStart(): void
      offlineCancel(): void
      offlineRemove(): void
      offlineToggleLayer(id: string): void
      offlineSetBuffer(m: number): void
      sleepEnter(): void
      sleepExit(): void
      sleepWake(): void
      setPoiFilter(visibleKeys: string[]): void
      focusPoi(lat: number, lng: number): void
      setMapStyle(id: string): void
      setDataSaver(active: boolean): void
      setFreeClimbProfile(enabled: boolean): void
      setFreeClimbDetect(enabled: boolean): void
      setSunAhead(enabled: boolean): void
      setTerrainSlope(enabled: boolean): void
      setAvalanche(enabled: boolean): void
      setSkiPiste(enabled: boolean): void
      setSkiPisteMap(enabled: boolean): void
      pushSkiSamples(rows: unknown, reset: boolean): void
      setLiveShare(on: boolean): void
      liveShareStatus(): void
      setMapControls(raw: unknown): void
      setNavigationRouting(sport: string, profile: string): void
      zoomMap(delta: number): void
      panMap(fx: number, fy: number): void
      recenterMap(): void
      voiceFindPlace(query: string): void
      voiceNavigateTo(name: string, lat: number, lng: number): void
      voiceReroute(): void
    }
  }

  target.sportsScopeCompanion = {
    push(payload: CompanionPayload) {
      try {
        companionStore.update({
          heartRate: payload.heartRate,
          power: payload.power,
          cadence: payload.cadence,
          gears: payload.gears,
          headingDeg: payload.headingDeg,
          headingForced: payload.headingForced,
        })
        if (payload.traveledPath) companionStore.applyTraveledPath(payload.traveledPath)
      } catch {
        // Une charge utile inattendue ne doit jamais casser la navigation :
        // mieux vaut des valeurs figées qu'une carte morte.
      }
    },
    // Appel one-off, pas un champ de `push` : la couleur/largeur/opacité de la
    // ligne ne change pas d'un tic à l'autre — voir `SensorBridge._sendTraveledPathConfig`
    // côté sports-scope-companion.
    configureTraveledPath(style: CompanionTraveledPathStyle) {
      try {
        companionStore.configureTraveledPath(style)
      } catch {
        // Même garde que `push` : un style malformé ne doit pas casser la navigation.
      }
    },
    // `?.` : aucun trajet affiché (page de navigation démontée, ou pas encore
    // montée) veut dire aucun geste possible — pas une erreur.
    offlineStart() { offlineHandlers?.start() },
    offlineCancel() { offlineHandlers?.cancel() },
    offlineRemove() { offlineHandlers?.remove() },
    offlineToggleLayer(id: string) { offlineHandlers?.toggleLayer(id) },
    offlineSetBuffer(m: number) { offlineHandlers?.setBuffer(Number(m)) },
    sleepEnter() { sleepHandlers?.enter() },
    sleepExit() { sleepHandlers?.exit() },
    sleepWake() { sleepHandlers?.wake() },
    // Liste des clés de catégorie à afficher (poiCategories.ts). Une valeur
    // malformée ne doit jamais casser la navigation : on filtre et on ignore.
    setPoiFilter(visibleKeys: string[]) {
      try {
        if (Array.isArray(visibleKeys)) {
          poiHandlers?.setFilter(visibleKeys.filter((k) => typeof k === 'string'))
        }
      } catch {
        // Filtre inexploitable : la page garde ses catégories courantes.
      }
    },
    // Recadre la carte sur un POI et rouvre son popup (tap dans la feuille).
    focusPoi(lat: number, lng: number) {
      try {
        if (typeof lat === 'number' && typeof lng === 'number') {
          poiHandlers?.focus(lat, lng)
        }
      } catch {
        // Coordonnées inexploitables : rien à recadrer.
      }
    },
    setMapStyle(id: string) {
      try {
        if (typeof id === 'string') mapStyleHandlers?.set(id)
      } catch {
        // Id inexploitable : le fond courant reste inchangé.
      }
    },
    setDataSaver(active: boolean) {
      dataSaverActive.value = active === true
    },
    // Seul `false` coupe : toute autre valeur garde le comportement par défaut.
    setFreeClimbProfile(enabled: boolean) {
      freeClimbProfileEnabled.value = enabled !== false
    },
    setFreeClimbDetect(enabled: boolean) {
      freeClimbDetectEnabled.value = enabled !== false
    },
    // Seul `true` démarre ; tout autre argument arrête (jamais un partage ouvert par erreur).
    setLiveShare(on: boolean) {
      try {
        liveShareHandlers?.set(on === true)
      } catch {
        // Un ordre perdu vaut mieux qu'une exception dans la navigation.
      }
    },
    liveShareStatus() {
      try {
        liveShareHandlers?.status()
      } catch {
        // Idem.
      }
    },
    // Trace de la journée de ski, cumulée et analysée par le serveur (`skiLive.ts`).
    pushSkiSamples(rows: unknown, reset: boolean) {
      void skiLive.push(rows, reset === true)
    },
    // Seul `true` allume : le calcul est coûteux, éteint par défaut.
    setSunAhead(enabled: boolean) {
      sunAheadEnabled.value = enabled === true
    },
    setTerrainSlope(enabled: boolean) {
      companionMountain.want('slope', enabled === true)
    },
    setAvalanche(enabled: boolean) {
      companionMountain.want('avalanche', enabled === true)
    },
    setSkiPiste(enabled: boolean) {
      companionMountain.want('piste', enabled === true)
    },
    setSkiPisteMap(enabled: boolean) {
      skiPisteMap.value = enabled === true
    },
    // Objet `map_controls` du profil tel quel : chaque champ inexploitable retombe
    // sur son défaut, jamais d'exception vers l'appli.
    setMapControls(raw: unknown) {
      mapControls.value = parseMapControls(raw)
    },
    setNavigationRouting(sport: string, profile: string) {
      navigationRouting.value = sport && profile ? { sport, profile } : null
    },
    zoomMap(delta: number) {
      try {
        if (typeof delta === 'number' && Number.isFinite(delta)) mapCameraHandlers?.zoom(delta)
      } catch {
        // Pas de carte prête : rien à zoomer.
      }
    },
    panMap(fx: number, fy: number) {
      try {
        if (Number.isFinite(fx) && Number.isFinite(fy)) mapCameraHandlers?.pan(fx, fy)
      } catch {
        // Idem : un pas perdu vaut mieux qu'une exception dans la navigation.
      }
    },
    recenterMap() {
      try {
        mapCameraHandlers?.recenter()
      } catch {
        // Idem.
      }
    },
    voiceFindPlace(query: string) {
      const reply = (place: { name: string; label: string; lat: number; lng: number; spoken?: string } | null) =>
        channel()?.postMessage(JSON.stringify({ type: 'voice_place', query, found: place !== null, ...place }))
      if (typeof query !== 'string' || !query.trim() || !voiceDestinationHandlers) { reply(null); return }
      // Réponse toujours envoyée, même sur erreur : l'appli attend un verdict pour
      // annoncer « je n'ai pas trouvé » au lieu de rester muette.
      voiceDestinationHandlers.find(query.trim()).then(reply, () => reply(null))
    },
    voiceNavigateTo(name: string, lat: number, lng: number) {
      try {
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          voiceDestinationHandlers?.navigate(String(name ?? ''), lat, lng)
        }
      } catch {
        // Pas de page prête : rien à lancer.
      }
    },
    voiceReroute() {
      // Réponse toujours envoyée, même sans page prête ou sur erreur : l'appli attend
      // un verdict pour le dire (même contrat que voiceFindPlace).
      const reply = (result: VoiceRerouteResult) =>
        channel()?.postMessage(JSON.stringify({ type: 'voice_reroute', result }))
      if (!voiceDestinationHandlers) { reply('no_route'); return }
      voiceDestinationHandlers.reroute().then(reply, () => reply('failed'))
    },
  }

  // On annonce que le pont est prêt : l'appli répond par un état complet, sans
  // attendre la prochaine trame d'un capteur. Indispensable après un
  // rechargement de la page en pleine sortie.
  channel()?.postMessage(JSON.stringify({ type: 'ready' }))

  void pushRiderProfile()
  void pushTrainingBudget()
}

// Envoie à l'appli les seuils et zones du cycliste (FTP, LTHR, bornes en watts et
// en bpm).
//
// C'est la page qui va les chercher, et pas l'appli : la session vit dans le pot de
// cookies du WebView, donc l'appli n'a aucun identifiant à présenter. Elle recevrait
// une réponse anonyme là où la page est déjà connectée.
//
// Tout échec est silencieux, et volontairement : sans profil, l'appli affiche
// « FTP inconnue » plutôt que des zones inventées. Une sortie sans réseau ne doit
// pas rater à cause d'un chiffre de confort.
export async function pushRiderProfile(): Promise<void> {
  const target = channel()
  if (!target) return

  try {
    const res = await fetch('/api/rider_profile', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    // 401 sur une navigation partagée ouverte en anonyme : cas normal, pas une panne.
    if (!res.ok) return
    target.postMessage(JSON.stringify({ type: 'rider_profile', profile: await res.json() }))
  } catch {
    // Hors ligne, ou service worker sans copie en cache : on s'en passe.
  }
}

// Envoie à l'appli le budget de charge du jour : ce qu'il reste à faire, le plafond
// que la fatigue autorise, l'état de la semaine et le risque (ACWR).
//
// Même raison que `pushRiderProfile` de le faire ici : la session vit dans le pot de
// cookies du WebView, l'appli n'a aucun identifiant à présenter. Mais aussi une raison
// qui lui est propre — **le calcul reste du côté qui le fait déjà**. La cible hebdo,
// l'affûtage et le plancher de fatigue sont un morceau de logique qu'on ne veut pas
// voir vivre en deux exemplaires (ici et en Ruby, puis en Dart) : le premier réglage
// qui bouge d'un côté ferait diverger le chiffre du guidon de celui de la page
// Performances, et c'est précisément le chiffre sur lequel on décide de rentrer.
//
// Le coût est une requête sur une analyse déjà en cache côté serveur, une fois par
// chargement de page dans l'appli. Silencieux comme le profil : sans budget, le
// composant affiche son état vide, la sortie n'en dépend pas.
export async function pushTrainingBudget(): Promise<void> {
  const target = channel()
  if (!target) return

  try {
    const res = await fetch('/api/performance/training_load', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    // 401 sur une navigation partagée ouverte en anonyme : cas normal, pas une panne.
    if (!res.ok) return

    const budget = await computeTrainingBudget(await res.json())
    // Un compte sans une seule sortie n'a ni forme ni cible : il n'y a rien à dire, et
    // un budget à zéro se lirait comme « repos complet », ce qui est un conseil.
    if (!budget) return

    target.postMessage(JSON.stringify({ type: 'training_budget', budget }))
  } catch {
    // Hors ligne : l'appli garde le dernier budget reçu, daté, et sait le dire.
  }
}

// Le budget, dérivé de la charge par le composable de la page Performances.
//
// Instancié hors composant, ce qui est permis : `useTrainingPlan` ne fait aucun fetch
// et n'a pas de cycle de vie. On attend en revanche les itinéraires prévus — sans eux,
// une sortie déjà planifiée aujourd'hui ne compterait pas dans la cible du jour, et le
// guidon annoncerait un objectif que le site n'affiche pas.
async function computeTrainingBudget(payload: LoadSummary): Promise<TrainingBudget | null> {
  const data = ref<LoadSummary | null>(payload)
  const athlete = computed(() => athleteFromSummary(data.value))
  const { loaded } = usePlannedRides()
  const { plannedLoads, plannedDistances } = usePlannedLoads(athlete)

  await whenTrue(loaded)

  return useTrainingPlan(data, plannedLoads, plannedDistances).budget.value
}

// Attend qu'un drapeau passe à vrai. `usePlannedRides` lance sa requête au premier
// appel et n'en expose que l'aboutissement.
function whenTrue(flag: Ref<boolean>): Promise<void> {
  if (flag.value) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = watch(flag, (value) => {
      if (!value) return
      stop()
      resolve()
    })
  })
}
