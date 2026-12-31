<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, useTemplateRef, nextTick, toRaw } from 'vue'
import { Dropdown } from 'bootstrap'
import { t } from '../i18n'
import { groupForStyle, styleCoversPoint, suggestedStyleForView, coverageWarnMinZoom, hasCoverageTable, styleUsableForView } from '../mapStyles'
import { RouteBuilderState } from '../pageState'
import { routeStore } from '../stores/routeStore'
import { routeHistory } from '../stores/routeHistory'
import { useRouteDraft } from '../composables/useRouteDraft'
import { pinSpeedModel } from '../stores/speedModelStore'
import type { RouteSnapshot } from '../stores/routeHistory'
import { selectionStore } from '../stores/selectionStore'
import { placesStore } from '../stores/placesStore'
import { surfaceStore } from '../stores/surfaceStore'
import { sunStore } from '../stores/sunStore'
import { windStore } from '../stores/windStore'
import { weatherStore } from '../stores/weatherStore'
import DepartureField from './DepartureField.vue'
import DepartureWeather from './DepartureWeather.vue'
import { POI_CATEGORIES, categoryForType } from '../poiCategories'
import { geometrySignature, displayClimbName } from '../routeHelpers'
import { buildFitCourse, COURSE_POINT } from '../fitCourse'
import type { CoursePointInput } from '../fitCourse'
import { haversine, buildDistancesM, densifyGeometry, formatDistancePrecise, turnsFromVoiceHints, detectTurnAnomalies, detectUturnAnomalies, UTURN_ACCEPT_RADIUS_M, nearestGeomIndex, projectOnRoute, fillDefaultClimbNames } from '../routeHelpers'
import { routeElevations } from '../terrainTiles'
import type { Coord, LngLat, TurnAnomaly } from '../routeHelpers'
import type { Sport } from '../userPreferences'
import { SPORT_SEASONS, turnAnomalyDiameterForSport, snapWarnDistanceForSport, mapStyleChain } from '../userPreferences'
import RoutingProfileSelect from './RoutingProfileSelect.vue'
import { profileDescription } from '../routingProfiles'
import { routeLegs, LegRoutingError } from '../brouterLegs'
import { parseGpxWaypoints } from '../gpxImport'
import { useAthleteState, speedSuggestionFor } from '../composables/useAthleteState'
import RouteBuilderStats from './RouteBuilderStats.vue'
import RouteBuilderChart from './RouteBuilderChart.vue'
import RouteBuilderMap from './RouteBuilderMap.vue'
import MapStyleDropdown from './MapStyleDropdown.vue'
import RouteAlternativesDialog from './RouteAlternativesDialog.vue'
import RouteLoopPanel from './RouteLoopPanel.vue'
import RouteRoadbookDialog from './RouteRoadbookDialog.vue'
import RouteDepartureDialog from './RouteDepartureDialog.vue'
import RouteTransitDialog from './RouteTransitDialog.vue'
import TripDialog from './TripDialog.vue'
import { dayStartsIdx, parseDay, stageCuts, DEFAULT_START } from '../trip'
import { applyViewPreset } from '../viewPresets'
import AvoidZonesDialog from './AvoidZonesDialog.vue'
import { avoidAvailable } from '../avoidZones'
import type { AvoidZone } from '../avoidZones'
import { climbPlanStore } from '../stores/climbPlanStore'
import RoutingDebugDialog from './RoutingDebugDialog.vue'
import ShareMapStyleDialog from './ShareMapStyleDialog.vue'
import { csrfToken } from '../csrf'
import { useBuilderPanels } from '../composables/useBuilderPanels'
import { useRouteImageExport } from '../composables/useRouteImageExport'
import { useRouteAlternatives } from '../composables/useRouteAlternatives'
import { useRouteShare } from '../composables/useRouteShare'
import { fetchImportantPlaces } from '../builderPlaces'

// Sports qui suivent un réseau de pistes : ni boucles ni profil personnalisé.
const NETWORK_SPORTS: string[] = ['skitour', 'snowshoe', 'nordic']

const props = defineProps({
  routeId: { type: [String, Number], default: null },
  // Jeton de partage : présent => itinéraire ouvert en lecture seule via un lien
  // public (fonctionne sans être connecté).
  shareToken: { type: String, default: null },
  // GPX partagé via le Web Share Target, transmis en base64 par le filet de sécurité
  // serveur (cf. PagesController#share_target) quand le service worker n'a pas
  // intercepté le POST. Voie alternative à applySharedGpx() (cache du SW).
  sharedGpx: { type: String, default: null },
  sharedGpxName: { type: String, default: null },
})

// Lecture seule effective : pilotée par le store. Activée d'office par un lien de
// partage (verrou permanent), ou basculée manuellement via le toggle de la carte.
const readOnly = computed(() => routeStore.readOnly.value)

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

// La vue partagée persiste ses calques sous une clé à part (cf. RouteBuilderState) :
// le rendu « invité » qu'on lui impose ne doit pas écraser la configuration d'édition.
const state = reactive(new RouteBuilderState(!!props.shareToken))
const saving = ref(false)
// Indicateur transitoire affiché brièvement après un enregistrement réussi.
const saved = ref(false)
let savedTimer: ReturnType<typeof setTimeout> | null = null
// Modifications non enregistrées : passe à true dès qu'on édite les données
// persistées (points, nom, activité), repasse à false après un enregistrement.
// Sert à avertir l'utilisateur avant de quitter la page (voir onBeforeUnload).
const dirty = ref(false)
// Activé seulement une fois le chargement initial terminé, pour ne pas marquer
// « sale » les mutations programmatiques de reset/fetchRoute.
let trackDirty = false
const draft = useRouteDraft(dirty, (data) => {
  routeStore.name.value = data.name
  applySnapshot(data)
  if (data.avgSpeed != null) routeStore.setAvgSpeedKmh(data.avgSpeed)
  const points = data.waypoints
  if (points.length >= 2) {
    const lngs = points.map((w) => w.lng), lats = points.map((w) => w.lat)
    mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 60, duration: 600, maxZoom: 14 })
  }
})
const exporting = ref(false)
// Jeton de partage de l'itinéraire courant : sert à construire le lien de
// navigation (/routes/:token/navigate). En lecture seule on le tient du prop ;
// en édition il vient de l'itinéraire chargé/enregistré (null tant qu'il n'est
// pas sauvegardé, donc pas de navigation possible avant l'enregistrement).
const routeShareToken = ref<string | null>(null)
// Horodatage de dernière modification, tenu à jour au chargement et à chaque
// enregistrement : il version le lien de partage (cf. shareVersionParam).
const routeUpdatedAt = ref<string | null>(null)
const showExportDialog = ref(false)

// Première bande soleil / vent / météo du profil sans heure choisie : on la demande.
const showDepartureDialog = ref(false)
watch([sunStore.chartBand, windStore.chartBand, weatherStore.chartBand], (bands, previous) => {
  if (sunStore.departureChosen.value || !bands.some((on, i) => on && !previous[i])) return
  closeActionsMenu()
  showDepartureDialog.value = true
})
// Fermer la dialogue vaut confirmation : elle ne revient pas à la bande suivante.
function closeDepartureDialog() {
  sunStore.departureChosen.value = true
  showDepartureDialog.value = false
}
// Fond de carte imposé aux destinataires du lien de partage (null = pas de consigne,
// chaque visiteur garde le sien). Chargé avec l'itinéraire, réglé depuis la modale
// « Carte du lien partagé » — cf. saveShareMapStyle.
const shareMapStyle = ref<string | null>(null)
// ─── Avertissements sur le tracé ───────────────────────────────────────────────
// Les deux ne sont calculés qu'à la tentative de sauvegarde (cf. save), et non au fil de
// l'édition : un tracé en cours de construction passe par des états intermédiaires bancals
// dont il n'y a rien à dire tant qu'on n'a pas fini. Toute modification du tracé les périme
// donc (cf. clearRouteWarnings). L'erreur de routage, elle, reste immédiate : elle décrit
// l'échec du calcul qu'on vient de lancer, pas la qualité du tracé.
//
// « Amas de virages » / « demi-tour » : un point d'étape mal posé (à côté de la route, ou
// sur une impasse) fait crocheter BRouter, ce qui fausse la navigation.
const turnWarnings = ref<TurnAnomaly[]>([])
// Demi-tours du tracé que l'utilisateur a assumés (flag `uturn_ok` d'un point, ou
// coordonnée dans routeStore.acceptedUturns), listés en direct pour pouvoir les
// re-signaler. Dérivé de l'état, toujours à jour — cf. le panneau « demi-tours assumés ».
const acceptedTurnItems = computed<TurnAnomaly[]>(() => {
  const geom = routeStore.geometry.value
  if (geom.length < 3) return []
  const cumDistM = buildDistancesM(geom)
  const turns = turnsFromVoiceHints(routeStore.voiceHints.value, geom, cumDistM)
  const wps = routeStore.waypoints.value
  const waypoints = wps.map((w) => [w.lng, w.lat] as LngLat)
  const uturnOk = wps.map((w) => w.uturn_ok === true)
  const accepted = routeStore.acceptedUturns.value.map((u) => [u.lng, u.lat] as LngLat)
  const diameterM = turnAnomalyDiameterForSport(routeStore.sport.value)
  const clusters = detectTurnAnomalies(turns, geom, { diameterM, waypoints, accepted, includeAccepted: true })
  return [...clusters, ...detectUturnAnomalies(turns, geom, { waypoints, uturnOk, accepted, includeAccepted: true })]
    .filter((a) => a.accepted)
    .sort((a, b) => a.distM - b.distM)
})
// Repli du panneau des crochets. Replié par défaut : à l'ouverture d'un itinéraire, le
// rappel des demi-tours assumés ne doit pas s'afficher en grand — juste une pastille grise.
// Une sauvegarde qui trouve des crochets ACTIFS le rouvre (applyTurnAnomalies), la croix
// le replie, la pastille le rouvre.
const turnNoticeCollapsed = ref(true)
// « Point accroché au loin » : BRouter projette chaque waypoint sur la voie routable la plus
// proche. Quand aucun chemin n'existe à l'endroit cliqué (trou de données OSM, plein champ…),
// il l'accroche silencieusement des dizaines de mètres plus loin — au pire, plusieurs points
// atterrissent sur la même voie et le tracé s'écrase en ligne droite. Seuil réglable par
// sport (cf. snapWarnDistanceForSport), comme le diamètre de détection des amas.
const snapWarnings = ref<Array<{ idx: number; distM: number }>>([])
// Vrai une fois la sauvegarde tentée malgré des avertissements : fait apparaître
// « enregistrer quand même ». Retombe à faux dès que le tracé change.
const saveBlocked = ref(false)
// « Aucun repère » : à l'enregistrement, si l'itinéraire n'a aucun repère posé, on
// prévient qu'un lien partagé n'affiche par défaut que le parcours et les repères.
// Purement informatif — la sauvegarde reste possible via « enregistrer quand même ».
const noMarkersWarn = ref(false)

// Fermer une alerte ne fait que la replier : la cause (erreur, points accrochés, amas de
// virages) est toujours là et l'utilisateur doit pouvoir la relire. On masque donc
// l'affichage sans jeter les données, et une pastille propose de tout rouvrir. Chaque
// drapeau se relève de lui-même dès que l'alerte a un nouveau contenu à montrer.
const errorDismissed = ref(false)
const snapDismissed = ref(false)
const snapHelpOpen = ref(false)
const turnHelpOpen = ref(false)
const noMarkersDismissed = ref(false)
const noMarkersHelpOpen = ref(false)
const styleCoverageDismissed = ref(false)
// Dernière puce cadrée, toutes alertes confondues : cliquer une puce replie la pile, on
// retient donc le point pour le signaler quand l'utilisateur rouvre l'alerte. Une seule
// puce à la fois — un clic dans une alerte efface la marque de l'autre. Clé préfixée
// ("snap-" / "turn-") car les deux indexent des choses différentes (waypoint vs sommet
// géométrique). Remise à null quand une liste est recalculée.
const lastFocusedChip = ref<string | null>(null)
// Demi-tour qu'on vient d'aller voir depuis sa puce : une pastille « demi-tour ok ici »
// reste en tête de carte le temps de juger sur place, sans rouvrir l'alerte repliée par le
// cadrage. Effacée dès que la liste des crochets change (setTurnWarnings) ou que l'alerte
// est rouverte (reopenNotices).
const pendingUturnAnomaly = ref<TurnAnomaly | null>(null)
watch(() => routeStore.error.value, (v) => { if (v) errorDismissed.value = false })
watch(snapWarnings, () => { snapDismissed.value = false; lastFocusedChip.value = null })
// Fond de carte hors zone : recalculé en direct (pas de "warn" imperatif à rafraîchir
// comme noMarkersWarn) — replier ne vaut que pour le fond actuel, un nouveau choix
// mérite un avertissement frais même si l'ancien avait été fermé.
watch(() => state.mapStyleId, () => { styleCoverageDismissed.value = false })

// Vitesse par défaut du créateur : pour un NOUVEL itinéraire dont la vitesse n'a pas
// encore été décidée, on préremplit avec la vitesse moyenne réelle du créateur (médiane
// de ses sorties, cf. useAthleteState) au lieu du défaut générique du profil. On réutilise
// speedSuggestionFor pour l'arrondi au pas du champ et la règle « vélo de route seulement » ;
// setCreatorDefaultSpeed refuse d'écraser une valeur saisie ou chargée. Réagit à l'arrivée
// (asynchrone) de la charge d'athlète et aux changements de sport. En lecture seule (lien
// partagé) ou en édition d'un itinéraire enregistré, on ne touche à rien.
const { athlete: builderAthlete } = useAthleteState()
watch(
  [builderAthlete, () => routeStore.sport.value],
  ([a]) => {
    if (routeStore.isEditMode.value || routeStore.readOnly.value) return
    const suggestion = speedSuggestionFor(a, routeStore.sport.value, routeStore.avgSpeedKmh.value, 1)
    if (suggestion) routeStore.setCreatorDefaultSpeed(suggestion.speed)
  },
  { immediate: true },
)

// Les points accrochés au loin portent un marqueur : c'est lui qui les situe sur la carte
// (les puces de l'alerte ne font que cadrer dessus). Ce watch en est le seul propriétaire,
// snapWarnings étant leur seule source. Replier l'alerte les LAISSE en place, comme le fait
// closeTurnWarning pour les amas : ils guident la correction, et la pastille rappelle d'où
// ils viennent. Ils disparaissent quand le tracé change (cf. clearRouteWarnings).
watch(snapWarnings, (list) => {
  const wps = routeStore.waypoints.value
  mapRef.value?.showSnapMarkers(
    list.map((s) => wps[s.idx]).filter((w): w is { lng: number; lat: number } => !!w),
  )
})

// Marqueurs des crochets : crochets actifs (rouges, pulsés) + demi-tours assumés (gris,
// cochés). Source unique — sinon deux chemins se disputeraient le même tableau de marqueurs.
watch([turnWarnings, acceptedTurnItems], ([active, accepted]) => {
  const all = [...active, ...accepted]
  if (all.length) mapRef.value?.showTurnAnomalyMarkers(all)
  else mapRef.value?.clearTurnAnomalyMarkers()
})

// Ce qui est réellement à l'écran, source unique pour l'affichage comme pour la pastille.
const snapVisible = computed(() => snapWarnings.value.length > 0 && !snapDismissed.value)
const turnVisible = computed(() =>
  (turnWarnings.value.length > 0 || acceptedTurnItems.value.length > 0) && !turnNoticeCollapsed.value,
)
const noMarkersVisible = computed(() => noMarkersWarn.value && !noMarkersDismissed.value)
// Ce qui compte, c'est ce qui est RÉELLEMENT à l'écran — le centre de la vue courante,
// pas le tracé (un tracé suisse dont on s'est éloigné en Autriche pour vérifier un
// détour n'a pas à alerter, c'est la vue autrichienne qui doit couvrir). Bbox
// approximative (pas les frontières réelles), et bornée par COVERAGE_WARN_MIN_ZOOM :
// vérifié en direct sur les trois services, une vue dézoomée reste servie (pas vide)
// bien au-delà de la bbox du pays — en dessous de ce zoom, la comparer donnerait un
// faux positif. Purement informatif, la sauvegarde n'est pas concernée.
// Pour les fonds régionaux (swisstopo, IGN, basemap.at, BKG), la table de couverture précalculée
// (styleCoverage.json) tranche, sans requête : la bbox n'intervient que pour les fonds sans table.
// Bascule automatique (préférences : map_switch.fallback_styles / auto_switch) : le premier
// fond de la chaîne favori → secours… qui est lisible sous la vue est affiché, le dernier
// servant de dernier recours (un fond mondial, par exemple). Aucune écriture de préférence :
// c'est un état de vue, pas un choix.
const autoChain = computed(() => {
  void state.prefsRev
  if (state.autoSwitchPaused || !state.autoSwitch) return null
  const chain = mapStyleChain()
  return chain.length > 1 ? chain : null
})
let coverageProbeTimer: ReturnType<typeof setTimeout> | undefined
function scheduleCoverageProbe() {
  clearTimeout(coverageProbeTimer)
  const bounds = state.viewBounds
  const z = state.viewZoom
  const chain = autoChain.value
  const shown = state.mapStyleId
  // Une dérogation manuelle hors chaîne n'est jamais remplacée.
  const auto = chain && chain.includes(shown) ? chain : null
  if (!auto || !bounds || z === null) return
  // Pas de seuil de zoom ici (contrairement à la notice) : la table dit si le fond sert la vue à
  // n'importe quel niveau, et c'est justement vue dézoomée sur un pays et ses voisins qu'on veut
  // retomber sur le fond mondial de la chaîne. Revenir au favori en dessous d'un seuil l'empêchait.
  // Consultation locale : le debounce ne sert plus qu'à ne pas rebasculer à chaque image du geste.
  coverageProbeTimer = setTimeout(() => {
    // Essai dans l'ordre, arrêt au premier fond lisible ; faute de mieux, le dernier.
    let want = auto[auto.length - 1]
    for (const id of auto) {
      if (styleUsableForView(id, bounds, z)) { want = id; break }
    }
    if (want !== state.mapStyleId && auto.includes(state.mapStyleId)) mapRef.value?.applyMapStyle(want)
  }, 250)
}
watch(() => [state.viewBounds, state.viewZoom, state.mapStyleId, autoChain.value?.join(',')], scheduleCoverageProbe)
onBeforeUnmount(() => clearTimeout(coverageProbeTimer))

// Synchrone et sans état : la table de couverture répond sans réseau, donc la notice se déduit
// directement de la vue. Un verdict asynchrone gardé en `ref` laissait la notice retomber sur la
// bbox du centre entre deux gestes, puis réapparaître 250 ms plus tard (clignotement).
const styleCoverageWarn = computed(() => {
  const id = state.mapStyleId
  const z = state.viewZoom
  if (z !== null && z < coverageWarnMinZoom(id)) return false
  if (state.viewBounds && z !== null && hasCoverageTable(id)) return !styleUsableForView(id, state.viewBounds, z)
  const c = state.viewCenter
  return !!c && !styleCoversPoint(id, c.lng, c.lat)
})
const styleCoverageRegion = computed(() => {
  const group = groupForStyle(state.mapStyleId)
  return group ? t(`strava.map_style_group_${group}`) : ''
})
const styleCoverageVisible = computed(() => styleCoverageWarn.value && !styleCoverageDismissed.value)
// Fond proposé par le bouton de la notice : celui du pays où tombe la vue courante, ou
// le repli Monde si aucun groupe régional ne la couvre. Recalculé au fil du pan, pas
// figé au premier affichage.
const styleCoverageSuggestion = computed(() => suggestedStyleForView(state.viewBounds, state.viewZoom))
function applyStyleCoverageSuggestion() {
  mapRef.value?.setMapStyle(styleCoverageSuggestion.value)
}

// Alertes repliées mais toujours d'actualité : elles gardent leurs données, seule leur
// vue est masquée, et la pastille les rappelle. On distingue les vraies alertes du simple
// rappel des demi-tours assumés (informatif) : la pastille est grise, pas rouge, quand
// c'est tout ce qu'elle cache.
const hiddenAlertCount = computed(() => {
  let n = 0
  if (routeStore.error.value && errorDismissed.value) n++
  if (snapWarnings.value.length && snapDismissed.value) n++
  if (turnWarnings.value.length && turnNoticeCollapsed.value) n++
  if (noMarkersWarn.value && noMarkersDismissed.value) n++
  if (styleCoverageWarn.value && styleCoverageDismissed.value) n++
  return n
})
const hiddenAcceptedTurns = computed(() =>
  !turnWarnings.value.length && acceptedTurnItems.value.length > 0 && turnNoticeCollapsed.value,
)
const hiddenNoticeCount = computed(() => hiddenAlertCount.value + (hiddenAcceptedTurns.value ? 1 : 0))

function reopenNotices() {
  errorDismissed.value = false
  snapDismissed.value = false
  noMarkersDismissed.value = false
  styleCoverageDismissed.value = false
  pendingUturnAnomaly.value = null
  turnNoticeCollapsed.value = false
}
// Observe la navbar fixe pour garder --rb-navbar-h à jour : sa hauteur n'est pas
// toujours connue au montage (layout/polices pas encore stabilisés), ce qui faussait
// la hauteur de la page mobile et reléguait le bouton de profil hors écran.
let navbarResizeObserver: ResizeObserver | null = null

const mobileSheetOpen = ref(false)
// Le mode mobile doit suivre le même critère que le CSS : largeur étroite OU
// écran court (téléphone en paysage). Sinon le JS reste en "desktop" alors que
// le CSS est déjà passé en mobile.
function computeIsMobile() {
  return typeof window !== 'undefined' && (window.innerWidth < 768 || window.innerHeight <= 500)
}
const isMobile = ref(computeIsMobile())
// Le profil s'ouvre au quart de la hauteur de l'écran : sur téléphone, la carte prime et
// le graphe reste consultable d'un coup d'œil. La poignée permet de l'agrandir ensuite.
const SHEET_HEIGHT_DEFAULT = Math.round(window.innerHeight * 0.25)

const mapRef = useTemplateRef('mapRef')
const chartRef = useTemplateRef('chartRef')
const rightColEl = useTemplateRef('rightColEl')

let recomputeToken = 0
// Le routage part maintenant en plusieurs requêtes parallèles (une par tronçon, cf.
// brouterLegs) : un recalcul obsolète doit pouvoir les annuler toutes d'un coup, sinon
// un drag continu les empilerait jusqu'à saturer le pool de connexions du navigateur.
let recomputeAbort: AbortController | null = null

// ─── Utils ────────────────────────────────────────────────────────────────────

function isEditMode() {
  return routeStore.currentId.value != null
}


// ─── Route computation ────────────────────────────────────────────────────────

// Changement de catégorie d'activité par l'utilisateur : le profil de routage est
// réaligné sur le défaut du nouveau sport (setSport → routeProfileForSport), donc on
// relance le routage pour redessiner un tracé adapté (la rando emprunte des sentiers
// refusés au vélo, etc.).
function onChangeSport(sport: Sport) {
  // Un jour suit le sport et le profil de son voyage.
  if (routeStore.readOnly.value || routeStore.dayInfo.value) return
  if (sport === routeStore.sport.value) return
  routeStore.setSport(sport)
  if (routeStore.waypoints.value.length >= 2) recomputeRoute()
}

// Changement de profil de routage BRouter par l'utilisateur (même sport) : on
// relance le routage pour redessiner un tracé selon le nouveau profil (ex.
// trekking → fastbike privilégie les grands axes).
function onChangeProfile(profile: string) {
  if (routeStore.readOnly.value || routeStore.dayInfo.value) return
  if (profile === routeStore.profile.value) return
  routeStore.setProfile(profile)
  if (routeStore.waypoints.value.length >= 2) recomputeRoute()
}

async function recomputeRoute() {
  const token = ++recomputeToken
  recomputeAbort?.abort()
  const abort = new AbortController()
  recomputeAbort = abort
  selectionStore.clear()
  // Le tracé change : les avertissements portaient sur le précédent, et un éventuel
  // « enregistrer quand même » ne vaut plus. Ils seront recalculés à la prochaine
  // tentative de sauvegarde.
  // Exception : si une sauvegarde a déjà été tentée (saveBlocked) et que l'utilisateur est
  // en train de corriger les points signalés, on ne se contente pas d'effacer — on
  // ré-évalue la liste une fois le nouveau tracé calculé (cf. reevaluateWarnings plus bas),
  // pour que les points réglés disparaissent au fil des corrections sans re-sauvegarder.
  const wasReviewing = saveBlocked.value
  clearRouteWarnings()

  if (routeStore.waypoints.value.length < 2) {
    routeStore.geometry.value = []
    routeStore.distanceM.value = 0
    routeStore.elevGainM.value = 0
    routeStore.elevLossM.value = 0
    mapRef.value?.updateRouteLayer()
    mapRef.value?.installClimbMarkers()
    chartRef.value?.destroy()
    return
  }

  routeStore.isFetchingRoute.value = true
  routeStore.error.value = null

  try {
    // Routage tronçon par tronçon (une requête à 2 points par paire de waypoints) plutôt
    // qu'une requête unique à N waypoints : sur une requête multi-waypoints, BRouter
    // élimine les demi-tours aux points de passage et supprime donc les waypoints posés
    // dans une impasse — jusqu'à ne plus rien renvoyer du tout sur une boucle. Détail et
    // mesures dans brouterLegs.ts.
    const wps = routeStore.waypoints.value
    const routed = await routeLegs(wps, routeStore.profile.value, abort.signal)
    if (token !== recomputeToken) return
    if (routed.geometry.length < 2) throw new Error('Routing impossible (no route)')
    routeStore.distanceM.value = routed.distanceM
    // Les voicehints sont déjà ancrés sur leur coordonnée (et non sur un index de tracé),
    // ce qui les rend insensibles à la concaténation des tronçons comme à la densification.
    routeStore.voiceHints.value = routed.voiceHints
    // Les tronçons droits (points libres) ne contiennent que leurs extrémités : on les
    // densifie pour que le profil suive le relief le long de la ligne.
    routeStore.geometry.value = routed.hasStraight
      ? densifyGeometry(routed.geometry)
      : routed.geometry


    // Recalcule d'abord les index géométriques des waypoints : le rendu du tracé
    // (updateRouteLayer → applyColorMode) s'en sert pour repérer les tronçons droits
    // (points libres) à dessiner en traitillé.
    mapRef.value?.recomputeWaypointGeomIndices()
    mapRef.value?.updateRouteLayer()
    mapRef.value?.installClimbMarkers()
    // Régénère les tooltips des waypoints avec les coordonnées et la géométrie à jour :
    // après un déplacement, leurs liens (Street View, Google Maps, Komoot, coordonnées
    // copiables) doivent refléter la nouvelle position, pas celle d'avant le drag.
    mapRef.value?.refreshWaypointMarkers()

    // Correction en cours après une sauvegarde bloquée : le tracé vient d'être recalculé,
    // on ré-évalue les avertissements (qui ne dépendent que de la géométrie et des points).
    if (wasReviewing) reevaluateWarnings()

    // BRouter ne renvoie pas d'altitude pour les tronçons « straight » (points libres).
    // On ne se fie aux altitudes inline que si TOUS les points en ont ; sinon on
    // lit le relief (tuiles terrarium) pour combler les trous (sans quoi le dénivelé serait faux).
    const hasInlineElevation = routeStore.geometry.value.every((c) => c[2] != null)
    if (hasInlineElevation) {
      routeStore.recomputeGain()
      await nextTick()
      chartRef.value?.render()
    } else {
      await fetchElevation(token)
    }
    // Après l'altitude, dont l'échec a son propre message.
    const off = routed.offNetwork?.[0]
    if (token === recomputeToken && off !== undefined && !routeStore.error.value) {
      routeStore.error.value = t('routes.ski_off_network', { from: off + 1, to: off + 2 })
    }
  } catch (e: any) {
    // Recalcul supplanté par un plus récent : on a nous-mêmes annulé ses requêtes,
    // ce n'est pas une erreur à montrer.
    if (e?.name === 'AbortError') return
    if (token === recomputeToken) {
      // Le découpage en tronçons rend l'échec localisable : on nomme les deux points
      // entre lesquels le routage a échoué (numérotés comme sur la carte, à partir de 1)
      // au lieu du « erreur de routage » global et muet d'avant.
      routeStore.error.value =
        e instanceof LegRoutingError
          ? `${t('routes.error_routing_leg', { from: e.legIndex + 1, to: e.legIndex + 2 })}: ${e.message}`
          : `${t('routes.error_routing')}: ${e.message}`
      // Le tracé garde l'ancienne géométrie alors que les waypoints, eux, ont déjà changé :
      // on réaligne les index dessus, sinon l'insertion de point resterait bloquée.
      mapRef.value?.recomputeWaypointGeomIndices()
    }
  } finally {
    if (token === recomputeToken) routeStore.isFetchingRoute.value = false
  }
}

async function fetchElevation(token: number) {
  if (!routeStore.geometry.value.length) return
  routeStore.isFetchingElevation.value = true
  try {
    const coords = toRaw(routeStore.geometry.value)
    const elev = await routeElevations(coords)
    if (token !== recomputeToken) return
    routeStore.geometry.value = coords.map((c, i) => [c[0], c[1], elev[i]])
    routeStore.recomputeGain()
    // Le tracé et les cols ont été rendus avant l'arrivée des altitudes (BRouter n'en
    // fournit pas pour les tronçons libres) : on recolore selon la pente et on réinstalle
    // les cols maintenant que le relief est connu, sinon couleur/cols restent faux.
    mapRef.value?.applyColorMode()
    mapRef.value?.installClimbMarkers()
    await nextTick()
    chartRef.value?.render()
  } catch (e: any) {
    // Sur mobile on n'affiche pas l'alerte d'échec d'altitude : elle masque la carte
    // et le tracé reste utilisable sans le profil. On la conserve sur ordinateur.
    if (token === recomputeToken && !isMobile.value) routeStore.error.value = `${t('routes.error_elevation')}: ${e.message}`
  } finally {
    if (token === recomputeToken) routeStore.isFetchingElevation.value = false
  }
}

// ─── Save / load ──────────────────────────────────────────────────────────────

async function fetchRoute(id: number) {
  try {
    const res = await fetch(`/api/routes/${id}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    const r = payload.route
    routeShareToken.value = r.share_token || null
    routeUpdatedAt.value = r.updated_at || null
    shareMapStyle.value = r.share_map_style || null
    routeStore.name.value = r.name || ''
    // Réaligne la catégorie d'activité (et donc la vitesse moyenne) sur celle
    // enregistrée avec l'itinéraire. setSport réinitialise le profil au défaut du
    // sport ; setProfile applique ensuite le profil enregistré (ignoré s'il est
    // invalide/hérité → défaut du sport conservé).
    if (r.activity) routeStore.setSport(r.activity)
    if (r.profile) routeStore.setProfile(r.profile)
    // Après setSport, qui a réaligné la vitesse sur le profil : on restaure celle
    // enregistrée avec l'itinéraire.
    routeStore.setAvgSpeedKmh(r.avg_speed_kmh)
    // Avant les points : la remise d'aplomb des jalons dépend de la vue (voyage ou jour).
    routeStore.dayInfo.value = r.parent ? { position: r.stage_position, parent: r.parent } : null
    routeStore.savedDays.value = r.days || []
    routeStore.waypoints.value = Array.isArray(r.waypoints) ? r.waypoints : []
    routeStore.lockEnds(!!r.locked_start, !!r.locked_end)
    routeStore.acceptedUturns.value = Array.isArray(r.accepted_uturns) ? r.accepted_uturns : []
    routeStore.geometry.value = Array.isArray(r.geometry) ? r.geometry : []
    routeStore.voiceHints.value = Array.isArray(r.voice_hints) ? r.voice_hints : []
    routeStore.markers.value = Array.isArray(r.markers) ? r.markers : []
    routeStore.climbNames.value = Array.isArray(r.climb_names) ? r.climb_names : []
    routeStore.distanceM.value = r.distance_m || 0
    routeStore.elevGainM.value = r.elevation_gain_m || 0
    routeStore.elevLossM.value = r.elevation_loss_m || 0
    if (routeStore.geometry.value.length >= 2) {
      const lngs = routeStore.geometry.value.map((c) => c[0])
      const lats = routeStore.geometry.value.map((c) => c[1])
      mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 40, duration: 0 })
    }
    mapRef.value?.refreshWaypointMarkers()
    mapRef.value?.refreshRouteMarkers()
    mapRef.value?.recomputeWaypointGeomIndices()
    mapRef.value?.updateRouteLayer()
    await nextTick()
    chartRef.value?.render()
    if (routeStore.waypoints.value.length >= 2) recomputeRoute()
    // À l'ouverture d'un itinéraire enregistré (ou au rechargement), on recherche
    // les lieux sur la géométrie chargée — l'édition, elle, ne déclenche plus la
    // recherche (réservée à l'enregistrement, voir save()).
    if (routeStore.geometry.value.length >= 2) fetchImportantPlaces()
  } catch (e: any) {
    routeStore.error.value = e.message
  }
}

// Chargement public en lecture seule via le jeton de partage. Contrairement à
// fetchRoute, on ne relance pas BRouter (recomputeRoute) : on affiche la
// géométrie enregistrée telle quelle. Les marqueurs de points d'étape sont posés
// en version lecture seule (numéro + tooltip informatif, sans actions d'édition).
async function fetchSharedRoute(token: string) {
  try {
    const res = await fetch(`/api/routes/shared/${encodeURIComponent(token)}`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) throw new Error(res.status === 404 ? t('routes.error_shared_not_found') : `HTTP ${res.status}`)
    const payload = await res.json()
    const r = payload.route
    // Le propriétaire connecté peut repasser en édition depuis la vue partagée
    // (cf. editUrl) ; pour tout autre visiteur, `owned` est faux.
    editableRouteId.value = r.owned && r.id ? Number(r.id) : null
    routeUpdatedAt.value = r.updated_at || null
    routeStore.name.value = r.name || ''
    if (r.activity) routeStore.setSport(r.activity)
    if (r.profile) routeStore.setProfile(r.profile)
    // Vitesse du créateur, pas celle du visiteur : la durée annoncée en lecture seule
    // doit être la même que sur la page de partage.
    routeStore.setAvgSpeedKmh(r.avg_speed_kmh)
    if (r.speed_model) pinSpeedModel(routeStore.sport.value, r.speed_model)
    routeStore.waypoints.value = Array.isArray(r.waypoints) ? r.waypoints : []
    routeStore.geometry.value = Array.isArray(r.geometry) ? r.geometry : []
    routeStore.voiceHints.value = Array.isArray(r.voice_hints) ? r.voice_hints : []
    routeStore.markers.value = Array.isArray(r.markers) ? r.markers : []
    routeStore.climbNames.value = Array.isArray(r.climb_names) ? r.climb_names : []
    routeStore.distanceM.value = r.distance_m || 0
    routeStore.elevGainM.value = r.elevation_gain_m || 0
    routeStore.elevLossM.value = r.elevation_loss_m || 0
    if (routeStore.geometry.value.length >= 2) {
      const lngs = routeStore.geometry.value.map((c) => c[0])
      const lats = routeStore.geometry.value.map((c) => c[1])
      mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 40, duration: 0 })
    }
    mapRef.value?.applyColorMode()
    mapRef.value?.installClimbMarkers()
    mapRef.value?.refreshWaypointMarkers()
    mapRef.value?.refreshRouteMarkers()
    mapRef.value?.updateRouteLayer()
    await nextTick()
    // Fond imposé par l'auteur, appliqué après le nextTick : setSport ci-dessus déclenche
    // un watch qui réaligne la carte sur le fond par défaut du sport, et il doit avoir
    // joué avant qu'on impose le nôtre. applyMapStyle (et non setMapStyle) : la consigne
    // de l'auteur ne doit pas devenir la préférence du visiteur.
    if (r.share_map_style && r.share_map_style !== state.mapStyleId) {
      mapRef.value?.applyMapStyle(r.share_map_style)
    }
    chartRef.value?.render()
    // Pas de recherche de POI dans le visionneur partagé : le proxy Overpass
    // exige une session (visiteur déconnecté), donc on n'interroge pas les lieux.
  } catch (e: any) {
    routeStore.error.value = e.message
  }
}

// Recherche les amas de virages (point mal placé) sur le tracé courant à partir des
// voicehints BRouter déjà calculés. Vide tant que la géométrie est trop courte.
// Les deux signatures d'un point d'étape mal posé, réunies en une liste : l'amas de virages
// (crochet compact) et le demi-tour (crochet étalé sur une impasse, que l'amas ne voit pas).
// Un même crochet peut déclencher les deux ; on ne garde alors que l'amas, plus informatif
// (il compte les virages), pour ne pas signaler deux fois le même point.
function computeTurnAnomalies(): TurnAnomaly[] {
  const geom = routeStore.geometry.value
  if (geom.length < 3) return []
  const cumDistM = buildDistancesM(geom)
  const turns = turnsFromVoiceHints(routeStore.voiceHints.value, geom, cumDistM)
  const diameterM = turnAnomalyDiameterForSport(routeStore.sport.value)
  const wps = routeStore.waypoints.value
  // Association virage → point d'étape : on prend la position ACCROCHÉE du point (sa
  // projection sur le tracé) et non celle cliquée. Un point ramené loin par BRouter est
  // par définition à plus de snap_warn_m (≈ 25 m) du tracé, donc au-delà du rayon
  // d'association (UTURN_WP_RADIUS_M = 25 m) : sans ça son propre demi-tour ressort
  // « orphelin » (aucun point désigné) dès qu'il déclenche aussi l'alerte d'accrochage.
  const farSnapped = new Set(snapWarnings.value.map((s) => s.idx))
  const waypoints = wps.map((w, i) => {
    const pos: LngLat = [w.lng, w.lat]
    if (!farSnapped.has(i)) return pos
    return projectOnRoute(pos, geom, cumDistM, nearestGeomIndex(pos, geom).idx).point
  })
  const uturnOk = wps.map((w) => w.uturn_ok === true)
  const accepted = routeStore.acceptedUturns.value.map((u) => [u.lng, u.lat] as LngLat)
  const clusters = detectTurnAnomalies(turns, geom, { diameterM, waypoints, accepted })
  const claimed = new Set(clusters.map((a) => a.waypointIdx).filter((i) => i >= 0))
  const uturns = detectUturnAnomalies(turns, geom, { waypoints, uturnOk, accepted })
    .filter((a) => a.waypointIdx < 0 || !claimed.has(a.waypointIdx))
  return [...clusters, ...uturns].sort((a, b) => a.distM - b.distM)
}

// Écarte les demi-tours assumés « à la coordonnée » (routeStore.acceptedUturns) qui ne
// correspondent plus à aucun demi-tour du tracé courant — point déplacé, tracé corrigé.
// Sans ça la liste gonflerait au fil des éditions et un vrai demi-tour survenant plus tard
// au même endroit resterait masqué. Les demi-tours rattachés à un point, eux, portent leur
// verdict sur le waypoint et suivent son sort.
function pruneAcceptedUturns() {
  const acc = routeStore.acceptedUturns.value
  const hints = routeStore.voiceHints.value
  if (!acc.length || !hints.length) return
  // Tout hint compte, pas seulement les demi-tours : un amas de virages assumé est lui aussi
  // ancré par coordonnée dans cette liste.
  const uturnPts = hints.map((h) => [h.lng, h.lat] as LngLat)
  const kept = acc.filter((a) => uturnPts.some((u) => haversine(u, [a.lng, a.lat]) <= UTURN_ACCEPT_RADIUS_M))
  if (kept.length !== acc.length) {
    routeStore.acceptedUturns.value = kept
    routeHistory.amend('acceptedUturns')
  }
}

// Un demi-tour sans point d'étape à portée n'accuse personne : faute de numéro de point,
// la distance parcourue reste son seul repère (les autres puces s'en passent, on clique
// pour cadrer).
function turnWarningLabel(a: TurnAnomaly): string {
  if (a.kind === 'uturn') {
    return a.waypointIdx >= 0
      ? t('routes.uturn_warning_item', { point: a.waypointIdx + 1 })
      : t('routes.uturn_warning_item_orphan', { distance: formatDistancePrecise(a.distM) })
  }
  return t('routes.turn_warning_item', { point: a.waypointIdx + 1, count: a.count })
}

// Publie la liste des crochets ACTIFS. Le panneau des demi-tours assumés suit
// `acceptedTurnItems` (computed) tout seul ; les marqueurs carte des deux sont posés par
// le watch ci-dessous.
function setTurnWarnings(anomalies: TurnAnomaly[]) {
  turnWarnings.value = anomalies
  lastFocusedChip.value = null
  pendingUturnAnomaly.value = null
}

// Recalcule les crochets actifs et, si la liste n'est pas vide, rouvre le panneau même
// s'il avait été replié — le tracé a changé depuis. Le panneau assumé-seul, lui, respecte
// le repli.
function applyTurnAnomalies() {
  setTurnWarnings(computeTurnAnomalies())
  if (turnWarnings.value.length) turnNoticeCollapsed.value = false
}

// Écart entre chaque point d'étape et le tracé réellement obtenu. Un point « libre » est
// traversé par sa ligne droite, donc son écart est nul : il ne se signale jamais de
// lui-même. Un point posé là où aucun chemin n'est cartographié, lui, ressort.
function computeSnapWarnings(): Array<{ idx: number; distM: number }> {
  const geom = routeStore.geometry.value
  if (geom.length < 2) return []
  const threshold = snapWarnDistanceForSport(routeStore.sport.value)
  return routeStore.waypoints.value
    .map((w, idx) => ({ idx, distM: nearestGeomIndex([w.lng, w.lat], geom).distM }))
    .filter((s) => s.distM >= threshold)
}

// Périme les avertissements : ils ne décrivaient que le tracé qui les a produits.
function clearRouteWarnings() {
  snapWarnings.value = []   // le watch ci-dessus retire les marqueurs correspondants
  setTurnWarnings([])
  noMarkersWarn.value = false
  saveBlocked.value = false
  // Les replis (croix de fermeture, ou cadrage d'un point à problème) ne valaient que pour
  // ce tracé-là : le suivant repart avec des alertes ouvertes s'il a matière à en montrer.
  errorDismissed.value = false
  snapDismissed.value = false
  noMarkersDismissed.value = false
}

// Recalcule la liste ACTIVE après un changement qui ne retouche pas le tracé (assumer un
// demi-tour depuis sa puce) : sans ça l'alerte continuerait de lister un demi-tour déjà
// réglé. Ne réveille rien si la liste active n'est pas déjà à l'écran — les alertes
// n'apparaissent qu'à la sauvegarde ; le panneau des demi-tours assumés, lui, suit
// `acceptedTurnItems` de lui-même. Le barrage (saveBlocked) est réévalué : assumer le
// dernier demi-tour signalé doit lever le blocage sans re-tenter la sauvegarde.
function refreshTurnWarnings() {
  if (!turnWarnings.value.length) return
  applyTurnAnomalies()
  if (saveBlocked.value) refreshSaveBlock()
}

// « Signaler à nouveau » un demi-tour assumé : retire le verdict (flag du point, ou
// coordonnée acquittée) et ré-audite. Contrairement à refreshTurnWarnings, on force le
// recalcul actif même sans alerte à l'écran — l'utilisateur demande explicitement à revoir.
function reauditUturns() {
  applyTurnAnomalies()
  turnNoticeCollapsed.value = false
  if (saveBlocked.value) refreshSaveBlock()
}

function unacceptUturn(a: TurnAnomaly) {
  if (a.kind === 'uturn' && a.waypointIdx >= 0) {
    const wps = routeStore.waypoints.value
    if (a.waypointIdx >= wps.length) return
    const next = wps.slice()
    const w = { ...next[a.waypointIdx] }
    delete w.uturn_ok
    next[a.waypointIdx] = w
    routeStore.waypoints.value = next
    mapRef.value?.refreshWaypointMarkers()
  } else {
    routeStore.acceptedUturns.value = routeStore.acceptedUturns.value.filter(
      (u) => haversine([u.lng, u.lat], [a.lng, a.lat]) > UTURN_ACCEPT_RADIUS_M,
    )
  }
  reauditUturns()
}

// Repart de zéro : oublie tous les verdicts « demi-tour assumé » et ré-audite le tracé
// entier. Chaque demi-tour redevient une alerte active, à re-trancher au cas par cas.
function recheckAllUturns() {
  if (routeStore.acceptedUturns.value.length) routeStore.acceptedUturns.value = []
  const wps = routeStore.waypoints.value
  if (wps.some((w) => w.uturn_ok)) {
    routeStore.waypoints.value = wps.map((w) => {
      if (!w.uturn_ok) return w
      const c = { ...w }
      delete c.uturn_ok
      return c
    })
    mapRef.value?.refreshWaypointMarkers()
  }
  reauditUturns()
}

// Ré-évalue tous les avertissements après un recalcul du tracé, pendant que l'utilisateur
// corrige les points signalés par une sauvegarde bloquée (cf. recomputeRoute). Chaque point
// réglé sort de la liste et le barrage (saveBlocked) tombe de lui-même quand il ne reste
// rien — l'utilisateur n'a plus à re-sauvegarder juste pour voir ce qu'il reste à corriger.
function reevaluateWarnings() {
  snapWarnings.value = computeSnapWarnings()
  applyTurnAnomalies()
  noMarkersWarn.value = routeStore.markers.value.length === 0
  refreshSaveBlock()
}

// Le barrage ne vaut que tant qu'il reste quelque chose à passer outre : dès que la
// dernière alerte tombe, « enregistrer quand même » n'a plus lieu d'être.
function refreshSaveBlock() {
  saveBlocked.value = snapWarnings.value.length > 0 || turnWarnings.value.length > 0 || noMarkersWarn.value
}

// Poser (ou retirer) un repère ne touche pas au tracé : rien ne repasserait par
// reevaluateWarnings. On règle donc l'alerte « aucun repère » à la source, sinon le
// repère posé depuis l'alerte la laisserait affichée et « enregistrer quand même »
// avec. Ne réveille rien tant qu'aucune sauvegarde n'a été tentée.
watch(() => routeStore.markers.value.length, (n) => {
  if (!saveBlocked.value && !noMarkersWarn.value) return
  noMarkersWarn.value = n === 0
  if (noMarkersWarn.value) noMarkersDismissed.value = false  // retour à zéro repère : à revoir
  refreshSaveBlock()
})

async function save() {
  if (routeStore.readOnly.value) return
  if (routeStore.waypoints.value.length < 2) { routeStore.error.value = t('routes.error_min_points'); return }
  // Sur mobile le champ nom du header n'est pas affiché : on le demande au moment de
  // l'enregistrement plutôt que de bloquer sur une erreur impossible à corriger.
  if (!routeStore.name.value.trim()) {
    const raw = window.prompt(t('routes.name_prompt'), '')
    if (raw == null) return // annulé
    const name = raw.trim().slice(0, 80)
    if (!name) { routeStore.error.value = t('routes.error_name_required'); return }
    routeStore.name.value = name
  }
  // Seul endroit où les avertissements sont calculés : le tracé est terminé, il y a enfin
  // quelque chose à en dire. S'il y a matière, on fait barrage une fois — l'utilisateur
  // corrige, ou passe outre.
  snapWarnings.value = computeSnapWarnings()
  applyTurnAnomalies()
  // Rappel informatif : un itinéraire sans repère perd de sa lisibilité une fois
  // partagé (le lecteur ne voit par défaut que le parcours et les repères).
  noMarkersWarn.value = routeStore.markers.value.length === 0
  if (snapWarnings.value.length || turnWarnings.value.length || noMarkersWarn.value) {
    saveBlocked.value = true
    snapDismissed.value = false
    noMarkersDismissed.value = false
    return
  }
  await persistAndIndexPlaces()
}

async function persistAndIndexPlaces() {
  await persist()
  // Les lieux ne sont recherchés qu'à l'enregistrement (et non à chaque édition du
  // tracé) : on lance la requête Overpass maintenant que l'itinéraire est figé.
  fetchImportantPlaces()
}

// Enregistre malgré les avertissements : l'utilisateur assume le tracé, on retire donc
// alertes et marqueurs.
async function saveAnyway() {
  clearRouteWarnings()
  await persistAndIndexPlaces()
}

// Ferme l'alerte mais LAISSE les marqueurs sur la carte : ils guident l'utilisateur vers
// les points à corriger et disparaissent au prochain recalcul du tracé (cf. recomputeRoute).
function closeTurnWarning() {
  turnNoticeCollapsed.value = true
}

// Cadrer un point à problème, c'est vouloir le corriger : la pile d'alertes n'a plus rien
// à apprendre et ne ferait que gêner la manipulation du point. On la replie donc en entier
// (la pastille la rappelle), jusqu'à la prochaine modification du tracé qui, elle, relève
// les drapeaux d'elle-même via clearRouteWarnings / setTurnWarnings.
function collapseNotices() {
  errorDismissed.value = true
  snapDismissed.value = true
  noMarkersDismissed.value = true
  turnNoticeCollapsed.value = true
}

// Bascule la carte en pose de repère depuis l'alerte « aucun repère » : c'est le geste
// qu'elle réclame, autant l'offrir sur place. On replie la pile, sinon elle recouvrirait
// la carte que l'utilisateur doit maintenant cliquer.
function startMarkerMode() {
  mapRef.value?.setEditMode('marker')
  collapseNotices()
}

// Recentre la carte sur un amas. On se contente de cadrer : le marqueur d'alerte déjà posé
// désigne l'endroit, et ouvrir la bulle du point la ferait recouvrir l'alerte dont elle
// vient (elle s'affiche au-dessus du marqueur, donc en plein milieu de la pile). À
// l'utilisateur de cliquer le point s'il veut ses actions de correction.
function focusTurnAnomaly(a: TurnAnomaly) {
  mapRef.value?.flyTo(a.lng, a.lat, 17)
  lastFocusedChip.value = `turn-${a.idx}`
  // Demi-tour ACTIF (rattaché à un point ou non) : on garde une pastille d'action en tête
  // de carte, pour trancher « c'est voulu » sans rouvrir l'alerte qu'on vient de replier.
  // Un demi-tour déjà assumé n'a pas de pastille — il est déjà réglé.
  pendingUturnAnomaly.value = !a.accepted ? a : null
  collapseNotices()
}

// « Demi-tour normal ici » depuis la puce, sans ouvrir la bulle du point : ne relance PAS
// BRouter — le verdict ne change pas le tracé. detectUturnAnomalies écarte alors ce
// demi-tour, la puce disparaît au relistage. Sens unique ici : pour re-signaler un
// demi-tour rattaché à un point, on repasse par la bulle ; un demi-tour orphelin, lui,
// ressort dès que le tracé le rapproche à nouveau d'un endroit non assumé.
//   • rattaché à un point → flag `uturn_ok` sur le waypoint (suit le point s'il bouge) ;
//   • orphelin → coordonnée dans routeStore.acceptedUturns (réappariée par proximité).
function markTurnUturnOk(a: TurnAnomaly) {
  // Un amas n'a pas de flag de point (uturn_ok ne concerne que les demi-tours) : il est
  // toujours acquitté par sa coordonnée.
  if (a.kind === 'uturn' && a.waypointIdx >= 0) {
    const wps = routeStore.waypoints.value
    if (a.waypointIdx >= wps.length) return
    const next = wps.slice()
    next[a.waypointIdx] = { ...next[a.waypointIdx], uturn_ok: true }
    routeStore.waypoints.value = next
    mapRef.value?.refreshWaypointMarkers()
  } else {
    routeStore.acceptedUturns.value = [...routeStore.acceptedUturns.value, { lng: a.lng, lat: a.lat }]
  }
  refreshTurnWarnings()
}

function confirmPendingUturnOk() {
  if (pendingUturnAnomaly.value) markTurnUturnOk(pendingUturnAnomaly.value)
}

// Recentre sur un point accroché au loin — repéré sur la carte par son propre marqueur
// (cf. le watch ci-dessous), même logique que pour les amas.
function focusSnapWarning(idx: number) {
  const w = routeStore.waypoints.value[idx]
  if (!w) return
  mapRef.value?.flyTo(w.lng, w.lat, 17)
  lastFocusedChip.value = `snap-${idx}`
  collapseNotices()
}

// Ramène d'un coup chaque point signalé sur le tracé obtenu, à sa projection
// perpendiculaire (closestOnSegment via projectOnRoute) : le point se retrouve sur la voie
// que BRouter a effectivement empruntée, l'accrochage tombe donc à ~0 au recalcul. On ne
// touche pas aux points « libres » (jamais signalés de toute façon) ni à l'altitude —
// recomputeRoute la refait.
function snapFlaggedWaypointsToRoute() {
  if (routeStore.readOnly.value || !snapWarnings.value.length) return
  const geom = routeStore.geometry.value
  if (geom.length < 2) return
  const cum = buildDistancesM(geom)
  const next = routeStore.waypoints.value.slice()
  for (const s of snapWarnings.value) {
    const w = next[s.idx]
    if (!w || w.free) continue
    const pos: LngLat = [w.lng, w.lat]
    if ((s.idx === 0 && routeStore.lockedStart.value) || (s.idx === next.length - 1 && routeStore.lockedEnd.value)) continue
    const { point } = projectOnRoute(pos, geom, cum, nearestGeomIndex(pos, geom).idx)
    next[s.idx] = { ...w, lng: point[0], lat: point[1] }
  }
  routeStore.waypoints.value = next
  recomputeRoute()
}

async function persist() {
  if (routeStore.readOnly.value) return
  saving.value = true
  routeStore.error.value = null
  try {
    pruneAcceptedUturns()
    // Comble les cols jamais renommés à la main avec leur défaut (lieu d'arrivée) :
    // sans ça, seul l'éditeur les affiche (displayClimbName), et la navigation, qui ne
    // recherche pas les localités, n'a rien à transmettre à l'appli compagnon — voir
    // fillDefaultClimbNames. Mêmes localités que celles déjà utilisées pour l'affichage
    // par défaut dans RouteBuilderStats.vue.
    const climbLocalities = placesStore.importantPlaces.value.filter((p) => categoryForType(p.type)?.key === 'localities')
    const climbNamesToSave = fillDefaultClimbNames(
      routeStore.detectedClimbs.value,
      routeStore.geometry.value,
      climbLocalities,
      routeStore.climbNames.value,
    )
    // Un voyage et ses jours se réécrivent l'un l'autre : on dit de quelle version on part.
    const linked = routeStore.savedDays.value.length > 0 || !!routeStore.dayInfo.value
    const body = JSON.stringify({
      ...(dayStartsIdx(routeStore.waypoints.value).length && !routeStore.dayInfo.value
        ? { stage_cuts: stageCuts(routeStore.waypoints.value, routeStore.geometry.value) } : {}),
      ...(linked && routeUpdatedAt.value ? { base_updated_at: routeUpdatedAt.value } : {}),
      name: routeStore.name.value.trim(),
      waypoints: routeStore.waypoints.value,
      accepted_uturns: routeStore.acceptedUturns.value,
      geometry: routeStore.geometry.value,
      voice_hints: routeStore.voiceHints.value,
      // `relevantPlaces`, pas la liste brute : les localités sont désormais toujours
      // interrogées pour nommer les cols par défaut (RouteBuilderStats), même si
      // l'utilisateur n'a pas activé cet affichage — elles ne doivent pas pour
      // autant se retrouver enregistrées comme POI de l'itinéraire.
      // Un lieu croisé à chaque passage (aller-retour) n'est enregistré qu'une fois.
      pois: [...new Map(placesStore.relevantPlaces.value.map(({ name, type, lat, lng }) => (
        [`${type}:${name}:${lat}:${lng}`, { name, type, lat, lng }]
      ))).values()],
      markers: routeStore.markers.value,
      climb_names: climbNamesToSave,
      distance_m: routeStore.distanceM.value,
      elevation_gain_m: routeStore.elevGainM.value,
      elevation_loss_m: routeStore.elevLossM.value,
      profile: routeStore.profile.value,
      activity: routeStore.sport.value,
      // Vitesse ajustée pour ce tracé précis (null si elle suit encore le profil) :
      // l'enregistrer évite que la page de partage et la réouverture annoncent une
      // autre durée que celle qu'on avait sous les yeux.
      avg_speed_kmh: routeStore.avgSpeedOverride.value,
      // Fond imposé aux destinataires du lien (null = pas de consigne).
      share_map_style: shareMapStyle.value,
    })
    const url = isEditMode() ? `/api/routes/${routeStore.currentId.value}` : '/api/routes'
    const method = isEditMode() ? 'PATCH' : 'POST'
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
      body,
    })
    // Les refus d'un voyage (version périmée, dates, extrémité) disent pourquoi.
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`)
    const payload = await res.json()
    const r = payload.route
    routeStore.savedDays.value = r?.days || []
    if (r?.parent) routeStore.dayInfo.value = { position: r.stage_position, parent: r.parent }
    // Mémorise le jeton de partage renvoyé pour activer le bouton de navigation
    // dès le premier enregistrement (un itinéraire neuf n'en avait pas encore).
    if (r?.share_token) routeShareToken.value = r.share_token
    routeUpdatedAt.value = r?.updated_at || null
    // Reflète ce que le serveur a vraiment retenu (dont les défauts qu'on vient de
    // combler) : sans ça, la liste garderait les cols « par défaut » dans le style
    // grisé de climb-pill-name-default jusqu'au prochain fetchRoute.
    routeStore.climbNames.value = Array.isArray(r?.climb_names) ? r.climb_names : climbNamesToSave
    routeHistory.amend('climbNames')
    const previousId = routeStore.currentId.value
    if (!isEditMode() && r?.id) {
      routeStore.currentId.value = r.id
      window.history.replaceState({}, '', `${localePrefix}/routes/${r.id}/edit`)
    }
    // Les noms de cols retenus par le serveur marquent le tracé modifié : on laisse passer
    // cette notification avant de le déclarer enregistré.
    await nextTick()
    dirty.value = false
    draft.clear(previousId)
    saved.value = true
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => { saved.value = false }, 2500)
  } catch (e: any) {
    routeStore.error.value = e.message
  } finally {
    saving.value = false
  }
}

// Téléchargement GPX : en mode partage (lecture seule), on passe par l'endpoint
// public adressé par le jeton ; sinon par l'itinéraire enregistré (édition).
function canExportGpx() {
  return props.shareToken ? true : isEditMode()
}

function exportGpx() {
  if (props.shareToken) {
    window.location.href = `/api/routes/shared/${encodeURIComponent(props.shareToken)}/gpx`
    return
  }
  if (!isEditMode()) return
  window.location.href = `/api/routes/${routeStore.currentId.value}/gpx`
}

// Parcours FIT (Garmin, Wahoo, Hammerhead) : le tracé avec ses points de course — cols,
// eau et ravitaillement à portée, virages annoncés par la navigation (indications BRouter et
// embranchements swisstopo, déjà fondus dans voiceHints). Construit dans le navigateur, d'après
// ce qu'on voit à l'écran : pas besoin d'enregistrer d'abord.
const FIT_MAX_POINTS = 200
const FIT_SUPPLY_MAX = 50
const FIT_SUPPLY_RADIUS_M = 150
const FIT_SUPPLY_TYPE: Record<string, number> = {
  water: COURSE_POINT.water, food: COURSE_POINT.food, bakery: COURSE_POINT.food, supermarket: COURSE_POINT.food,
}

function fitTurnType(turn: ReturnType<typeof turnsFromVoiceHints>[number]): number {
  const left = turn.direction === 'left'
  switch (turn.kind) {
    case 'slight': return left ? COURSE_POINT.slightLeft : COURSE_POINT.slightRight
    case 'sharp': return left ? COURSE_POINT.sharpLeft : COURSE_POINT.sharpRight
    case 'keep': return left ? COURSE_POINT.leftFork : COURSE_POINT.rightFork
    case 'uturn': return COURSE_POINT.uTurn
    case 'roundabout': return COURSE_POINT.generic
    default: return left ? COURSE_POINT.left : COURSE_POINT.right
  }
}

// Nom du point de course : les compteurs en gardent 15 octets, d'où des libellés dédiés.
function fitTurnName(turn: ReturnType<typeof turnsFromVoiceHints>[number]): string {
  if (turn.kind === 'roundabout') return t('routes.fit_cue.roundabout', { exit: turn.exitNumber ?? 0 })
  if (turn.kind === 'uturn') return t('routes.fit_cue.uturn')
  const prefix = turn.kind === 'slight' ? 'slight_' : turn.kind === 'sharp' ? 'sharp_' : turn.kind === 'keep' ? 'keep_' : ''
  return t(`routes.fit_cue.${prefix}${turn.direction}`)
}

function fitCoursePoints(): CoursePointInput[] {
  const geom = routeStore.geometry.value
  const cum = buildDistancesM(geom)
  const summits: CoursePointInput[] = []
  const localities = placesStore.importantPlaces.value.filter((p) => categoryForType(p.type)?.key === 'localities')
  for (const climb of routeStore.detectedClimbs.value) {
    const p = geom[climb.endIdx]
    if (p) summits.push({ distM: cum[climb.endIdx], lng: p[0], lat: p[1], type: COURSE_POINT.summit, name: displayClimbName(climb, localities) })
  }
  // On ne sort que des ravitaillements trouvés à l'enregistrement pour CE tracé.
  const supply: CoursePointInput[] = placesStore.loadedFor.value === geometrySignature(geom)
    ? placesStore.importantPlaces.value
      .filter((p) => FIT_SUPPLY_TYPE[p.type] != null && p.distFromRouteM <= FIT_SUPPLY_RADIUS_M)
      .slice(0, FIT_SUPPLY_MAX)
      .map((p) => ({ distM: p.distanceM, lng: p.lng, lat: p.lat, type: FIT_SUPPLY_TYPE[p.type], name: p.name || t(`routes.supply.type_${p.type}`) }))
    : []
  const turns: CoursePointInput[] = turnsFromVoiceHints(routeStore.voiceHints.value, geom, cum).map((turn) => (
    { distM: turn.distM, lng: geom[turn.idx][0], lat: geom[turn.idx][1], type: fitTurnType(turn), name: fitTurnName(turn) }
  ))
  // Puissance à tenir et durée, annoncées au pied de chaque col (15 octets au plus).
  const efforts: CoursePointInput[] = climbPlanStore.targets.value.map((target) => {
    const i = target.climb.startIdx
    return { distM: cum[i], lng: geom[i][0], lat: geom[i][1], type: COURSE_POINT.generic, name: `${target.watts}W ${Math.round(target.durationS / 60)}min` }
  })
  // Les compteurs plafonnent le nombre de points : cols d'abord, puis ravitaillement, puis virages.
  return [...summits, ...efforts, ...supply, ...turns].slice(0, FIT_MAX_POINTS)
}

function exportFit() {
  const geom = routeStore.geometry.value
  if (geom.length < 2) return
  const bytes = buildFitCourse({
    name: routeStore.name.value,
    sport: routeStore.sport.value,
    coords: geom,
    times: routeStore.passageSeconds.value,
    start: sunStore.departure.value,
    points: fitCoursePoints(),
  })
  const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/vnd.ant.fit' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${(routeStore.name.value || 'route').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'route'}.fit`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

// ─── Navigation ─────────────────────────────────────────────────────────────────

// Le jeton de navigation : prop de partage en lecture seule, sinon celui de
// l'itinéraire chargé/enregistré. Null tant que l'itinéraire n'a pas de jeton
// (création non encore sauvegardée).
const navigateToken = computed(() => props.shareToken ?? routeShareToken.value)

// Vue en lecture seule ouverte par son propre auteur : identifiant de l'itinéraire,
// pour proposer le passage en édition. null pour un visiteur (ou hors partage).
const editableRouteId = ref<number | null>(null)
const editUrl = computed(() =>
  editableRouteId.value ? `${localePrefix}/routes/${editableRouteId.value}/edit` : null,
)

const { shareUrl, shareCopied, shareRoute, showShareMapDialog, shareMapStyleMeta, onShareMapStyleSaved, openInKomoot, openSelectionInKomoot } = useRouteShare({
  navigateToken,
  localePrefix,
  routeUpdatedAt,
  shareMapStyle,
})

// ─── Menu d'actions secondaires ───────────────────────────────────────────────
// Une seule description des entrées, rendue de deux façons : menu déroulant dans le
// bandeau sur ordinateur, modale plein écran sur téléphone (cibles tactiles). Les
// deux se ferment après un clic — sauf entrée keepOpen (cf. les bascules de POI).

interface MenuAction {
  key: string
  icon: string
  label: string
  disabled?: boolean
  // Remplace l'icône par un spinner (export d'image en cours).
  busy?: boolean
  // Précision affichée en gris à droite du libellé (valeur courante du réglage).
  hint?: string
  // Entrée-lien (nouvel onglet) plutôt que bouton.
  href?: string
  run?: () => void
  // Ouvre la modale de préférences : ProfileDialog écoute les clics sur ces attributs.
  profileTrigger?: boolean
  // Bascule : coche à droite, et icône colorée quand l'entrée est active.
  checked?: boolean
  iconColor?: string
  // Laisse le menu ouvert après le clic — pour les entrées qu'on enchaîne.
  keepOpen?: boolean
}

interface MenuGroup { key: string; label?: string; items: MenuAction[] }

const mobileActionsOpen = ref(false)
// Dialogue de débogage du profil de routage (RoutingDebugDialog).
const showRoutingDebug = ref(false)
const showLoopPanel = ref(false)
const showRoadbook = ref(false)
const showDepartureWindows = ref(false)
const showTransit = ref(false)
const showTrip = ref(false)

// Étiquette d'un jour sur le profil : des retouches non enregistrées déclenchent l'avertissement habituel.
function openDayRoute(id: number) {
  window.location.assign(`${localePrefix}/routes/${id}/edit`)
}

// L'heure de départ d'un voyage (ou d'un de ses jours) est celle de son premier jour.
watch(() => {
  const stage = routeStore.waypoints.value[0]?.stage
  return stage?.date ? `${stage.date} ${stage.time ?? DEFAULT_START}` : null
}, (when) => {
  if (!when) return
  const [date, time] = when.split(' ')
  const d = parseDay(date)
  const [h, m] = time.split(':').map(Number)
  d.setHours(h, m)
  sunStore.setDeparture(d)
})
const previousDay = computed(() => dayLink(-1))
const nextDay = computed(() => dayLink(1))
function dayLink(step: number) {
  const info = routeStore.dayInfo.value
  return info?.parent.days.find((d) => d.position === info.position + step) ?? null
}
const showAvoidZones = ref(false)

// Cadre la carte sur une zone à éviter choisie dans sa liste.
function showAvoidZone(z: AvoidZone) {
  showAvoidZones.value = false
  const d = (z.radius_m * 3) / 111_320
  mapRef.value?.fitBounds([z.lng - d, z.lat - d], [z.lng + d, z.lat + d], { padding: 40, duration: 600 })
}
const loopPanelRef = useTemplateRef('loopPanelRef')

// Départ d'une boucle : le premier point posé, sinon le centre de la carte.
function loopStart(): LngLat | null {
  const first = routeStore.waypoints.value[0]
  return first ? [first.lng, first.lat] : mapRef.value?.getCenter() ?? null
}

// Pose (ou retire, avec une liste vide) la boucle choisie dans le panneau.
function applyLoop(wps: Array<{ lng: number; lat: number }>, geometry: Coord[], profile: string) {
  if (routeStore.readOnly.value || routeStore.dayInfo.value) return
  if (routeStore.isTrip.value && !window.confirm(t('routes.trip.replace_confirm'))) return
  routeStore.setProfile(profile)
  routeStore.waypoints.value = wps.map((w) => ({ ...w }))
  mapRef.value?.refreshWaypointMarkers()
  if (geometry.length > 1) {
    const lngs = geometry.map((c) => c[0]), lats = geometry.map((c) => c[1])
    mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 60, duration: 600 })
  }
  recomputeRoute()
}

// Jalons retouchés depuis la fenêtre du voyage : marqueurs et tracé à refaire.
function onTripChanged() {
  mapRef.value?.refreshWaypointMarkers()
  recomputeRoute()
}

function closeActionsMenu() {
  mobileActionsOpen.value = false
}

// Le dropdown desktop est en auto-close="outside" (pour ne pas se fermer quand on
// règle le sport / profil) : on le referme donc à la main après une action.
const actionsToggleEl = useTemplateRef<HTMLElement>('actionsToggleEl')
function closeActionsDropdown() {
  if (actionsToggleEl.value) Dropdown.getOrCreateInstance(actionsToggleEl.value).hide()
}

// Le menu s'ouvre sous son bouton, qui est lui-même sous la navbar ET sous le bandeau du
// créateur : une hauteur plafonnée à « fenêtre moins navbar » le fait donc déborder par le
// bas de la hauteur du bandeau. Comme .route-builder-page est en overflow: hidden et que la
// page ne défile pas, ce débordement est rogné : le défilement interne du menu n'atteignait
// jamais ses dernières entrées (« Profil »). On mesure donc l'espace réellement disponible
// sous le bouton à chaque ouverture.
function sizeActionsMenu() {
  const toggle = actionsToggleEl.value
  const menu = toggle?.parentElement?.querySelector('.route-actions-menu') as HTMLElement | null
  if (!toggle || !menu) return
  // 8px : le décalage que Bootstrap applique au menu, plus une marge de respiration.
  const avail = window.innerHeight - toggle.getBoundingClientRect().bottom - 8
  // Plancher : sur une fenêtre très basse, mieux vaut un menu qui déborde un peu (et se
  // fait rogner) qu'un menu haut de deux lignes, illisible.
  menu.style.maxHeight = `${Math.max(180, Math.round(avail))}px`
}

const menuGroups = computed<MenuGroup[]>(() => {
  const groups: MenuGroup[] = []

  if (routeStore.hasGeometry.value) {
    groups.push({ key: 'plan', label: t('routes.group_plan'), items: [
      { key: 'windows', icon: 'fa-solid fa-calendar-check', label: t('routes.windows.title'), run: () => { showDepartureWindows.value = true } },
      { key: 'transit', icon: 'fa-solid fa-train', label: t('routes.transit.title'), run: () => { showTransit.value = true } },
      ...(routeStore.dayInfo.value || routeStore.readOnly.value ? [] : [
        { key: 'trip', icon: 'fa-solid fa-campground', label: t('routes.trip.title'), run: () => { showTrip.value = true } },
      ]),
    ] })
  }
  groups.push({ key: 'view', label: t('routes.group_view'), items: [
    { key: 'view-prepare', icon: 'fa-solid fa-map', label: t('routes.view.prepare'), hint: t('routes.view.prepare_hint'), run: () => applyViewPreset(state, 'prepare') },
    { key: 'view-ride', icon: 'fa-solid fa-cloud-sun', label: t('routes.view.ride'), hint: t('routes.view.ride_hint'), run: () => applyViewPreset(state, 'ride') },
  ] })

  const exportItems: MenuAction[] = [{
    key: 'image',
    icon: 'fa-solid fa-image',
    label: t('routes.export_image'),
    disabled: !routeStore.hasGeometry.value || exporting.value,
    busy: exporting.value,
    run: openExportDialog,
  }]
  if (canExportGpx()) {
    exportItems.push({ key: 'gpx', icon: 'fa-solid fa-download', label: t('routes.export_gpx'), run: exportGpx })
  }
  if (routeStore.hasGeometry.value) {
    exportItems.push({ key: 'fit', icon: 'fa-solid fa-stopwatch', label: t('routes.export_fit'), hint: t('routes.export_fit_hint'), run: exportFit })
  }
  if (routeStore.hasGeometry.value) {
    exportItems.unshift({ key: 'roadbook', icon: 'fa-solid fa-clipboard-list', label: t('routes.roadbook.title'), run: () => { showRoadbook.value = true } })
  }
  if (routeStore.waypoints.value.length >= 2) {
    exportItems.push({ key: 'komoot', icon: 'fa-solid fa-person-biking', label: t('routes.open_in_komoot'), run: openInKomoot })
  }
  groups.push({ key: 'export', label: t('routes.group_export'), items: exportItems })

  if (shareUrl.value) {
    const shareItems: MenuAction[] = [
      {
        key: 'share',
        icon: shareCopied.value ? 'fa-solid fa-check text-success' : 'fa-solid fa-share-nodes',
        label: shareCopied.value ? t('routes.share_copied') : t('routes.share'),
        run: shareRoute,
      },
      {
        key: 'share-preview',
        icon: 'fa-solid fa-up-right-from-square',
        label: t('routes.share_preview'),
        href: shareUrl.value,
      },
    ]
    // Réglage du lien, réservé à l'auteur : un destinataire en lecture seule ne
    // redéfinit pas ce que voient les autres.
    if (!readOnly.value) {
      shareItems.push({
        key: 'share-map-style',
        // Fond imposé : l'entrée en porte l'icône et le nom, pour qu'on sache ce que
        // verra le destinataire sans avoir à rouvrir la modale.
        icon: `fa-solid ${shareMapStyleMeta.value?.icon ?? 'fa-layer-group'}`,
        label: t('routes.share_map_style'),
        hint: shareMapStyleMeta.value ? t(`strava.map_style_${shareMapStyleMeta.value.id}`) : undefined,
        run: () => { showShareMapDialog.value = true },
      })
    }
    groups.push({ key: 'share', label: t('routes.group_share'), items: shareItems })
  }

  if (!readOnly.value) {
    groups.push({
      key: 'alternatives',
      items: [{ key: 'alternatives', icon: 'fa-solid fa-code-branch', label: t('routes.alternatives_title'), run: proposeAlternatives }],
    })
  }

  if (!readOnly.value && avoidAvailable.value) {
    groups.push({
      key: 'avoid',
      items: [{ key: 'avoid', icon: 'fa-solid fa-ban', label: t('routes.avoid.title'), run: () => { showAvoidZones.value = true } }],
    })
  }

  // Le générateur de boucles tire des points au hasard : hors réseau à ski la plupart du temps.
  if (!readOnly.value && !routeStore.dayInfo.value && !NETWORK_SPORTS.includes(routeStore.sport.value)) {
    groups.push({
      key: 'loop',
      items: [{
        key: 'loop',
        icon: 'fa-solid fa-rotate',
        label: t('routes.loop.menu'),
        run: () => { showLoopPanel.value = true; loopPanelRef.value?.expand() },
      }],
    })
    groups.push({
      key: 'pois',
      label: t('routes.group_pois'),
      items: [
        // Toutes les catégories du registre, pas seulement celles présentes dans les
        // résultats (contrairement à la barre de filtre du panneau latéral) : c'est
        // ici qu'on en rallume une que le profil n'avait pas demandée.
        ...POI_CATEGORIES.map((cat) => ({
          key: `poi-${cat.key}`,
          icon: `fa-solid ${cat.icon}`,
          iconColor: placesStore.show[cat.key] ? cat.color : undefined,
          label: t(`profile.poi.${cat.labelKey}`),
          checked: placesStore.show[cat.key],
          keepOpen: true,
          run: () => togglePoiCategory(cat.key),
        })),
        // Même recherche qu'à l'enregistrement (cf. persistAndIndexPlaces), sans
        // enregistrer : de quoi remettre les lieux à jour après un changement de
        // catégories ou de rayon dans les préférences, ou sur un tracé retouché.
        {
          key: 'refresh-pois',
          icon: 'fa-solid fa-arrows-rotate',
          label: t('routes.refresh_pois'),
          disabled: !routeStore.hasGeometry.value || placesStore.isFetchingPlaces.value,
          busy: placesStore.isFetchingPlaces.value,
          run: fetchImportantPlaces,
        },
      ],
    })
    // Diagnostic du profil de routage : pourquoi le tracé passe ici et pas là.
    groups.push({
      key: 'routing-debug',
      items: [{
        key: 'routing-debug',
        icon: 'fa-solid fa-bug',
        label: t('routes.routing_debug.menu'),
        disabled: routeStore.waypoints.value.length < 2,
        run: () => { showRoutingDebug.value = true },
      }],
    })
    groups.push({
      key: 'profile',
      items: [{ key: 'profile', icon: 'fa-solid fa-sliders', label: t('nav.profile'), profileTrigger: true }],
    })
  }

  return groups
})

// Bascule une catégorie de POI pour la page courante — sans toucher aux préférences
// du profil, qui restent l'état par défaut au chargement.
//
// `show` (affichage) et `search` (catégories interrogées) sont menés ensemble : une
// catégorie éteinte ici ne sera plus recherchée, et une catégorie rallumée doit être
// cherchée pour avoir quelque chose à afficher — d'où le fetch immédiat quand elle
// ne l'était pas encore.
function togglePoiCategory(key: string) {
  const on = !placesStore.show[key]
  placesStore.show[key] = on
  const wasSearched = placesStore.search[key]
  placesStore.search[key] = on
  if (on && !wasSearched && routeStore.hasGeometry.value) fetchImportantPlaces()
}

// Sélecteur de type d'itinéraire (sport + profil de routage) : dans le panneau latéral
// sur ordinateur, mais celui-ci est masqué sur téléphone — on le rejoue donc dans la
// modale d'actions. Même helpers que RouteBuilderStats.
const ACTIVITIES = ['cycling', 'mtb', 'hiking', 'snowshoe', 'nordic', 'skitour'] as const
function sportIcon(s: Sport) {
  return s === 'skitour' || s === 'nordic' ? 'fa-person-skiing-nordic' : s === 'snowshoe' ? 'fa-shoe-prints' : s === 'hiking' ? 'fa-person-hiking' : s === 'mtb' ? 'fa-mountain' : 'fa-bicycle'
}

// Attributs du déclencheur de préférences, posés seulement sur l'entrée concernée.
const PROFILE_TRIGGER_ATTRS = {
  'data-profile-trigger': '',
  'data-profile-sections': 'display,sport,routing,map,search,climb,poi',
}

const { alternatives, alternativesLoading, alternativesWidening, alternativesWidenNote, alternativesError, altCurrentCoords, altCurrentClasses, altSport, altProfile, altWidenStep, altWidenLevels, canWidenAlternatives, nextWidenRadiusM, showAlternativesDialog, altPicking, altStart, altEnd, altRouteCoords, altInitialView, proposeAlternatives, onAlternativesPick, clearAlternativesPoints, editAlternativesPoints, onAlternativesSport, onAlternativesProfile, searchAlternatives, widenAlternatives, onSelectAlternative, cancelAlternatives } = useRouteAlternatives({
  NETWORK_SPORTS,
  mapRef,
})

// ─── Undo / clear ─────────────────────────────────────────────────────────────

// Réapplique une étape de l'historique (cf. stores/routeHistory.ts) et ne recalcule le
// tracé que si ce qui le détermine a changé.
function applySnapshot(snapshot: RouteSnapshot | null) {
  if (!snapshot) return
  const routing = (s: Pick<RouteSnapshot, 'waypoints' | 'sport' | 'profile' | 'acceptedUturns'>) =>
    JSON.stringify([s.waypoints, s.sport, s.profile, s.acceptedUturns])
  const reroute = routing(snapshot) !== routing({
    waypoints: routeStore.waypoints.value,
    sport: routeStore.sport.value,
    profile: routeStore.profile.value,
    acceptedUturns: routeStore.acceptedUturns.value,
  })
  routeStore.setSport(snapshot.sport)
  routeStore.profile.value = snapshot.profile
  routeStore.waypoints.value = snapshot.waypoints
  routeStore.acceptedUturns.value = snapshot.acceptedUturns
  routeStore.markers.value = snapshot.markers
  routeStore.climbNames.value = snapshot.climbNames
  mapRef.value?.refreshWaypointMarkers()
  mapRef.value?.refreshRouteMarkers()
  if (reroute) recomputeRoute()
  else mapRef.value?.installClimbMarkers()
}

function undo() {
  if (!routeStore.readOnly.value) applySnapshot(routeHistory.undo())
}

function redo() {
  if (!routeStore.readOnly.value) applySnapshot(routeHistory.redo())
}

// Ctrl/⌘+Z, Ctrl/⌘+Maj+Z, Ctrl+Y. Dans un champ de saisie, le navigateur garde la main.
function onHistoryKey(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return
  const key = e.key.toLowerCase()
  const isRedo = (key === 'z' && e.shiftKey) || key === 'y'
  if (!isRedo && key !== 'z') return
  if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')) return
  e.preventDefault()
  // En mode mesure, Ctrl+Z retire le dernier point mesuré, pas un point de l'itinéraire.
  if (!isRedo && mapRef.value?.undoMeasure()) return
  if (isRedo) redo()
  else undo()
}

function clearAll() {
  if (!routeStore.waypoints.value.length || routeStore.dayInfo.value) return
  if (!window.confirm(t('routes.clear_confirm'))) return
  routeStore.waypoints.value = []
  mapRef.value?.refreshWaypointMarkers()
  recomputeRoute()
}

// ─── Stats events ─────────────────────────────────────────────────────────────

// Col, fermeture ou trou de ravitaillement : tout tronçon désigné depuis les statistiques.
function onSelectRange({ startKm, endKm }: { startKm: number; endKm: number }) {
  selectionStore.selectionRange.value = { startKm, endKm }
  selectionStore.selectionPinned.value = true
  mapRef.value?.updateSelectionLayer()
  chartRef.value?.update()
  mapRef.value?.fitMapToSelection()
}

function onHoverClimb(climb: any) {
  // Sur ordinateur, survoler un col le sélectionne (drapeaux départ/arrivée +
  // tronçon en bleu), en remplaçant la sélection précédente s'il y en a une.
  if (isMobile.value) return
  if (climb) {
    selectionStore.selectionRange.value = { startKm: climb.startKm, endKm: climb.endKm }
    selectionStore.selectionPinned.value = false
  } else if (!selectionStore.selectionPinned.value) {
    // On ne survole plus de col : on efface la sélection temporaire (sauf si elle
    // a été épinglée par un clic / glissé).
    selectionStore.selectionRange.value = null
  }
  mapRef.value?.updateSelectionLayer()
  chartRef.value?.update()
}

function onSelectPlace(place: any) {
  mapRef.value?.flyTo(place.lng, place.lat)
  mapRef.value?.showPlacePopup(place)
  placesStore.placeSelectedKm = place.distanceM / 1000
  chartRef.value?.update()
}

function onHoverPlace(place: any) {
  if (place) {
    mapRef.value?.showPlaceHoverMarker(place.markerLng, place.markerLat, place.distanceM)
  } else {
    mapRef.value?.hidePlaceHoverMarker()
  }
}

// ─── Chart events ─────────────────────────────────────────────────────────────

function onChartFlyTo(lng: number, lat: number) {
  mapRef.value?.showChartCrossMarker(lng, lat)
}

function onChartZoomTo(lng: number, lat: number) {
  mapRef.value?.showChartCrossMarker(lng, lat)
  mapRef.value?.flyTo(lng, lat)
}

function onChartHoverEnd() {
  mapRef.value?.hideChartCrossMarker()
}

function onChartFitToSelection() {
  mapRef.value?.fitMapToSelection()
}

function onChartCollapse() {
  state.showElevationChart = false
  nextTick(() => mapRef.value?.resize())
}

const { exportStyleId, exportShowGrade, exportShowClimbs, exportShowStats, exportShowChart, exportResolutionPct, exportChartRef, exportChartMounted, exportEstimate, openExportDialog, exportImage } = useRouteImageExport({
  state,
  showExportDialog,
  mapRef,
  exporting,
})

const { mapFlex, sidebarWidth, mobileSheetHeight, startResize, onResize, stopResize, startResizeH, onResizeH, stopResizeH, onSheetBodyTouchStart, onSheetHandleTouchStart } = useBuilderPanels({
  SHEET_HEIGHT_DEFAULT,
  rightColEl,
  mapRef,
  chartRef,
  mobileSheetOpen,
})

// ─── GPX import ───────────────────────────────────────────────────────────────

// Charge un jeu de waypoints importés (GPX) dans le créateur : nom + type si
// fournis, puis recalcule le tracé via BRouter et cadre la carte dessus.
function applyImportedWaypoints(
  wps: Array<{ lng: number; lat: number; free?: boolean }>,
  name?: string,
  activity?: string,
  profile?: string,
) {
  if (!Array.isArray(wps) || wps.length < 2) return
  if (name && !routeStore.name.value.trim()) routeStore.name.value = String(name).slice(0, 80)
  if ((ACTIVITIES as readonly string[]).includes(activity)) {
    routeStore.setSport(activity as Sport)
  }
  // setSport a réaligné le profil sur le défaut du sport ; on applique ensuite le
  // profil choisi à la création (ignoré s'il n'est pas proposé pour ce sport).
  if (profile) routeStore.setProfile(profile)
  routeStore.waypoints.value = wps
  mapRef.value?.refreshWaypointMarkers()
  const lngs = wps.map((w) => w.lng), lats = wps.map((w) => w.lat)
  mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 60, duration: 600, maxZoom: 14 })
  recomputeRoute()
}

function applyPendingGpxImport() {
  try {
    const u = new URL(window.location.href)
    if (u.searchParams.get('fromGpx') !== '1') return
    u.searchParams.delete('fromGpx'); window.history.replaceState({}, '', u.toString())
    const raw = sessionStorage.getItem('sportsScope.gpxImport')
    sessionStorage.removeItem('sportsScope.gpxImport')
    if (!raw) return
    const payload = JSON.parse(raw)
    applyImportedWaypoints(payload?.waypoints, payload?.name, payload?.activity, payload?.profile)
  } catch { /* stale payload */ }
}

// Web Share Target (Android) : un .gpx partagé à l'app est mis en cache par le
// service worker, qui redirige ici avec ?fromShare=1. On récupère le fichier
// (consommation one-shot côté SW) et on charge directement le tracé.
async function applySharedGpx() {
  try {
    const u = new URL(window.location.href)
    if (u.searchParams.get('fromShare') !== '1') return
    u.searchParams.delete('fromShare'); window.history.replaceState({}, '', u.toString())
    const res = await fetch('/__shared_gpx__', { cache: 'no-store' })
    if (!res.ok) return
    const text = await res.text()
    const filename = decodeURIComponent(res.headers.get('X-Filename') || '').replace(/\.gpx$/i, '').trim()
    applyImportedWaypoints(parseGpxWaypoints(text), filename || undefined)
  } catch { /* partage illisible */ }
}

// Web Share Target — filet de sécurité serveur : si le service worker n'a pas
// intercepté le POST, le serveur rend le créateur avec le GPX en prop (base64).
// On le décode (UTF-8 pour les accents des noms de points) et on charge le tracé.
function applySharedGpxProp() {
  if (!props.sharedGpx) return
  try {
    const bytes = Uint8Array.from(atob(props.sharedGpx), (c) => c.charCodeAt(0))
    const text = new TextDecoder('utf-8').decode(bytes)
    const name = (props.sharedGpxName ?? '').trim()
    applyImportedWaypoints(parseGpxWaypoints(text), name || undefined)
  } catch { /* partage illisible : on reste sur un créateur vierge */ }
}

// File Handling API : quand l'OS ouvre un .gpx avec l'app installée (PWA), il
// lance le créateur — action déclarée dans public/manifest.webmanifest — et nous
// transmet le fichier via launchQueue. On le parse et on charge directement le
// tracé, sans détour par la liste ni la modale.
function setupGpxFileHandler() {
  const queue = (window as { launchQueue?: { setConsumer: (cb: (p: { files?: FileSystemFileHandle[] }) => void) => void } }).launchQueue
  if (!queue || typeof queue.setConsumer !== 'function') return
  queue.setConsumer(async (params) => {
    const handle = params?.files?.[0]
    if (!handle) return
    try {
      const file = await handle.getFile()
      const waypoints = parseGpxWaypoints(await file.text())
      applyImportedWaypoints(waypoints, file.name.replace(/\.gpx$/i, '').trim())
    } catch { /* fichier illisible : on reste sur un créateur vierge */ }
  })
}

// ─── Watchers ─────────────────────────────────────────────────────────────────

watch(state, () => state.save(), { deep: true })

// Toute édition des données persistées marque l'itinéraire comme non enregistré.
watch([routeStore.waypoints, routeStore.markers, routeStore.climbNames, routeStore.acceptedUturns, routeStore.name, routeStore.sport, routeStore.profile], () => {
  if (trackDirty) dirty.value = true
}, { deep: true })

// Titre de l'onglet : « Itinéraire - <nom> » ; retombe sur le seul préfixe tant
// que l'itinéraire n'a pas de nom.
watch(routeStore.name, (name) => {
  const n = (name ?? '').trim()
  document.title = n ? `${t('routes.page_title')} - ${n}` : t('routes.page_title')
}, { immediate: true })

watch(() => state.showElevationChart, async () => {
  await nextTick()
  mapRef.value?.resize()
  if (state.showElevationChart && routeStore.hasGeometry.value) {
    chartRef.value?.render()
  }
})
watch(() => state.showStatsSidebar, async () => {
  await nextTick(); mapRef.value?.resize()
})
watch(mobileSheetOpen, async (open) => {
  if (!open || !isMobile.value || !routeStore.hasGeometry.value) return
  await nextTick()
  chartRef.value?.render()
})
watch(isMobile, async (mobile) => {
  if (!routeStore.hasGeometry.value) return
  chartRef.value?.destroy()
  if (mobile && !mobileSheetOpen.value) return
  await nextTick(); chartRef.value?.render()
})
// La recherche de lieux (Overpass) n'est plus déclenchée à chaque modification du
// tracé : elle est lancée uniquement à l'enregistrement (voir save()). On se contente
// ici de purger les lieux quand le tracé devient vide.
watch(routeStore.geometry, (newGeom) => {
  if (newGeom.length < 2) {
    placesStore.token++
    placesStore.importantPlaces.value = []
    placesStore.loadedFor.value = null
    placesStore.isFetchingPlaces.value = false
    placesStore.placesFetchFailed.value = false
  }
}, { deep: false })

function onWindowResize() {
  const mobile = computeIsMobile()
  if (mobile !== isMobile.value) isMobile.value = mobile
  updateNavbarHeight()
  sizeActionsMenu()  // menu ouvert pendant un redimensionnement de la fenêtre
  setTimeout(() => mapRef.value?.resize(), 100)
}

// Mesure la hauteur réelle de la navbar fixe et l'expose en variable CSS : sur
// mobile elle est plus basse que les 4rem réservés par défaut, ce qui laissait un
// vide au-dessus de la carte (voir le media query .route-builder-page).
// En mode PWA standalone, 100dvh inclut les zones système (barre maison iOS,
// barre de geste Android) qui masquent le bouton de profil en bas de carte.
// On pose --rb-available-h depuis window.visualViewport.height, qui reflète la
// hauteur réellement visible sans ces zones — et qu'on utilise à la place de 100dvh.
function updateNavbarHeight() {
  const nav = document.querySelector('nav.navbar') as HTMLElement | null
  // offsetHeight peut valoir 0 avant la mise en page : on retombe alors sur 64px
  // (4rem) plutôt que de poser une hauteur nulle qui casserait le calc() mobile.
  const h = nav?.offsetHeight || 64
  document.body.style.setProperty('--rb-navbar-h', `${h}px`)

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true
  if (isStandalone && window.visualViewport) {
    document.body.style.setProperty('--rb-available-h', `${window.visualViewport.height}px`)
  } else {
    document.body.style.removeProperty('--rb-available-h')
  }
}

// ─── Lifecycle ────────────────────────────────────────────────────────────────

// Avertit avant de quitter la page (rechargement, fermeture d'onglet, navigation
// sortante) tant que des modifications n'ont pas été enregistrées. En lecture
// seule (lien de partage), aucune édition possible : pas d'avertissement.
function onBeforeUnload(e: BeforeUnloadEvent) {
  if (!dirty.value) return
  e.preventDefault()
  e.returnValue = ''
}

onMounted(async () => {
  state.load()
  routeStore.reset()
  sunStore.departureChosen.value = false
  // Un lien de partage verrouille la lecture seule (non débrayable) ; en édition
  // normale on démarre déverrouillé, l'utilisateur peut basculer via le toggle.
  routeStore.shareLocked.value = !!props.shareToken
  routeStore.readOnly.value = !!props.shareToken
  routeStore.currentId.value = props.routeId ? Number(props.routeId) : null
  updateNavbarHeight()
  // Re-mesure dès que la navbar prend sa taille définitive (polices, layout) puis à
  // chaque variation, pour que la hauteur de page mobile reste correcte sans avoir à
  // pivoter l'appareil.
  const nav = document.querySelector('nav.navbar') as HTMLElement | null
  if (nav && typeof ResizeObserver !== 'undefined') {
    navbarResizeObserver = new ResizeObserver(() => { updateNavbarHeight(); mapRef.value?.resize() })
    navbarResizeObserver.observe(nav)
  }
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('beforeunload', onBeforeUnload)
  // Hauteur du menu d'actions : mesurée juste avant chaque ouverture, la navbar comme le
  // bandeau pouvant avoir changé de hauteur entre-temps.
  actionsToggleEl.value?.addEventListener('show.bs.dropdown', sizeActionsMenu)
  // En mode PWA standalone, le visual viewport peut changer sans déclencher
  // window.resize (ex. clavier virtuel). On s'y abonne pour garder --rb-available-h
  // à jour et éviter que le bouton de profil disparaisse sous la barre maison.
  window.visualViewport?.addEventListener('resize', updateNavbarHeight)

  // Mode lecture seule (lien de partage) : on charge l'itinéraire via le jeton
  // public, sans brancher la sauvegarde ni lire les paramètres de pré-remplissage.
  if (props.shareToken) {
    // Sur un lien partagé, on sélectionne par défaut uniquement les repères posés par
    // l'auteur (départ / arrivée / parking) et les couleurs de pente ; les autres
    // calques (points, cols, POI) partent masqués. Le menu Affichage reste complet,
    // le destinataire peut donc tout réactiver — et ses choix, enregistrés sous la clé
    // de la vue partagée, ne sont plus réimposés aux visites suivantes.
    if (!state.hasStoredState) {
      state.showMarkers = true
      state.colorMode = 'grade'
      state.showWaypoints = false
      state.showClimbs = false
      state.showPois = false
    }
    await mapRef.value?.initMap()
    await fetchSharedRoute(props.shareToken as string)
    return
  }

  document.getElementById('navbar-route-save-btn')?.addEventListener('click', save)
  if (!routeStore.currentId.value) {
    try {
      const u = new URL(window.location.href)
      const presetName = u.searchParams.get('name')
      if (presetName) {
        routeStore.name.value = presetName.slice(0, 80)
        u.searchParams.delete('name')
      }
      const presetActivity = u.searchParams.get('activity')
      if ((ACTIVITIES as readonly string[]).includes(presetActivity)) {
        routeStore.setSport(presetActivity as Sport)
        u.searchParams.delete('activity')
      }
      // Profil de routage pré-choisi dans la modale de création (?profile=…).
      // Appliqué après setSport (qui aurait sinon réaligné sur le défaut du sport) ;
      // ignoré s'il n'est pas proposé pour le sport.
      const presetProfile = u.searchParams.get('profile')
      if (presetProfile) {
        routeStore.setProfile(presetProfile)
        u.searchParams.delete('profile')
      }
      if (presetName || presetActivity || presetProfile) {
        window.history.replaceState({}, '', u.toString())
      }
    } catch { /* ignore */ }
  }
  await mapRef.value?.initMap()
  if (routeStore.currentId.value) {
    await fetchRoute(routeStore.currentId.value)
  } else {
    applyPendingGpxImport()
    // .gpx partagé à l'app (Android, Web Share Target) : voie SW (cache) puis, à
    // défaut, voie serveur (prop base64, si le SW n'a pas intercepté le POST).
    await applySharedGpx()
    applySharedGpxProp()
    // Fichier ouvert via le gestionnaire de fichiers PWA (desktop, File Handling API).
    setupGpxFileHandler()
  }
  // Chargement initial terminé : on commence à suivre les modifications. Un
  // import GPX en cours (applyPendingGpxImport) reste lui marqué comme non
  // enregistré, ses mutations de points étant vues une fois trackDirty activé.
  trackDirty = true
  routeHistory.start()
  draft.start()
  window.addEventListener('keydown', onHistoryKey)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousemove', onResize); document.removeEventListener('mouseup', stopResize)
  document.removeEventListener('mousemove', onResizeH); document.removeEventListener('mouseup', stopResizeH)
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('beforeunload', onBeforeUnload)
  window.removeEventListener('keydown', onHistoryKey)
  routeHistory.stop()
  navbarResizeObserver?.disconnect(); navbarResizeObserver = null
  document.getElementById('navbar-route-save-btn')?.removeEventListener('click', save)
  actionsToggleEl.value?.removeEventListener('show.bs.dropdown', sizeActionsMenu)
  if (savedTimer) clearTimeout(savedTimer)
  document.body.style.removeProperty('--rb-navbar-h')
  document.body.style.removeProperty('--rb-available-h')
  window.visualViewport?.removeEventListener('resize', updateNavbarHeight)
  placesStore.reset()
  selectionStore.clear()
})
</script>

<template>
  <div class="route-builder-page">
    <!-- Rappel du type d'itinéraire à côté du logo (téléphone) : le titre de l'app étant
         masqué sur petit écran, on rappelle ici le sport courant. -->
    <Teleport to="#rb-brand-type">
      <span class="rb-brand-type-badge" :title="t(`routes.wt_sport_${routeStore.sport.value}`)">
        <i :class="`fa-solid ${sportIcon(routeStore.sport.value)}`" aria-hidden="true"></i>
        <span>{{ t(`routes.wt_sport_${routeStore.sport.value}`) }}</span>
      </span>
    </Teleport>

    <!-- Actions mobiles téléportées dans la navbar. La barre n'a la place que de trois
         boutons entre le retour et l'enregistrement (posés par la vue) : tout le reste
         passe par ce menu, ouvert en modale plein écran (cibles tactiles). -->
    <Teleport to="#rb-navbar-actions">
      <button type="button" class="btn btn-sm btn-outline-light" @click="mobileActionsOpen = true"
        :title="t('routes.more_actions')" :aria-label="t('routes.more_actions')">
        <span v-if="exporting" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
        <i v-else class="fa-solid fa-ellipsis" aria-hidden="true"></i>
      </button>
      <!-- Retour à l'édition depuis son propre lien partagé — la navbar est la seule
           barre d'actions sur téléphone, le bandeau d'en-tête étant réservé au desktop. -->
      <a v-if="editUrl" :href="editUrl" class="btn btn-sm btn-light"
        :title="t('routes.edit_route')" :aria-label="t('routes.edit_route')">
        <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
      </a>
    </Teleport>

    <!-- Modale des actions (téléphone) : même contenu que le menu déroulant du bandeau. -->
    <Transition name="modal">
      <div v-if="mobileActionsOpen" class="modal-backdrop-custom" @click.self="closeActionsMenu">
        <div class="modal-dialog-custom shadow-lg">
          <div class="modal-header-custom">
            <strong>{{ t('routes.more_actions') }}</strong>
            <button type="button" class="btn-close" @click="closeActionsMenu"
              :aria-label="t('routes.snap_warning_dismiss')"></button>
          </div>
          <div class="modal-body-custom actions-modal-body">
            <!-- Type d'itinéraire — accessible seulement ici sur téléphone (panneau latéral
                 masqué). Modifie le tracé, donc réservé à l'édition. -->
            <template v-if="!readOnly">
              <div class="btn-group w-100 mb-2" role="group">
                <button type="button" class="btn btn-outline-secondary" :disabled="!routeHistory.canUndo.value"
                  @click="undo(); closeActionsMenu()">
                  <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('routes.undo') }}
                </button>
                <button type="button" class="btn btn-outline-secondary" :disabled="!routeHistory.canRedo.value"
                  @click="redo(); closeActionsMenu()">
                  <i class="fa-solid fa-rotate-right me-1" aria-hidden="true"></i>{{ t('routes.redo') }}
                </button>
              </div>
              <template v-if="!routeStore.dayInfo.value">
              <h6 class="actions-modal-group">{{ t('routes.wt_sport') }}</h6>
              <div v-for="season in SPORT_SEASONS" :key="season.key" class="d-flex align-items-center gap-2 mb-1">
                <span class="small text-muted season-label">{{ t(`routes.season_${season.key}`) }}</span>
                <div class="activity-toggle btn-group btn-group-sm flex-grow-1" role="group" :aria-label="t(`routes.season_${season.key}`)">
                  <button
                    v-for="s in season.sports"
                    :key="s"
                    type="button"
                    class="btn"
                    :class="routeStore.sport.value === s ? 'btn-primary' : 'btn-outline-secondary'"
                    :title="t(`routes.wt_sport_${s}`)"
                    :aria-label="t(`routes.wt_sport_${s}`)"
                    @click="onChangeSport(s)"
                  >
                    <i :class="`fa-solid ${sportIcon(s)}`" aria-hidden="true"></i>
                    <span class="ms-1">{{ t(`routes.wt_sport_${s}`) }}</span>
                  </button>
                </div>
              </div>
              <label class="form-label small text-muted mb-1 mt-2" for="mobile-route-profile-select">
                {{ t('routes.profile_label') }}
              </label>
              <RoutingProfileSelect
                id="mobile-route-profile-select"
                select-class="form-select-sm"
                :model-value="routeStore.profile.value"
                :sport="routeStore.sport.value"
                @update:model-value="onChangeProfile"
              />
              </template>
              <hr class="dropdown-divider">
            </template>
            <!-- Profil d'altitude (téléphone) : bandes affichées et heure de départ, dont
                 dépendent les lignes soleil / vent / météo de l'infobulle du graphique. -->
            <h6 class="actions-modal-group">{{ t('routes.elevation_profile') }}</h6>
            <div class="btn-group btn-group-sm w-100 mb-2" role="group" :aria-label="t('routes.chart_bands')">
              <button type="button" class="btn btn-outline-secondary" :class="{ active: surfaceStore.chartBand.value }"
                :aria-pressed="surfaceStore.chartBand.value" :title="t('routes.surface.layer')" :aria-label="t('routes.surface.layer')"
                @click="surfaceStore.chartBand.value = !surfaceStore.chartBand.value">
                <i class="fa-solid fa-road" aria-hidden="true"></i>
              </button>
              <button type="button" class="btn btn-outline-secondary" :class="{ active: surfaceStore.wayBand.value }"
                :aria-pressed="surfaceStore.wayBand.value" :title="t('routes.surface.way_layer')" :aria-label="t('routes.surface.way_layer')"
                @click="surfaceStore.wayBand.value = !surfaceStore.wayBand.value">
                <i class="fa-solid fa-signs-post" aria-hidden="true"></i>
              </button>
              <button type="button" class="btn btn-outline-secondary" :class="{ active: sunStore.chartBand.value }"
                :aria-pressed="sunStore.chartBand.value" :title="t('routes.sun.layer')" :aria-label="t('routes.sun.layer')"
                @click="sunStore.chartBand.value = !sunStore.chartBand.value">
                <i class="fa-solid fa-sun" aria-hidden="true"></i>
              </button>
              <button type="button" class="btn btn-outline-secondary" :class="{ active: windStore.chartBand.value }"
                :aria-pressed="windStore.chartBand.value" :title="t('routes.wind.layer')" :aria-label="t('routes.wind.layer')"
                @click="windStore.chartBand.value = !windStore.chartBand.value">
                <i class="fa-solid fa-wind" aria-hidden="true"></i>
              </button>
              <button type="button" class="btn btn-outline-secondary" :class="{ active: weatherStore.chartBand.value }"
                :aria-pressed="weatherStore.chartBand.value" :title="t('routes.weather.layer')" :aria-label="t('routes.weather.layer')"
                @click="weatherStore.chartBand.value = !weatherStore.chartBand.value">
                <i class="fa-solid fa-cloud-sun-rain" aria-hidden="true"></i>
              </button>
            </div>
            <DepartureField id="mobile-route-departure" class="mb-2" />
            <DepartureWeather detailed class="mb-2" />
            <hr class="dropdown-divider">
            <template v-for="g in menuGroups" :key="g.key">
              <h6 v-if="g.label" class="actions-modal-group">{{ g.label }}</h6>
              <template v-for="a in g.items" :key="a.key">
                <a v-if="a.href" :href="a.href" class="actions-modal-item" target="_blank" rel="noopener"
                  @click="closeActionsMenu">
                  <i :class="a.icon" aria-hidden="true"></i>
                  <span>{{ a.label }}</span>
                </a>
                <button v-else type="button" class="actions-modal-item"
                  v-bind="a.profileTrigger ? PROFILE_TRIGGER_ATTRS : {}"
                  :disabled="a.disabled" @click="a.run?.(); a.keepOpen || closeActionsMenu()">
                  <span v-if="a.busy" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
                  <i v-else :class="a.icon" :style="a.iconColor ? { color: a.iconColor } : undefined" aria-hidden="true"></i>
                  <span>{{ a.label }}</span>
                  <span v-if="a.hint" class="ms-auto ps-2 small text-muted text-truncate">{{ a.hint }}</span>
                  <i v-if="a.checked !== undefined" class="fa-solid fa-check ms-auto ps-2"
                    :class="{ invisible: !a.checked }" aria-hidden="true"></i>
                </button>
              </template>
            </template>
          </div>
        </div>
      </div>
    </Transition>

    <!-- Chart hors écran utilisé uniquement pour l'export image -->
    <div v-if="exportChartMounted" aria-hidden="true"
      style="position: fixed; left: -99999px; top: 0; width: 900px; height: 320px; pointer-events: none;">
      <RouteBuilderChart ref="exportChartRef" no-surface-band />
    </div>

    <!-- Itinéraire d'un jour : retour au voyage et jours voisins. -->
    <nav v-if="routeStore.dayInfo.value" class="d-flex align-items-center gap-2 px-3 py-1 small border-bottom">
      <a :href="`${localePrefix}/routes/${routeStore.dayInfo.value.parent.id}/edit`" class="text-truncate">
        <i class="fa-solid fa-campground me-1" aria-hidden="true"></i>{{ routeStore.dayInfo.value.parent.name }}
      </a>
      <span class="fw-semibold text-nowrap">
        {{ t('routes.trip.day_of', { day: routeStore.dayInfo.value.position + 1, count: routeStore.dayInfo.value.parent.days.length }) }}
      </span>
      <span class="ms-auto d-flex gap-1">
        <a v-if="previousDay" :href="`${localePrefix}/routes/${previousDay.id}/edit`" class="btn btn-sm btn-outline-secondary py-0"
          :title="t('routes.trip.previous_day')" :aria-label="t('routes.trip.previous_day')">
          <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
        </a>
        <a v-if="nextDay" :href="`${localePrefix}/routes/${nextDay.id}/edit`" class="btn btn-sm btn-outline-secondary py-0"
          :title="t('routes.trip.next_day')" :aria-label="t('routes.trip.next_day')">
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </a>
      </span>
    </nav>

    <!-- Desktop header -->
    <div class="card shadow-sm border-0 d-none d-md-block route-builder-header-card">
      <div class="card-body d-flex align-items-center gap-2 py-1 px-3">
        <a v-if="!readOnly" :href="`${localePrefix}/routes`" class="btn btn-sm btn-link p-0 me-1 d-inline-flex align-items-center gap-1 flex-shrink-0">
          <i class="fa-solid fa-arrow-left" aria-hidden="true"></i>
          <span>{{ t('routes.back') }}</span>
        </a>
        <!-- Rappel du type d'activité, collé au début du nom : le sélecteur vivant
             désormais dans le menu, l'icône rappelle en permanence le sport courant. -->
        <span class="route-sport-badge flex-shrink-0" :title="t(`routes.wt_sport_${routeStore.sport.value}`)">
          <i :class="`fa-solid ${sportIcon(routeStore.sport.value)}`" aria-hidden="true"></i>
        </span>
        <input
          v-model="routeStore.name.value"
          type="text"
          class="form-control route-name-input flex-grow-1"
          :placeholder="t('routes.name_placeholder')"
          :maxlength="80"
          :readonly="readOnly"
        />
        <span v-if="readOnly" class="badge bg-secondary d-inline-flex align-items-center gap-1 flex-shrink-0">
          <i class="fa-solid fa-eye" aria-hidden="true"></i>{{ t('routes.readonly_badge') }}
        </span>
        <!-- Heure de départ partagée (soleil, vent, météo, fermetures) : toujours à portée. -->
        <!-- Sous 1200 px le bandeau est déjà plein : la météo passe dans le menu ⋯. -->
        <button v-if="routeStore.isTrip.value && !readOnly" type="button" class="btn btn-sm btn-outline-secondary flex-shrink-0"
          @click="showTrip = true" :title="t('routes.trip.title')" :aria-label="t('routes.trip.title')">
          <i class="fa-solid fa-campground" aria-hidden="true"></i>
        </button>
        <DepartureWeather class="flex-shrink-0 d-none d-xl-flex" />
        <DepartureField id="route-header-departure" compact class="flex-shrink-0 route-header-departure"
          :title="t('routes.sun.departure')" />
        <div class="d-flex gap-2 flex-shrink-0">
          <button v-if="!readOnly" type="button" class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
            :disabled="!routeHistory.canUndo.value" @click="undo" :title="`${t('routes.undo')} (Ctrl+Z)`"
            :aria-label="t('routes.undo')">
            <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
          </button>
          <button v-if="!readOnly" type="button" class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
            :disabled="!routeHistory.canRedo.value" @click="redo" :title="`${t('routes.redo')} (Ctrl+Maj+Z)`"
            :aria-label="t('routes.redo')">
            <i class="fa-solid fa-rotate-right" aria-hidden="true"></i>
          </button>
          <button v-if="!readOnly && !routeStore.dayInfo.value" type="button" class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
            :disabled="!routeStore.hasGeometry.value" @click="clearAll" :title="t('routes.clear')">
            <i class="fa-solid fa-trash" aria-hidden="true"></i>
          </button>
          <!-- Actions secondaires (navigation, export, partage, préférences) : regroupées pour
               garder le bandeau lisible, l'édition et l'enregistrement seuls restant en accès direct. -->
          <!-- `d-flex` sur le conteneur : sans lui, le bouton ne s'étire pas comme ses
               voisins (la rangée est en align-items: stretch) et paraît plus court. -->
          <div class="dropdown d-flex">
            <!-- `auto-close="outside"` : les contrôles de type d'itinéraire vivent dans le
                 menu — un clic dessus ne doit pas le refermer, seul un clic à l'extérieur. -->
            <button ref="actionsToggleEl" type="button" class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
              data-bs-toggle="dropdown" data-bs-auto-close="outside" aria-expanded="false"
              :title="t('routes.more_actions')" :aria-label="t('routes.more_actions')">
              <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
            </button>
            <ul class="dropdown-menu dropdown-menu-end route-actions-menu">
              <li class="d-xl-none"><DepartureWeather detailed class="px-3 py-1" /></li>
              <!-- Type d'itinéraire (sport + profil de routage), réservé à l'édition. -->
              <template v-if="!readOnly && !routeStore.dayInfo.value">
                <li><h6 class="dropdown-header">{{ t('routes.wt_sport') }}</h6></li>
                <li class="px-3 pb-2">
                  <div v-for="season in SPORT_SEASONS" :key="season.key" class="d-flex align-items-center gap-2 mb-1">
                    <span class="small text-muted season-label">{{ t(`routes.season_${season.key}`) }}</span>
                    <div class="activity-toggle btn-group btn-group-sm flex-grow-1" role="group" :aria-label="t(`routes.season_${season.key}`)">
                      <button
                        v-for="s in season.sports"
                        :key="s"
                        type="button"
                        class="btn"
                        :class="routeStore.sport.value === s ? 'btn-primary' : 'btn-outline-secondary'"
                        :title="t(`routes.wt_sport_${s}`)"
                        :aria-label="t(`routes.wt_sport_${s}`)"
                        @click="onChangeSport(s)"
                      >
                        <i :class="`fa-solid ${sportIcon(s)}`" aria-hidden="true"></i>
                        <span class="ms-1 d-none d-lg-inline">{{ t(`routes.wt_sport_${s}`) }}</span>
                      </button>
                    </div>
                  </div>
                  <label class="form-label small text-muted mb-1 mt-2" for="route-profile-select">
                    {{ t('routes.profile_label') }}
                  </label>
                  <RoutingProfileSelect
                    id="route-profile-select"
                    select-class="form-select-sm"
                    :model-value="routeStore.profile.value"
                    :sport="routeStore.sport.value"
                    @update:model-value="onChangeProfile"
                  />
                  <p class="profile-desc small text-muted mb-0 mt-1">
                    {{ profileDescription(routeStore.profile.value) }}
                  </p>
                </li>
                <li><hr class="dropdown-divider"></li>
              </template>
              <template v-for="(g, gi) in menuGroups" :key="g.key">
                <li v-if="gi"><hr class="dropdown-divider"></li>
                <li v-if="g.label"><h6 class="dropdown-header">{{ g.label }}</h6></li>
                <li v-for="a in g.items" :key="a.key">
                  <a v-if="a.href" :href="a.href" class="dropdown-item d-flex align-items-center gap-2"
                    target="_blank" rel="noopener" @click="closeActionsDropdown">
                    <i :class="a.icon" aria-hidden="true"></i>
                    <span>{{ a.label }}</span>
                  </a>
                  <button v-else type="button" class="dropdown-item d-flex align-items-center gap-2"
                    v-bind="a.profileTrigger ? PROFILE_TRIGGER_ATTRS : {}"
                    :disabled="a.disabled" @click="a.run?.(); a.keepOpen || closeActionsDropdown()">
                    <span v-if="a.busy" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
                    <i v-else :class="a.icon" :style="a.iconColor ? { color: a.iconColor } : undefined" aria-hidden="true"></i>
                    <span>{{ a.label }}</span>
                    <span v-if="a.hint" class="ms-auto ps-2 small text-muted">{{ a.hint }}</span>
                    <i v-if="a.checked !== undefined" class="fa-solid fa-check ms-auto ps-2"
                      :class="{ invisible: !a.checked }" aria-hidden="true"></i>
                  </button>
                </li>
              </template>
            </ul>
          </div>
          <a v-if="editUrl" :href="editUrl" class="btn btn-sm btn-warning d-flex align-items-center gap-1">
            <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
            <span class="d-none d-lg-inline">{{ t('routes.edit_route') }}</span>
          </a>
          <button v-if="!readOnly" type="button" class="btn btn-sm btn-warning d-flex align-items-center gap-1"
            @click="save" :disabled="saving">
            <span v-if="saving" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
            <i v-else class="fa-solid fa-floppy-disk" aria-hidden="true"></i>
            <span>{{ t('routes.save') }}</span>
          </button>
        </div>
      </div>
    </div>

    <!-- Indicateur transitoire d'enregistrement réussi -->
    <Transition name="saved-toast">
      <div v-if="saved" class="saved-toast" role="status" aria-live="polite">
        <i class="fa-solid fa-circle-check" aria-hidden="true"></i>
        <span>{{ t('routes.saved') }}</span>
      </div>
    </Transition>

    <!-- Main layout -->
    <div v-if="draft.offered.value" class="alert alert-info d-flex flex-wrap align-items-center gap-2 py-2 mb-0" role="status">
      <i class="fa-solid fa-clock-rotate-left" aria-hidden="true"></i>
      <span class="flex-grow-1">{{ t('routes.draft.found', { date: new Date(draft.offered.value.savedAt).toLocaleString() }) }}</span>
      <button type="button" class="btn btn-sm btn-primary" @click="draft.restore()">{{ t('routes.draft.restore') }}</button>
      <button type="button" class="btn btn-sm btn-outline-secondary" @click="draft.discard()">{{ t('routes.draft.discard') }}</button>
    </div>

    <div class="route-builder-main">

      <!-- Stats sidebar -->
      <RouteBuilderStats
        v-show="state.showStatsSidebar"
        :sidebar-width="sidebarWidth"
        @select-climb="onSelectRange"
        @select-range="onSelectRange"
        @hover-climb="onHoverClimb"
        @select-place="onSelectPlace"
        @hover-place="onHoverPlace"
        @retry-places="fetchImportantPlaces"
      />

      <!-- Horizontal resize handle -->
      <div
        v-show="state.showStatsSidebar"
        class="resize-handle-h"
        role="separator"
        @mousedown="startResizeH"
      ></div>

      <!-- Right column: map + chart -->
      <div ref="rightColEl" class="route-builder-right">

        <!-- Map -->
        <div class="route-builder-map-wrap" :style="{ flex: (!isMobile && state.showElevationChart) ? mapFlex : 1 }">
          <RouteBuilderMap
            ref="mapRef"
            :state="state"
            @waypoints-changed="recomputeRoute()"
            @select-place="onSelectPlace"
            @hover-place="onHoverPlace"
            @retry-places="fetchImportantPlaces"
            @toggle-chart="state.showElevationChart = !state.showElevationChart; nextTick(() => mapRef?.resize())"
            @toggle-mobile-sheet="mobileSheetOpen = !mobileSheetOpen"
          >
            <template #overlays>
              <!-- Alertes du tracé, empilées en surimpression de la carte plutôt qu'en flux :
                   elles décaleraient sinon la carte sous le curseur. Calées à droite, sous la
                   rangée de contrôles du haut, pour ne rien couvrir. -->
              <div class="map-notices">
                <TransitionGroup name="map-notice">

                  <!-- Pastille d'action après cadrage d'un demi-tour : trancher « c'est voulu »
                       sans rouvrir l'alerte. Disparaît si l'alerte est rouverte ou le tracé change. -->
                  <button v-if="pendingUturnAnomaly && !turnVisible" key="uturn-ok" type="button"
                    class="map-notice-pill map-notice-pill--uturn" @click="confirmPendingUturnOk">
                    <i class="fa-solid fa-arrows-turn-to-dots" aria-hidden="true"></i>
                    <span>{{ t('routes.uturn_ok_here') }}</span>
                  </button>

                  <!-- « Enregistrer quand même » : en tête de pile et hors des alertes, car il
                       vaut pour toutes celles qui font barrage. Reste offert même quand elles
                       sont repliées — le barrage, lui, tient tant que le tracé n'a pas changé. -->
                  <div v-if="saveBlocked" key="save-anyway" class="map-notice-actions">
                    <button type="button" class="btn btn-sm btn-warning shadow" :disabled="saving" @click="saveAnyway">
                      <span v-if="saving" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
                      {{ t('routes.turn_warning_save_anyway') }}
                    </button>
                  </div>

                  <!-- Erreur (routage, altitude, enregistrement…) -->
                  <div v-if="routeStore.error.value && !errorDismissed" key="error" class="map-notice map-notice--danger" role="alert">
                    <div class="map-notice-header">
                      <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                      <strong class="flex-grow-1">{{ routeStore.error.value }}</strong>
                      <button type="button" class="btn-close btn-close-sm" @click="errorDismissed = true"
                        :aria-label="t('routes.snap_warning_dismiss')"></button>
                    </div>
                  </div>

                  <!-- Points accrochés loin du clic (aucun chemin cartographié à proximité) -->
                  <div v-if="snapVisible" key="snap" class="map-notice map-notice--warning" role="status">
                    <div class="map-notice-header">
                      <i class="fa-solid fa-map-pin" aria-hidden="true"></i>
                      <strong class="flex-grow-1">{{ t('routes.snap_warning_title', { count: snapWarnings.length }) }}</strong>
                      <button type="button" class="map-notice-help" :class="{ 'is-open': snapHelpOpen }"
                        :aria-label="t('routes.snap_warning_help_label')" :aria-expanded="snapHelpOpen"
                        @click="snapHelpOpen = !snapHelpOpen">
                        <i class="fa-regular fa-circle-question" aria-hidden="true"></i>
                      </button>
                      <button type="button" class="btn-close btn-close-sm" @click="snapDismissed = true"
                        :aria-label="t('routes.snap_warning_dismiss')"></button>
                    </div>
                    <p v-if="snapHelpOpen" class="map-notice-body">{{ t('routes.snap_warning_body') }}</p>
                    <div class="map-notice-chips">
                      <button type="button" class="map-notice-chip map-notice-chip--action"
                        @click="snapFlaggedWaypointsToRoute">
                        <i class="fa-solid fa-arrows-to-line" aria-hidden="true"></i>
                        {{ t('routes.snap_warning_snap_all') }}
                      </button>
                      <button v-for="s in snapWarnings" :key="s.idx" type="button" class="map-notice-chip"
                        :class="{ 'is-visited': lastFocusedChip === `snap-${s.idx}` }" @click="focusSnapWarning(s.idx)">
                        <i class="fa-solid" :class="lastFocusedChip === `snap-${s.idx}` ? 'fa-check' : 'fa-location-crosshairs'"
                          aria-hidden="true"></i>
                        {{ t('routes.snap_warning_item', { point: s.idx + 1, distance: formatDistancePrecise(s.distM) }) }}
                      </button>
                    </div>
                  </div>

                  <!-- Crochets actifs (amas / demi-tour d'un point mal placé) + demi-tours
                       assumés, dans un seul panneau. Ton rouge s'il y a de l'actif, neutre
                       sinon (rappel des verdicts « demi-tour normal », avec « tout revérifier »). -->
                  <div v-if="turnVisible" key="turns" class="map-notice"
                    :class="turnWarnings.length ? 'map-notice--danger' : 'map-notice--muted'"
                    :role="turnWarnings.length ? 'alert' : 'status'">
                    <div class="map-notice-header">
                      <i aria-hidden="true" class="fa-solid"
                        :class="turnWarnings.length ? 'fa-triangle-exclamation' : 'fa-arrows-turn-to-dots'"></i>
                      <strong class="flex-grow-1">
                        {{ turnWarnings.length ? t('routes.turn_warning_title') : t('routes.turn_accepted_title') }}
                      </strong>
                      <button v-if="acceptedTurnItems.length" type="button" class="map-notice-recheck"
                        @click="recheckAllUturns">
                        {{ t('routes.uturn_recheck_all') }}
                      </button>
                      <button v-if="turnWarnings.length" type="button" class="map-notice-help"
                        :class="{ 'is-open': turnHelpOpen }"
                        :aria-label="t('routes.turn_warning_help_label')" :aria-expanded="turnHelpOpen"
                        @click="turnHelpOpen = !turnHelpOpen">
                        <i class="fa-regular fa-circle-question" aria-hidden="true"></i>
                      </button>
                      <button type="button" class="btn-close btn-close-sm" @click="closeTurnWarning"
                        :aria-label="t('routes.turn_warning_dismiss')"></button>
                    </div>
                    <p v-if="turnHelpOpen && turnWarnings.length" class="map-notice-body">{{ t('routes.turn_warning_body') }}</p>
                    <div class="map-notice-chips">
                      <div v-for="(a, i) in turnWarnings" :key="`w${i}`" class="map-notice-chip-pair">
                        <button type="button" class="map-notice-chip"
                          :class="{ 'is-visited': lastFocusedChip === `turn-${a.idx}` }" @click="focusTurnAnomaly(a)">
                          <i aria-hidden="true"
                            :class="lastFocusedChip === `turn-${a.idx}` ? 'fa-solid fa-check'
                              : (a.kind === 'uturn' ? 'fa-solid fa-arrows-turn-to-dots' : 'fa-solid fa-location-crosshairs')"></i>
                          {{ turnWarningLabel(a) }}
                        </button>
                        <button type="button"
                          class="map-notice-chip map-notice-chip--uturn map-notice-chip--icon"
                          :title="t('routes.uturn_ok_short')" :aria-label="t('routes.uturn_ok_short')"
                          @click="markTurnUturnOk(a)">
                          <i class="fa-solid fa-check" aria-hidden="true"></i>
                        </button>
                      </div>
                      <div v-for="(a, i) in acceptedTurnItems" :key="`a${i}`" class="map-notice-chip-pair">
                        <button type="button" class="map-notice-chip is-accepted" @click="focusTurnAnomaly(a)">
                          <i class="fa-solid fa-check" aria-hidden="true"></i>
                          {{ turnWarningLabel(a) }}
                        </button>
                        <button type="button" class="map-notice-chip map-notice-chip--reflag map-notice-chip--icon"
                          :title="t('routes.uturn_ko_short')" :aria-label="t('routes.uturn_ko_short')"
                          @click="unacceptUturn(a)">
                          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                        </button>
                      </div>
                    </div>
                  </div>

                  <!-- Aucun repère posé : rappel informatif sur le rendu d'un lien partagé -->
                  <div v-if="noMarkersVisible" key="no-markers" class="map-notice map-notice--warning" role="status">
                    <div class="map-notice-header">
                      <i class="fa-solid fa-flag" aria-hidden="true"></i>
                      <strong class="flex-grow-1">{{ t('routes.no_markers_warning_title') }}</strong>
                      <button type="button" class="map-notice-help" :class="{ 'is-open': noMarkersHelpOpen }"
                        :aria-label="t('routes.no_markers_warning_help_label')" :aria-expanded="noMarkersHelpOpen"
                        @click="noMarkersHelpOpen = !noMarkersHelpOpen">
                        <i class="fa-regular fa-circle-question" aria-hidden="true"></i>
                      </button>
                      <button type="button" class="btn-close btn-close-sm" @click="noMarkersDismissed = true"
                        :aria-label="t('routes.snap_warning_dismiss')"></button>
                    </div>
                    <p v-if="noMarkersHelpOpen" class="map-notice-body">{{ t('routes.no_markers_warning_body') }}</p>
                    <div class="map-notice-chips">
                      <button type="button" class="map-notice-chip" @click="startMarkerMode">
                        <i class="fa-solid fa-signs-post" aria-hidden="true"></i>
                        {{ t('routes.no_markers_warning_add') }}
                      </button>
                    </div>
                  </div>

                  <!-- Fond de carte hors zone : le fond sélectionné (Suisse/France/Autriche)
                       ne couvre probablement pas le tracé actuel, qui risque de s'afficher vide. -->
                  <div v-if="styleCoverageVisible" key="style-coverage" class="map-notice map-notice--warning" role="status">
                    <div class="map-notice-header">
                      <i class="fa-solid fa-earth-europe" aria-hidden="true"></i>
                      <strong class="flex-grow-1">{{ t('routes.style_coverage_warning_title') }}</strong>
                      <button type="button" class="btn-close btn-close-sm" @click="styleCoverageDismissed = true"
                        :aria-label="t('routes.style_coverage_warning_dismiss')"></button>
                    </div>
                    <p class="map-notice-body">{{ t('routes.style_coverage_warning_body', { region: styleCoverageRegion }) }}</p>
                    <div class="map-notice-chips">
                      <button type="button" class="map-notice-chip" @click="applyStyleCoverageSuggestion">
                        <i class="fa-solid fa-map" aria-hidden="true"></i>
                        {{ t('routes.style_coverage_warning_apply', { style: t(`strava.map_style_${styleCoverageSuggestion}`) }) }}
                      </button>
                    </div>
                  </div>

                  <!-- Rappel des alertes repliées : seul vestige visible tant qu'elles ne sont
                       pas corrigées, sinon l'utilisateur perdrait l'info sans recours. -->
                  <button v-if="hiddenNoticeCount" key="reopen" type="button" class="map-notice-pill"
                    :class="{ 'map-notice-pill--muted': hiddenAlertCount === 0 }"
                    @click="reopenNotices" :title="t('routes.notices_reopen')">
                    <i aria-hidden="true" class="fa-solid"
                      :class="hiddenAlertCount === 0 ? 'fa-arrows-turn-to-dots' : 'fa-triangle-exclamation'"></i>
                    <span>{{ t('routes.notices_reopen_count', { count: hiddenNoticeCount }) }}</span>
                  </button>

                </TransitionGroup>
              </div>
            </template>
          </RouteBuilderMap>

        </div>

        <!-- Vertical resize handle (desktop only) -->
        <div
          v-if="!isMobile && state.showElevationChart"
          class="resize-handle"
          role="separator"
          @mousedown="startResize"
        ></div>

        <!-- Elevation chart (desktop only) -->
        <div
          v-if="!isMobile && state.showElevationChart"
          class="route-builder-chart-wrap"
          :style="{ flex: 1 - mapFlex }"
        >
          <RouteBuilderChart
            ref="chartRef"
            @fly-to="onChartFlyTo"
            @zoom-to="onChartZoomTo"
            @hover-end="onChartHoverEnd"
            @fit-to-selection="onChartFitToSelection"
            @open-selection-in-komoot="openSelectionInKomoot"
            @propose-alternatives="proposeAlternatives"
            @collapse="onChartCollapse"
            @open-day="openDayRoute"
          />
        </div>

      </div>
    </div>

    <!-- Mobile sheet -->
    <Transition name="mobile-sheet">
      <div v-if="mobileSheetOpen && isMobile" class="mobile-sheet" @click.self="mobileSheetOpen = false">
        <div class="mobile-sheet-panel" :style="{ height: mobileSheetHeight + 'px' }">
          <div class="mobile-sheet-handle" @touchstart.prevent="onSheetHandleTouchStart">
            <span class="mobile-sheet-grip"></span>
          </div>
          <div class="mobile-sheet-body" @touchstart="onSheetBodyTouchStart">
          <RouteBuilderChart
            ref="chartRef"
            :simplified="true"
            @fly-to="onChartFlyTo"
            @zoom-to="onChartZoomTo"
            @hover-end="onChartHoverEnd"
            @fit-to-selection="onChartFitToSelection"
            @open-selection-in-komoot="openSelectionInKomoot"
            @propose-alternatives="proposeAlternatives"
            @collapse="mobileSheetOpen = false"
            @open-day="openDayRoute"
          />
          </div>
        </div>
      </div>
    </Transition>

    <!-- Dialogue des variantes de tronçon (carte dédiée + infobulles) -->
    <Transition name="modal">
      <RouteAlternativesDialog
        v-if="showAlternativesDialog"
        :alternatives="alternatives"
        :current-coords="altCurrentCoords"
        :route-coords="altRouteCoords"
        :picking="altPicking"
        :start-point="altStart?.at ?? null"
        :end-point="altEnd?.at ?? null"
        :initial-view="altInitialView"
        :current-classes="altCurrentClasses"
        :map-style-id="state.mapStyleId"
        :sport="altSport"
        :profile="altProfile"
        :loading="alternativesLoading"
        :widening="alternativesWidening"
        :can-widen="canWidenAlternatives"
        :widen-radius-m="nextWidenRadiusM"
        :widen-step="altWidenStep"
        :widen-levels="altWidenLevels"
        :widen-note="alternativesWidenNote"
        :error="alternativesError"
        @select="onSelectAlternative"
        @update:sport="onAlternativesSport"
        @update:profile="onAlternativesProfile"
        @widen="widenAlternatives"
        @pick="onAlternativesPick"
        @clear-points="clearAlternativesPoints"
        @search="searchAlternatives"
        @edit-points="editAlternativesPoints"
        @close="cancelAlternatives"
      />
    </Transition>

    <!-- Générateur de boucles -->
    <Transition name="modal">
      <RouteLoopPanel
        v-if="showLoopPanel && !readOnly && !NETWORK_SPORTS.includes(routeStore.sport.value)"
        ref="loopPanelRef"
        :get-start="loopStart"
        @apply="applyLoop"
        @close="showLoopPanel = false"
      />
    </Transition>

    <!-- Débogage du profil de routage : coût par voie, passage forcé, réglages responsables -->
    <Transition name="modal">
      <RoutingDebugDialog
        v-if="showRoutingDebug"
        :waypoints="routeStore.waypoints.value"
        :spec="routeStore.profile.value"
        :sport="routeStore.sport.value"
        :map-style-id="state.mapStyleId"
        @apply="onChangeProfile"
        @close="showRoutingDebug = false"
      />
    </Transition>

    <!-- Fond de carte imposé aux destinataires du lien de partage -->
    <RouteRoadbookDialog :show="showRoadbook" @close="showRoadbook = false" @need-places="fetchImportantPlaces" />
    <RouteDepartureDialog :show="showDepartureWindows" @close="showDepartureWindows = false" />
    <RouteTransitDialog :show="showTransit" @close="showTransit = false" />
    <TripDialog :show="showTrip" @close="showTrip = false" @need-places="fetchImportantPlaces" @changed="onTripChanged" />
    <AvoidZonesDialog :show="showAvoidZones" @close="showAvoidZones = false" @changed="recomputeRoute" @show-zone="showAvoidZone" />

    <ShareMapStyleDialog
      :show="showShareMapDialog"
      :route-id="routeStore.currentId.value"
      :style-id="shareMapStyle"
      :default-style-id="state.mapStyleId"
      @close="showShareMapDialog = false"
      @saved="onShareMapStyleSaved"
      @error="routeStore.error.value = $event"
    />

    <!-- Heure de départ, demandée avant de lire les bandes soleil / vent / météo -->
    <Transition name="modal">
      <div v-if="showDepartureDialog" class="modal-backdrop-custom" @click.self="closeDepartureDialog">
        <div class="modal-dialog-custom shadow-lg" role="dialog" aria-modal="true" aria-labelledby="departure-dialog-title">
          <div class="modal-header-custom">
            <strong id="departure-dialog-title">{{ t('routes.sun.departure_dialog_title') }}</strong>
            <button type="button" class="btn-close" @click="closeDepartureDialog" :aria-label="t('routes.sun.departure_confirm')"></button>
          </div>
          <div class="modal-body-custom d-flex flex-column gap-3">
            <p class="small text-muted mb-0">{{ t('routes.sun.departure_dialog_hint') }}</p>
            <DepartureField id="dialog-departure" />
            <button type="button" class="btn btn-primary align-self-end" @click="closeDepartureDialog">
              {{ t('routes.sun.departure_confirm') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>

    <!-- Export image dialog -->
    <Transition name="modal">
      <div v-if="showExportDialog" class="modal-backdrop-custom" @click.self="showExportDialog = false">
        <div class="modal-dialog-custom shadow-lg">
          <div class="modal-header-custom">
            <strong>{{ t('routes.export_image') }}</strong>
            <button type="button" class="btn-close" @click="showExportDialog = false" aria-label="Fermer"></button>
          </div>
          <div class="modal-body-custom d-flex flex-column gap-3">
            <div>
              <label class="form-label small fw-semibold d-block">{{ t('routes.export_style') }}</label>
              <MapStyleDropdown v-model="exportStyleId" />
            </div>
            <div class="form-check">
              <input id="export-grade" v-model="exportShowGrade" type="checkbox" class="form-check-input" />
              <label for="export-grade" class="form-check-label small">{{ t('routes.export_grade_color') }}</label>
            </div>
            <div class="form-check">
              <input id="export-climbs" v-model="exportShowClimbs" type="checkbox" class="form-check-input" />
              <label for="export-climbs" class="form-check-label small">{{ t('routes.export_show_climbs') }}</label>
            </div>
            <div class="form-check">
              <input id="export-stats" v-model="exportShowStats" type="checkbox" class="form-check-input" />
              <label for="export-stats" class="form-check-label small">{{ t('routes.export_show_stats') }}</label>
            </div>
            <div class="form-check">
              <input id="export-chart" v-model="exportShowChart" type="checkbox" class="form-check-input" />
              <label for="export-chart" class="form-check-label small">{{ t('routes.export_show_chart') }}</label>
            </div>
            <div>
              <div class="d-flex justify-content-between align-items-baseline">
                <label for="export-resolution" class="form-label small fw-semibold mb-1">{{ t('routes.export_resolution') }}</label>
                <span class="small text-muted">
                  {{ exportResolutionPct }}%<template v-if="exportResolutionPct === 100"> · {{ t('routes.export_precision_max') }}</template>
                </span>
              </div>
              <input id="export-resolution" v-model.number="exportResolutionPct" type="range" class="form-range" min="25" max="100" step="5" />
              <div v-if="exportEstimate" class="small text-muted">
                {{ exportEstimate.cssW }} × {{ exportEstimate.cssH }} px · zoom {{ exportEstimate.tileZoom }}
              </div>
            </div>
            <button type="button" class="btn btn-warning" @click="exportImage" :disabled="exporting">
              <span v-if="exporting" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
              <i v-else class="fa-solid fa-download me-1" aria-hidden="true"></i>
              {{ t('routes.export_download') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped src="./RouteBuilder.css"></style>
