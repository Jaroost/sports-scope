<script setup lang="ts">
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, useTemplateRef, nextTick, toRaw } from 'vue'
import { Dropdown } from 'bootstrap'
import { t } from '../i18n'
import { mapStyleFor, exportTileInfoFor, MAP_STYLES, groupForStyle, styleCoversPoint, suggestedStyleForView, coverageWarnMinZoom, hasCoverageTable, styleUsableForView } from '../mapStyles'
import { RouteBuilderState } from '../pageState'
import { routeStore } from '../stores/routeStore'
import { routeHistory } from '../stores/routeHistory'
import { pinSpeedModel } from '../stores/speedModelStore'
import type { RouteSnapshot } from '../stores/routeHistory'
import { selectionStore } from '../stores/selectionStore'
import { placesStore } from '../stores/placesStore'
import { surfaceStore } from '../stores/surfaceStore'
import { sunStore } from '../stores/sunStore'
import { windStore } from '../stores/windStore'
import { weatherStore } from '../stores/weatherStore'
import DepartureField from './DepartureField.vue'
import { POI_CATEGORIES, isPointType, categoryForType } from '../poiCategories'
import { SUPPLY_CATEGORY_KEYS } from '../resupply'
import { geometrySignature, displayClimbName } from '../routeHelpers'
import { buildFitCourse, COURSE_POINT } from '../fitCourse'
import type { CoursePointInput } from '../fitCourse'
import { haversine, buildDistancesM, buildVertexGrid, densifyGeometry, formatDuration, formatDistancePrecise, geomIdxForKm, computeGainLoss, turnsFromVoiceHints, detectTurnAnomalies, detectUturnAnomalies, UTURN_ACCEPT_RADIUS_M, nearestGeomIndex, projectOnRoute, shareVersionParam, fillDefaultClimbNames } from '../routeHelpers'
import { routeElevations } from '../terrainTiles'
import type { Coord, LngLat, TurnAnomaly } from '../routeHelpers'
import type { Sport } from '../userPreferences'
import { SPORT_SEASONS, turnAnomalyDiameterForSport, snapWarnDistanceForSport, routeProfileForSport, mapStyleChain } from '../userPreferences'
import RoutingProfileSelect from './RoutingProfileSelect.vue'
import { profileDescription } from '../routingProfiles'
import { routeLegs, LegRoutingError } from '../brouterLegs'
import { fetchSegmentAlternatives, fetchBlockedAlternatives, equivalentGeometry, usableWidenLevels, widenRadiusForStep, BLOCK_RADIUS_M } from '../routeAlternatives'
import type { RouteAlternative } from '../routeAlternatives'
import { parseGpxWaypoints } from '../gpxImport'
import { useAthleteState, speedSuggestionFor } from '../composables/useAthleteState'
import RouteBuilderStats from './RouteBuilderStats.vue'
import RouteBuilderChart from './RouteBuilderChart.vue'
import RouteBuilderMap from './RouteBuilderMap.vue'
import MapStyleDropdown from './MapStyleDropdown.vue'
import RouteAlternativesDialog from './RouteAlternativesDialog.vue'
import RouteLoopPanel from './RouteLoopPanel.vue'
import RouteRoadbookDialog from './RouteRoadbookDialog.vue'
import AvoidZonesDialog from './AvoidZonesDialog.vue'
import { avoidAvailable } from '../avoidZones'
import type { AvoidZone } from '../avoidZones'
import { climbPlanStore } from '../stores/climbPlanStore'
import RoutingDebugDialog from './RoutingDebugDialog.vue'
import ShareMapStyleDialog from './ShareMapStyleDialog.vue'
import { csrfToken } from '../csrf'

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
const exportStyleId = ref('')
const exportShowGrade = ref(false)
const exportShowClimbs = ref(false)
const exportShowStats = ref(true)
const exportShowChart = ref(true)
// Pourcentage de la résolution max (= maxzoom de la source). 100 % par défaut.
const exportResolutionPct = ref(100)

// Largeur/hauteur max du canvas de carte (en px réels). Au-delà, certains navigateurs
// échouent à produire l'image ; on plafonne donc la précision à cette limite.
const EXPORT_MAX_DIM = 6000
const EXPORT_PAD = 30
const EXPORT_MIN_CONTENT = 600
// Largeur de référence (px) pour dimensionner les surcouches (titre, stats, tracé) :
// fixe et indépendante de l'appareil, sinon le tracé/texte est démesuré sur mobile
// (où la carte affichée est étroite) par rapport au PC.
const EXPORT_REF_WIDTH = 900

const mapFlex = ref(0.80)
const sidebarWidth = ref(195)
let resizing = false
let resizeStartY = 0
let resizeStartFlex = 0
let resizingH = false
let resizeStartX = 0
let resizeStartWidth = 0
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
const SHEET_HEIGHT_MIN = 140
const SHEET_HEIGHT_MAX = Math.round(window.innerHeight * 0.85)
const mobileSheetHeight = ref(SHEET_HEIGHT_DEFAULT)

const mapRef = useTemplateRef('mapRef')
const chartRef = useTemplateRef('chartRef')
const rightColEl = useTemplateRef('rightColEl')
// Chart dédié à l'export, monté hors écran à la volée : garantit un profil d'altitude
// dans l'image quel que soit l'appareil (sur mobile aucun chart n'est monté hors sheet).
const exportChartRef = useTemplateRef('exportChartRef')
const exportChartMounted = ref(false)

let recomputeToken = 0
// Le routage part maintenant en plusieurs requêtes parallèles (une par tronçon, cf.
// brouterLegs) : un recalcul obsolète doit pouvoir les annuler toutes d'un coup, sinon
// un drag continu les empilerait jusqu'à saturer le pool de connexions du navigateur.
let recomputeAbort: AbortController | null = null

// ─── Utils ────────────────────────────────────────────────────────────────────

function isEditMode() {
  return routeStore.currentId.value != null
}

// ─── Places fetch ─────────────────────────────────────────────────────────────

async function fetchImportantPlaces() {
  const token = ++placesStore.token
  // Tableau brut, pas le proxy réactif : la boucle de proximité plus bas lit des milliers
  // de sommets par lieu, et chaque `geom[i][0]` à travers le proxy passe par un piège
  // `get` de Vue — plusieurs secondes de page figée sur un long tracé.
  const geom = toRaw(routeStore.geometry.value)
  if (geom.length < 2) { placesStore.isFetchingPlaces.value = false; return }

  // On ne recherche que les catégories cochées dans le profil — sauf les localités,
  // toujours interrogées : le nom par défaut d'un col (RouteBuilderStats, « lieu
  // d'arrivée ») en dépend même si l'utilisateur n'a pas activé cet affichage. Ce
  // réglage ne pilote alors plus que leur AFFICHAGE dans le panneau Lieux (cf.
  // placesStore.relevantPlaces/presentCategories/filteredPlaces), pas leur recherche.
  const types = POI_CATEGORIES.filter((c) => placesStore.search[c.key]).map((c) => c.key)
  if (!types.includes('localities')) types.push('localities')
  // Idem pour le ravitaillement (eau, commerces) : l'analyse des trous (supplyStore) en a
  // besoin même si l'affichage de ces catégories est coupé dans le profil.
  for (const key of SUPPLY_CATEGORY_KEYS) if (!types.includes(key)) types.push(key)
  placesStore.isFetchingPlaces.value = true
  placesStore.placesFetchFailed.value = false

  let south = Infinity, north = -Infinity, west = Infinity, east = -Infinity
  for (const [lng, lat] of geom) {
    if (lat < south) south = lat
    if (lat > north) north = lat
    if (lng < west) west = lng
    if (lng > east) east = lng
  }
  // La bbox doit englober le rayon de détection configurable, sinon les POI
  // au-delà de ~2 km ne seraient pas remontés par Overpass.
  const BUFFER = Math.max(0.02, (placesStore.placeRadiusM.value + 200) / 111000)
  south -= BUFFER; north += BUFFER; west -= BUFFER; east += BUFFER

  try {
    const res = await fetch(`/api/geocode/places?south=${south}&west=${west}&north=${north}&east=${east}&types=${types.join(',')}`)
    if (token !== placesStore.token) return
    if (!res.ok) { placesStore.placesFetchFailed.value = true; placesStore.isFetchingPlaces.value = false; return }

    const nodes = await res.json()
    if (token !== placesStore.token) return

    const distancesM = buildDistancesM(geom)
    const THRESHOLD_M = 2000
    const seen = new Set<string>()
    const results: any[] = []

    // POI ponctuels (eau, boulangeries, cimetières…) : filtrés par le rayon
    // configurable, marqueur posé sur le lieu. Localités : accrochées au point le
    // plus proche du tracé.
    const radiusM = placesStore.placeRadiusM.value
    // Sommet le plus proche par grille plutôt que par balayage du tracé entier : la bbox
    // d'un long tracé ramène des milliers de lieux, dont la plupart loin du tracé, et le
    // balayage coûtait lieux × sommets (~35 M d'itérations sur 250 km). La marge couvre
    // l'écart entre l'approximation plane de la grille et le haversine du seuil.
    const grid = buildVertexGrid(geom, Math.max(radiusM, THRESHOLD_M) * 1.05)
    for (const node of nodes) {
      const isPoi = isPointType(node.type)
      const seenKey = isPoi
        ? `${node.type}:${node.lat.toFixed(3)}:${node.lng.toFixed(3)}`
        : `${node.type ?? ''}:${node.name}`
      if (seen.has(seenKey)) continue
      const nearestIdx = grid.nearest(node.lng, node.lat)
      if (nearestIdx == null) continue
      const threshold = isPoi ? radiusM : THRESHOLD_M
      const dist = haversine(geom[nearestIdx], [node.lng, node.lat])
      if (dist > threshold) continue
      seen.add(seenKey)
      results.push({
        name: node.name,
        type: node.type,
        distanceM: distancesM[nearestIdx],
        distFromRouteM: isPoi ? dist : 0,
        lng: node.lng,
        lat: node.lat,
        markerLng: isPoi ? node.lng : geom[nearestIdx][0],
        markerLat: isPoi ? node.lat : geom[nearestIdx][1],
        openingHours: node.opening_hours ?? null,
      })
    }
    results.sort((a, b) => a.distanceM - b.distanceM)
    if (token !== placesStore.token) return
    placesStore.importantPlaces.value = results
    placesStore.loadedFor.value = geometrySignature(geom)
  } catch {
    if (token !== placesStore.token) return
    placesStore.placesFetchFailed.value = true
  }

  if (token !== placesStore.token) return
  placesStore.isFetchingPlaces.value = false
}

// ─── Route computation ────────────────────────────────────────────────────────

// Changement de catégorie d'activité par l'utilisateur : le profil de routage est
// réaligné sur le défaut du nouveau sport (setSport → routeProfileForSport), donc on
// relance le routage pour redessiner un tracé adapté (la rando emprunte des sentiers
// refusés au vélo, etc.).
function onChangeSport(sport: Sport) {
  if (routeStore.readOnly.value) return
  if (sport === routeStore.sport.value) return
  routeStore.setSport(sport)
  if (routeStore.waypoints.value.length >= 2) recomputeRoute()
}

// Changement de profil de routage BRouter par l'utilisateur (même sport) : on
// relance le routage pour redessiner un tracé selon le nouveau profil (ex.
// trekking → fastbike privilégie les grands axes).
function onChangeProfile(profile: string) {
  if (routeStore.readOnly.value) return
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
    routeStore.waypoints.value = Array.isArray(r.waypoints) ? r.waypoints : []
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
    const body = JSON.stringify({
      name: routeStore.name.value.trim(),
      waypoints: routeStore.waypoints.value,
      accepted_uturns: routeStore.acceptedUturns.value,
      geometry: routeStore.geometry.value,
      voice_hints: routeStore.voiceHints.value,
      // `relevantPlaces`, pas la liste brute : les localités sont désormais toujours
      // interrogées pour nommer les cols par défaut (RouteBuilderStats), même si
      // l'utilisateur n'a pas activé cet affichage — elles ne doivent pas pour
      // autant se retrouver enregistrées comme POI de l'itinéraire.
      pois: placesStore.relevantPlaces.value.map(({ name, type, lat, lng }) => ({ name, type, lat, lng })),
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
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    const r = payload.route
    // Mémorise le jeton de partage renvoyé pour activer le bouton de navigation
    // dès le premier enregistrement (un itinéraire neuf n'en avait pas encore).
    if (r?.share_token) routeShareToken.value = r.share_token
    routeUpdatedAt.value = r?.updated_at || null
    // Reflète ce que le serveur a vraiment retenu (dont les défauts qu'on vient de
    // combler) : sans ça, la liste garderait les cols « par défaut » dans le style
    // grisé de climb-pill-name-default jusqu'au prochain fetchRoute.
    routeStore.climbNames.value = Array.isArray(r?.climb_names) ? r.climb_names : climbNamesToSave
    routeHistory.amend('climbNames')
    if (!isEditMode() && r?.id) {
      routeStore.currentId.value = r.id
      window.history.replaceState({}, '', `${localePrefix}/routes/${r.id}/edit`)
    }
    dirty.value = false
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

// ─── Partage ──────────────────────────────────────────────────────────────────

// Même lien que la liste des itinéraires : la page de résumé publique, porteuse des
// balises Open Graph et menant aux trois formes de l'itinéraire (lecture seule,
// navigation, GPX). Feuille de partage native si disponible, sinon presse-papier.
const shareUrl = computed(() =>
  navigateToken.value
    ? `${window.location.origin}${localePrefix}/routes/${encodeURIComponent(navigateToken.value)}${shareVersionParam(routeUpdatedAt.value)}`
    : null,
)
const shareCopied = ref(false)
let shareCopiedTimer: ReturnType<typeof setTimeout> | null = null

async function shareRoute() {
  const url = shareUrl.value
  if (!url) return
  const text = [
    formatDistancePrecise(routeStore.distanceM.value),
    routeStore.elevGainM.value ? `${Math.round(routeStore.elevGainM.value)} m D+` : null,
  ].filter(Boolean).join(' · ')
  try {
    if (navigator.share) {
      await navigator.share({ title: routeStore.name.value || t('routes.share'), text, url })
      return
    }
  } catch (e: any) {
    if (e?.name === 'AbortError') return // feuille de partage refermée par l'utilisateur
  }
  try {
    await navigator.clipboard.writeText(url)
    shareCopied.value = true
    if (shareCopiedTimer) clearTimeout(shareCopiedTimer)
    shareCopiedTimer = setTimeout(() => { shareCopied.value = false }, 2000)
  } catch {
    window.prompt(t('routes.share'), url)
  }
}

// ─── Fond de carte du lien partagé ────────────────────────────────────────────
// Réglé dans ShareMapStyleDialog (partagé avec la liste des itinéraires), qui
// enregistre lui-même. Ici on ne garde que l'ouverture et l'état affiché.
const showShareMapDialog = ref(false)

// Fond actuellement imposé (null tant qu'il n'y a pas de consigne) : alimente
// l'indication portée par l'entrée de menu.
const shareMapStyleMeta = computed(() => MAP_STYLES.find((s) => s.id === shareMapStyle.value) ?? null)

function onShareMapStyleSaved({ styleId, updatedAt }: { styleId: string | null; updatedAt: string | null }) {
  shareMapStyle.value = styleId
  if (updatedAt) routeUpdatedAt.value = updatedAt
}

// ─── Komoot ───────────────────────────────────────────────────────────────────

function openInKomoot() {
  const wps = routeStore.waypoints.value
  if (wps.length < 2) return
  const MAX = 20
  let pts = wps
  if (pts.length > MAX) {
    if (!window.confirm(t('routes.komoot_waypoint_limit', { count: pts.length }))) return
    const middle = pts.slice(1, -1)
    const step = middle.length / (MAX - 2)
    const sampled = Array.from({ length: MAX - 2 }, (_, i) => middle[Math.floor(i * step)])
    pts = [pts[0], ...sampled, pts[pts.length - 1]]
  }
  const lats = pts.map((w) => w.lat), lngs = pts.map((w) => w.lng)
  const centerLat = ((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(5)
  const centerLng = ((Math.min(...lngs) + Math.max(...lngs)) / 2).toFixed(5)
  const points = pts.map((w, i) => `p[${i}][loc]=${w.lat},${w.lng}`).join('&')
  window.open(`https://www.komoot.com/plan/@${centerLat},${centerLng},12z?sport=touringbicycle&${points}`, '_blank', 'noopener,noreferrer')
}

function openSelectionInKomoot() {
  if (!selectionStore.selectionRange.value || !routeStore.geometry.value.length) return
  const i0 = selectionStore.cumDistKm.indexOf(selectionStore.selectionRange.value.startKm) || 0
  const i1 = selectionStore.cumDistKm.indexOf(selectionStore.selectionRange.value.endKm) || 0
  const lo = Math.min(i0, i1), hi = Math.max(i0, i1)
  const geom = routeStore.geometry.value
  if (!geom[lo] || !geom[hi]) return
  const MAX = 20
  const indices = [lo]
  if (hi - lo > 1) {
    const middle = Array.from({ length: hi - lo - 1 }, (_, i) => lo + 1 + i)
    const step = middle.length / (MAX - 2)
    const sampled = middle.length <= MAX - 2 ? middle : Array.from({ length: MAX - 2 }, (_, i) => middle[Math.floor(i * step)])
    indices.push(...sampled)
  }
  indices.push(hi)
  const pts = indices.map((i) => ({ lat: geom[i][1], lng: geom[i][0] }))
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng)
  const centerLat = ((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(5)
  const centerLng = ((Math.min(...lngs) + Math.max(...lngs)) / 2).toFixed(5)
  const points = pts.map((p, i) => `p[${i}][loc]=${p.lat},${p.lng}`).join('&')
  window.open(`https://www.komoot.com/plan/@${centerLat},${centerLng},12z?sport=touringbicycle&${points}`, '_blank', 'noopener,noreferrer')
}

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
  if (routeStore.readOnly.value) return
  routeStore.setProfile(profile)
  routeStore.waypoints.value = wps.map((w) => ({ ...w }))
  mapRef.value?.refreshWaypointMarkers()
  if (geometry.length > 1) {
    const lngs = geometry.map((c) => c[0]), lats = geometry.map((c) => c[1])
    mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 60, duration: 600 })
  }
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
  if (!readOnly.value && !NETWORK_SPORTS.includes(routeStore.sport.value)) {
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

// ─── Alternatives de tronçon ──────────────────────────────────────────────────
// Sur une sélection, on rejoue le routage BRouter entre ses deux extrémités
// (alternativeidx 0..3) pour proposer d'autres tracés du tronçon. Le choix d'une
// variante remplace la portion via mapRef.applyAlternative.

interface AlternativeView extends RouteAlternative {
  color: string
  deltaDistanceM: number
  deltaGainM: number
}
// 6 teintes : la passe automatique en remplit rarement plus de 3 ou 4, mais « chercher
// plus large » en ajoute, et une variante trouvée ne doit pas être évincée de l'écran.
const ALT_COLORS = ['#f77f00', '#7209b7', '#0096c7', '#d62828', '#2a9d8f', '#ff006e']

const alternatives = ref<AlternativeView[]>([])
const alternativesLoading = ref(false)
// Passe d'élargissement : distincte du chargement initial, pour garder à l'écran les
// variantes déjà trouvées pendant qu'on en cherche d'autres.
const alternativesWidening = ref(false)
// Retour du bouton « chercher plus large » quand le palier n'a rien apporté de neuf.
const alternativesWidenNote = ref<string | null>(null)
const alternativesError = ref<string | null>(null)
// Géométrie du tronçon actuel, tracée en référence dans la dialogue des variantes.
const altCurrentCoords = ref<Coord[]>([])
// Revêtement et type de voie du même tronçon (surfaceStore), quand ils sont calculés.
const altCurrentClasses = computed(() => {
  const classes = surfaceStore.classes.value
  const b = altBoundsRef.value
  if (!classes || !b || classes.length !== routeStore.geometry.value.length - 1) return null
  return classes.slice(b.lo, b.hi)
})
const altBoundsRef = ref<{ lo: number; hi: number } | null>(null)
// Sport / profil de routage utilisés pour CE tronçon : initialisés sur ceux de
// l'itinéraire, mais modifiables dans la dialogue (p. ex. chercher un raccourci en
// sentier sur un parcours vélo) sans toucher aux réglages de l'itinéraire.
const altSport = ref<Sport>(routeStore.sport.value)
const altProfile = ref<string>(routeStore.profile.value)
// Bornes géométrie de la sélection au moment de la proposition (figées : la sélection
// est effacée à l'application, mais on en a besoin pour le splice).
let altBounds: { lo: number; hi: number } | null = null
let altToken = 0
// Vivier des variantes retenues, toutes passes confondues : « chercher plus large »
// s'ajoute à l'existant au lieu de le remplacer. `alternatives` n'en est que le dessus
// du panier, classé et plafonné au nombre de couleurs.
let altFound: RouteAlternative[] = []
let altEndpoints: { p0: LngLat; p1: LngLat } | null = null
let altCurrentDist = 0
let altCurrentGain = 0
// Paliers d'élargissement déjà consommés, et ce qu'il reste de praticable sur ce
// tronçon (un rayon trop grand pour lui ne peut plus rien rapporter — cf.
// usableWidenLevels).
const altWidenStep = ref(0)
// Axe sur lequel poser les disques interdits : le tronçon actuel, ou sans tracé la
// première proposition.
const altBlockCoords = ref<Coord[]>([])
const altWidenLevels = computed(() => usableWidenLevels(altBlockCoords.value))
const canWidenAlternatives = computed(() => altWidenStep.value < altWidenLevels.value)
const nextWidenRadiusM = computed(() => widenRadiusForStep(altWidenStep.value))

// La dialogue s'ouvre à tout moment, avec ou sans tracé. Elle commence par le choix des
// deux points (`altPicking`), sauf si une sélection du profil les donne déjà.
const showAlternativesDialog = ref(false)
const altPicking = ref(true)
// Avec un tracé, les points sont des sommets de la géométrie (`index`) ; sans tracé,
// ils sont libres.
interface AltPoint { at: LngLat; index: number | null }
const altStart = ref<AltPoint | null>(null)
const altEnd = ref<AltPoint | null>(null)
const altRouteCoords = computed(() => routeStore.geometry.value.length >= 2 ? routeStore.geometry.value : [])
let altInitialView: { center: LngLat; zoom: number } | null = null

// Entrée depuis le menu ou le profil : (re)part des réglages de l'itinéraire.
function proposeAlternatives() {
  if (routeStore.readOnly.value) return
  cancelAlternatives()
  // Les réseaux à ski / raquettes ne sont pas des profils BRouter.
  const network = NETWORK_SPORTS.includes(routeStore.sport.value)
  altSport.value = network ? 'hiking' : routeStore.sport.value
  altProfile.value = network ? routeProfileForSport('hiking') : routeStore.profile.value
  const map = mapRef.value?.getMapInstance()
  altInitialView = map ? { center: map.getCenter().toArray() as LngLat, zoom: map.getZoom() } : null
  showAlternativesDialog.value = true

  const range = selectionStore.selectionRange.value
  const geom = altRouteCoords.value
  if (!range || !geom.length || !selectionStore.cumDistKm.length) return
  const lo = geomIdxForKm(range.startKm, selectionStore.cumDistKm)
  const hi = geomIdxForKm(range.endKm, selectionStore.cumDistKm)
  altStart.value = routePoint(Math.min(lo, hi))
  altEnd.value = routePoint(Math.max(lo, hi))
  updateAltPreview()
  searchAlternatives()
}

function routePoint(index: number): AltPoint {
  const c = routeStore.geometry.value[index]
  return { at: [c[0], c[1]], index }
}

// Sommet du tracé le plus proche du clic. Une boucle ou un aller-retour passent deux
// fois au même endroit : on prend le premier passage, et pour l'arrivée le premier
// APRÈS le départ.
function snapToRoute(at: LngLat, after: number | null): number {
  const dists = routeStore.geometry.value.map((c) => haversine(c, [at[0], at[1], null]))
  const best = dists.reduce((m, d) => Math.min(m, d), Infinity)
  const near = dists.flatMap((d, i) => d <= best + 20 ? [i] : [])
  const pool = after == null ? near : near.filter((i) => i > after)
  // Parmi les sommets voisins d'un même passage, le plus proche du clic.
  const candidates = pool.length ? pool : near
  let choice = candidates[0]
  for (let k = 1; k < candidates.length && candidates[k] === candidates[k - 1] + 1; k++) {
    if (dists[candidates[k]] < dists[choice]) choice = candidates[k]
  }
  return choice
}

function onAlternativesPick(which: 'start' | 'end', at: LngLat) {
  const point = altRouteCoords.value.length
    ? routePoint(snapToRoute(at, which === 'end' ? altStart.value?.index ?? null : null))
    : { at, index: null }
  if (which === 'start') altStart.value = point
  else altEnd.value = point
  updateAltPreview()
}

function clearAlternativesPoints() {
  altStart.value = null
  altEnd.value = null
  updateAltPreview()
}

// Portion du tracé comprise entre les deux points (remise dans le sens de parcours).
function updateAltPreview() {
  const i = altStart.value?.index, j = altEnd.value?.index
  if (i != null && j != null && i > j) [altStart.value, altEnd.value] = [altEnd.value, altStart.value]
  altBounds = i != null && j != null && i !== j ? { lo: Math.min(i, j), hi: Math.max(i, j) } : null
  altBoundsRef.value = altBounds
  altCurrentCoords.value = altBounds ? routeStore.geometry.value.slice(altBounds.lo, altBounds.hi + 1) : []
}

// Retour au choix des points, en gardant ceux déjà posés.
function editAlternativesPoints() {
  resetAlternativesSearch()
  altPicking.value = true
}

// Changement de sport dans la dialogue : le profil retombe sur le défaut du sport
// (préférence compte ou défaut catalogue), comme routeStore.setSport.
function onAlternativesSport(sport: Sport) {
  if (sport === altSport.value) return
  altSport.value = sport
  altProfile.value = routeProfileForSport(sport)
  if (!altPicking.value) searchAlternatives()
}

function onAlternativesProfile(profile: string) {
  if (profile === altProfile.value) return
  altProfile.value = profile
  if (!altPicking.value) searchAlternatives()
}

async function searchAlternatives() {
  if (routeStore.readOnly.value) return
  const start = altStart.value, end = altEnd.value
  if (!start || !end) return
  const p0 = start.at, p1 = end.at

  resetAlternativesSearch()
  const token = altToken
  altPicking.value = false
  // Même point deux fois : rien à comparer.
  if (haversine([p0[0], p0[1], null], [p1[0], p1[1], null]) < 50 && !altBounds) {
    alternativesError.value = t('routes.alternatives_too_short')
    return
  }
  alternativesLoading.value = true
  altEndpoints = { p0, p1 }

  // Tronçon actuel (entre les extrémités), s'il y a un tracé : référence pour les écarts,
  // pour écarter les variantes identiques à ce qui est en place, et tracé de la dialogue.
  const currentCoords = altCurrentCoords.value
  const currentDists = buildDistancesM(currentCoords)
  altCurrentDist = currentDists[currentDists.length - 1] ?? 0
  altCurrentGain = computeGainLoss(currentCoords).gain

  try {
    // Les deux passes en parallèle : les alternativeidx de BRouter (variantes proches de
    // l'optimum) et le blocage de morceaux du tronçon (vraies bifurcations, souvent bien
    // plus coûteuses — cf. fetchBlockedAlternatives).
    // Sans tracé, c'est le premier itinéraire trouvé qui sert d'axe aux blocages et de
    // référence aux écarts : on ne peut alors pas lancer les deux passes ensemble.
    const indexed = fetchSegmentAlternatives(p0, p1, altProfile.value)
    altBlockCoords.value = currentCoords.length ? currentCoords : (await indexed)[0]?.coords ?? []
    if (token !== altToken) return
    if (!currentCoords.length) {
      const first = (await indexed)[0]
      altCurrentDist = first?.distanceM ?? 0
      altCurrentGain = first?.gainM ?? 0
    }
    const [byIdx, byBlock] = await Promise.all([
      indexed,
      fetchBlockedAlternatives(p0, p1, altProfile.value, altBlockCoords.value, BLOCK_RADIUS_M),
    ])
    if (token !== altToken) return
    mergeAlternatives([...byIdx, ...byBlock])
    if (!altFound.length) alternativesError.value = t('routes.alternatives_none')
  } catch (e: any) {
    if (token === altToken) alternativesError.value = `${t('routes.alternatives_error')}: ${e.message}`
  } finally {
    if (token === altToken) alternativesLoading.value = false
  }
}

// Relance une passe de blocage avec un rayon plus grand : le disque interdit couvrant
// plus de terrain, BRouter doit contourner plus loin — c'est ce qui fait apparaître les
// variantes qui repartent en arrière ou vont chercher un autre versant.
async function widenAlternatives() {
  if (!canWidenAlternatives.value || !altEndpoints || alternativesLoading.value || alternativesWidening.value) return
  const radius = nextWidenRadiusM.value

  const token = altToken
  altWidenStep.value++
  alternativesWidenNote.value = null
  alternativesWidening.value = true
  try {
    const more = await fetchBlockedAlternatives(
      altEndpoints.p0, altEndpoints.p1, altProfile.value, altBlockCoords.value, radius,
    )
    if (token !== altToken) return
    const before = altFound.length
    mergeAlternatives(more)
    // Une passe qui n'apporte rien ne doit pas laisser croire à un bug : on le dit. Si
    // rien n'a jamais été trouvé, le message plein écran suffit ; sinon on l'affiche à
    // côté du bouton, sans toucher aux variantes déjà à l'écran.
    if (altFound.length === before) {
      if (altFound.length) alternativesWidenNote.value = t('routes.alternatives_widen_none')
      else alternativesError.value = t('routes.alternatives_none')
    }
  } catch (e: any) {
    if (token === altToken) alternativesError.value = `${t('routes.alternatives_error')}: ${e.message}`
  } finally {
    if (token === altToken) alternativesWidening.value = false
  }
}

// Ajoute des candidates au vivier : on écarte celles équivalentes au tronçon actuel ou à
// une variante déjà retenue, puis on republie la liste classée par écart de distance
// croissant (les détours les plus modestes en premier).
function mergeAlternatives(candidates: RouteAlternative[]) {
  const current = { coords: altCurrentCoords.value, distanceM: altCurrentDist }
  for (const c of candidates) {
    if (equivalentGeometry(c, current)) continue
    if (altFound.some((f) => equivalentGeometry(f, c))) continue
    altFound.push(c)
  }
  const ranked = [...altFound].sort(
    (a, b) => Math.abs(a.distanceM - altCurrentDist) - Math.abs(b.distanceM - altCurrentDist),
  )
  alternatives.value = ranked.slice(0, ALT_COLORS.length).map((a, i) => ({
    ...a,
    color: ALT_COLORS[i % ALT_COLORS.length],
    deltaDistanceM: a.distanceM - altCurrentDist,
    deltaGainM: a.gainM - altCurrentGain,
  }))
  if (alternatives.value.length) alternativesError.value = null
}

// La dialogue émet `select` avec l'index de la variante choisie.
function onSelectAlternative(altId: number) {
  const alt = alternatives.value[altId]
  if (alt) applyChosenAlternative(alt)
}

function applyChosenAlternative(alt: AlternativeView) {
  if (altBounds) {
    mapRef.value?.applyAlternative(altBounds.lo, altBounds.hi, alt.coords)
  } else if (!altRouteCoords.value.length) {
    // Pas de tracé : la variante en devient un, avec le sport et le profil de la dialogue.
    routeStore.setSport(altSport.value)
    routeStore.profile.value = altProfile.value
    mapRef.value?.applyAlternative(0, 0, alt.coords)
    const lngs = alt.coords.map((c) => c[0]), lats = alt.coords.map((c) => c[1])
    mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 60, duration: 600 })
  }
  cancelAlternatives()
}

function cancelAlternatives() {
  showAlternativesDialog.value = false
  altPicking.value = true
  resetAlternativesSearch()
  altStart.value = null
  altEnd.value = null
  altCurrentCoords.value = []
  altBounds = null
  altBoundsRef.value = null
}

function resetAlternativesSearch() {
  altToken++
  alternatives.value = []
  alternativesError.value = null
  alternativesWidenNote.value = null
  alternativesLoading.value = false
  alternativesWidening.value = false
  altBlockCoords.value = []
  altFound = []
  altEndpoints = null
  altWidenStep.value = 0
}

// Les points visés changent (annulation au clavier…) → les bornes ne valent plus rien.
watch(() => routeStore.waypoints.value, () => { if (showAlternativesDialog.value) cancelAlternatives() })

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
  if (!routeStore.waypoints.value.length) return
  if (!window.confirm(t('routes.clear_confirm'))) return
  routeStore.waypoints.value = []
  mapRef.value?.refreshWaypointMarkers()
  recomputeRoute()
}

// ─── Stats events ─────────────────────────────────────────────────────────────

function onSelectClimb(climb: any) {
  selectionStore.selectionRange.value = { startKm: climb.startKm, endKm: climb.endKm }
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

// ─── Export image ─────────────────────────────────────────────────────────────

const CLIMB_CAT_COLORS: Record<string, string> = {
  HC: '#111827', '1': '#b91c1c', '2': '#ea580c', '3': '#ca8a04', '4': '#16a34a',
}

// Web Mercator normalisé [0,1] — sert à dimensionner l'image pour qu'elle contienne
// tout l'itinéraire au zoom voulu.
function mercX(lng: number) { return (lng + 180) / 360 }
function mercY(lat: number) {
  const s = Math.sin((lat * Math.PI) / 180)
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
}

interface ExportDims { cssW: number; cssH: number; tileZoom: number; pad: number }

// Calcule les dimensions du canvas pour rendre l'itinéraire aux plus petites tuiles
// (maxzoom) de la source, plafonné à EXPORT_MAX_DIM. Si l'itinéraire est trop étendu
// pour tenir au maxzoom, le zoom réellement atteint est réduit en conséquence.
function computeExportDims(styleId: string, maxDim: number = EXPORT_MAX_DIM): ExportDims | null {
  const geom = routeStore.geometry.value
  if (!geom.length) return null
  const info = exportTileInfoFor(styleId)
  // transform.zoom qui charge les tuiles de niveau `maxzoom` : maxzoom - log2(512/tileSize).
  const offset = Math.log2(512 / info.tileSize)
  let z = info.maxzoom - offset

  const xs = geom.map((c) => mercX(c[0]))
  const ys = geom.map((c) => mercY(c[1]))
  const dx = Math.max(...xs) - Math.min(...xs)
  const dy = Math.max(...ys) - Math.min(...ys)

  const spanAt = (zoom: number) => {
    const world = 512 * 2 ** zoom
    return { w: dx * world, h: dy * world }
  }

  let { w: pxW, h: pxH } = spanAt(z)
  let maxSpan = Math.max(pxW, pxH)
  if (maxSpan + 2 * EXPORT_PAD > maxDim) {
    const k = (maxDim - 2 * EXPORT_PAD) / maxSpan
    z += Math.log2(k)
    ;({ w: pxW, h: pxH } = spanAt(z))
    maxSpan = Math.max(pxW, pxH)
  }
  // Marge dynamique : agrandit le cadre des petits itinéraires sans gonfler le détail.
  let pad = EXPORT_PAD
  if (maxSpan + 2 * pad < EXPORT_MIN_CONTENT) pad = (EXPORT_MIN_CONTENT - maxSpan) / 2

  const tileZoom = Math.min(info.maxzoom, Math.floor(z + offset))
  return { cssW: Math.round(pxW + 2 * pad), cssH: Math.round(pxH + 2 * pad), tileZoom, pad: Math.round(pad) }
}

// Estimation affichée dans la modale (carte seule, hors titre/stats/profil), tenant
// compte du curseur de résolution.
const exportEstimate = computed<ExportDims | null>(() => {
  void routeStore.geometry.value // dépendance réactive
  if (!exportStyleId.value) return null
  return computeExportDims(exportStyleId.value, EXPORT_MAX_DIM * (exportResolutionPct.value / 100))
})

function openExportDialog() {
  exportStyleId.value = state.mapStyleId
  exportShowGrade.value = state.colorMode === 'grade'
  exportShowClimbs.value = state.showClimbs
  exportResolutionPct.value = 100
  showExportDialog.value = true
}

async function applyStyleForExport(styleId: string) {
  const mapInst = mapRef.value?.getMapInstance()
  if (!mapInst || styleId === state.mapStyleId) return
  state.mapStyleId = styleId
  mapInst.setStyle(mapStyleFor(styleId) as any, { diff: false })
  await new Promise<void>((resolve) => {
    mapInst.once('style.load', () => {
      mapRef.value?.updateRouteLayer()
      mapRef.value?.updateSelectionLayer()
      resolve()
    })
  })
}

function drawClimbMarkersOnCanvas(ctx: CanvasRenderingContext2D, mapOffsetY: number, pscale: number, s: number) {
  const mapInst = mapRef.value?.getMapInstance()
  if (!mapInst) return
  routeStore.detectedClimbs.value.forEach((climb) => {
    const pt = routeStore.geometry.value[climb.startIdx]
    if (!pt) return
    const sp = mapInst.project([pt[0], pt[1]])
    const cx = sp.x * pscale, cy = sp.y * pscale + mapOffsetY
    const color = CLIMB_CAT_COLORS[climb.category] ?? '#6c757d'
    const r = 13 * s
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2)
    ctx.fillStyle = color; ctx.fill()
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2 * s; ctx.stroke()
    ctx.fillStyle = '#ffffff'
    ctx.font = `bold ${Math.round(11 * s)}px system-ui,sans-serif`
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(climb.category ?? 'NC', cx, cy)
    const lengthStr = climb.lengthM >= 1000 ? `${(climb.lengthM / 1000).toFixed(1)} km` : `${Math.round(climb.lengthM)} m`
    const line1 = `${climb.avgGrade.toFixed(1)}%  ·  ${lengthStr}`
    const line2 = `+${Math.round(climb.gain)} m D+`
    const fs = Math.round(9.5 * s)
    ctx.font = `${fs}px system-ui,sans-serif`
    const tw = Math.max(ctx.measureText(line1).width, ctx.measureText(line2).width)
    const tPad = 7 * s, tW = tw + tPad * 2, lineH = fs + 4 * s, tH = lineH * 2 + tPad * 1.5
    const tX = cx - tW / 2, tY = cy - r - tH - 5 * s
    ctx.fillStyle = 'rgba(17,24,39,0.88)'
    ctx.beginPath(); ctx.roundRect(tX, tY, tW, tH, 4 * s); ctx.fill()
    ctx.fillStyle = '#ffffff'; ctx.textAlign = 'center'; ctx.textBaseline = 'top'
    ctx.font = `${fs}px system-ui,sans-serif`; ctx.fillText(line1, cx, tY + tPad)
    ctx.font = `${Math.round(fs * 0.88)}px system-ui,sans-serif`
    ctx.fillStyle = 'rgba(255,255,255,0.72)'; ctx.fillText(line2, cx, tY + tPad + lineH)
  })
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
}

function drawTitleOnCanvas(ctx: CanvasRenderingContext2D, h: number, s: number) {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, ctx.canvas.width, h)
  ctx.fillStyle = '#111827'
  ctx.font = `bold ${Math.round(22 * s)}px system-ui,sans-serif`
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
  ctx.fillText((routeStore.name.value ?? '').trim() || 'Itinéraire', Math.round(20 * s), h / 2)
  ctx.textBaseline = 'alphabetic'
}

function drawStatsOnCanvas(ctx: CanvasRenderingContext2D, offsetY: number, h: number, s: number) {
  const distM = routeStore.distanceM.value
  const speed = routeStore.avgSpeedKmh.value
  const items = [
    {
      value: distM >= 1000 ? `${(distM / 1000).toFixed(1)} km` : `${Math.round(distM)} m`,
      sub: t('routes.export_stat_distance'),
    },
    {
      value: `+${Math.round(routeStore.elevGainM.value)} m`,
      sub: t('routes.export_stat_gain'),
    },
    {
      value: formatDuration(routeStore.estimatedSeconds.value),
      sub: `${t('routes.export_stat_duration')} · ${speed} km/h`,
    },
  ]
  const W = ctx.canvas.width
  ctx.fillStyle = '#f9fafb'; ctx.fillRect(0, offsetY, W, h)

  const valueFs = Math.round(26 * s)
  const subFs = Math.round(13 * s)
  const gap = Math.round(8 * s)
  const blockH = valueFs + gap + subFs
  const top = offsetY + (h - blockH) / 2
  const cellW = W / items.length

  ctx.textAlign = 'center'
  items.forEach((item, i) => {
    const cx = cellW * i + cellW / 2
    // séparateur vertical entre les colonnes
    if (i > 0) {
      ctx.strokeStyle = 'rgba(0,0,0,0.08)'; ctx.lineWidth = Math.max(1, s)
      ctx.beginPath(); ctx.moveTo(cellW * i, offsetY + h * 0.2); ctx.lineTo(cellW * i, offsetY + h * 0.8); ctx.stroke()
    }
    ctx.textBaseline = 'top'
    ctx.fillStyle = '#111827'
    ctx.font = `bold ${valueFs}px system-ui,sans-serif`
    ctx.fillText(item.value, cx, top)
    ctx.fillStyle = '#6b7280'
    ctx.font = `${subFs}px system-ui,sans-serif`
    ctx.fillText(item.sub, cx, top + valueFs + gap)
  })
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'
}

async function exportImage() {
  const mapInst = mapRef.value?.getMapInstance()
  if (!mapInst || !routeStore.geometry.value.length) return
  const dims = computeExportDims(exportStyleId.value, EXPORT_MAX_DIM * (exportResolutionPct.value / 100))
  if (!dims) return
  exporting.value = true
  showExportDialog.value = false
  const savedStyleId = state.mapStyleId
  const savedColorMode = state.colorMode
  const savedShowClimbs = state.showClimbs
  const savedPixelRatio = mapInst.getPixelRatio()
  const dpr = window.devicePixelRatio || 1

  // On agrandit temporairement le conteneur de carte (hors écran) à la taille requise pour
  // afficher tout l'itinéraire au maxzoom, puis on capture au ratio 1:1. C'est le zoom de la
  // carte — et non le pixelRatio — qui détermine le niveau de tuiles chargé par MapLibre.
  const container = mapInst.getContainer()
  const savedContainerCss = container.style.cssText
  const savedHtmlOverflow = document.documentElement.style.overflow

  try {
    await applyStyleForExport(exportStyleId.value)
    // Le soleil / ombre n'a pas d'interrupteur dans la modale : on garde ce qui est affiché.
    const targetColorMode = exportShowGrade.value ? 'grade' : (savedColorMode === 'sun' || savedColorMode === 'wind' ? savedColorMode : 'none')
    if (state.colorMode !== targetColorMode) { state.colorMode = targetColorMode; mapRef.value?.applyColorMode() }

    document.documentElement.style.overflow = 'hidden'
    container.style.position = 'fixed'
    container.style.top = '0'
    container.style.left = '0'
    container.style.width = `${dims.cssW}px`
    container.style.height = `${dims.cssH}px`
    container.style.zIndex = '-1'
    container.style.visibility = 'hidden'
    mapInst.setPixelRatio(1)
    mapInst.resize()

    const lngs = routeStore.geometry.value.map((c) => c[0])
    const lats = routeStore.geometry.value.map((c) => c[1])
    mapInst.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: dims.pad, duration: 0 })
    await new Promise<void>((resolve) => mapInst.once('idle', resolve))

    const mapCanvas = mapInst.getCanvas()
    const outW = mapCanvas.width
    const mapOutH = mapCanvas.height
    // Échelle visuelle des surcouches (titre, stats, marqueurs, tracé) relative à une largeur
    // de référence fixe — donc identique sur mobile et PC pour une même résolution de sortie.
    const s = outW / EXPORT_REF_WIDTH

    // Élargit le tracé proportionnellement à la résolution (sinon quasi invisible sur une
    // grande image), puis attend le re-rendu avant la capture.
    mapRef.value?.setRouteLineScale(s)
    // Sur une image figée, le flux animé du sens de parcours ne dit plus rien : on repasse
    // aux flèches (et la carte cesse de se repeindre, donc la capture est déterministe).
    mapRef.value?.setDirectionStatic(true)
    await new Promise<void>((resolve) => mapInst.once('idle', resolve))
    // Ratio réel des pixels du canvas (CSS → buffer) : sert à projeter les cols exactement
    // là où ils sont rendus, quel que soit le pixelRatio effectif de MapLibre.
    const pscale = mapCanvas.width / (mapCanvas.clientWidth || dims.cssW)
    const chartOutH = exportShowChart.value ? Math.round(mapOutH * 0.40) : 0
    const titleH = Math.round(58 * s)
    const statsH = exportShowStats.value ? Math.round(104 * s) : 0
    const out = document.createElement('canvas')
    out.width = outW; out.height = titleH + mapOutH + chartOutH + statsH
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, out.width, out.height)

    // Monte et rend un chart dédié hors écran (profil complet, identique sur mobile et PC).
    if (exportShowChart.value) {
      exportChartMounted.value = true
      await nextTick()
      await exportChartRef.value?.render()
    }
    const chartInst = exportShowChart.value ? exportChartRef.value?.getChartInstance() : null
    if (chartInst) {
      const o = chartInst.options as any
      const fs = (base: number) => ({ size: Math.round((base * s) / dpr) })
      o.scales.x.ticks.font = fs(11); o.scales.y.ticks.font = fs(11)
      o.scales.x.title.font = fs(10); o.scales.y.title.font = fs(10)
      chartInst.update('none')
      chartInst.resize(outW / dpr, chartOutH / dpr)
      await nextTick()
    }

    const mapOffsetY = titleH + statsH
    drawTitleOnCanvas(ctx, titleH, s)
    if (exportShowStats.value) drawStatsOnCanvas(ctx, titleH, statsH, s)
    ctx.drawImage(mapCanvas, 0, mapOffsetY, outW, mapOutH)
    if (exportShowClimbs.value) drawClimbMarkersOnCanvas(ctx, mapOffsetY, pscale, s)
    if (chartInst) {
      const chartEl = exportChartRef.value?.getChartEl()
      if (chartEl) ctx.drawImage(chartEl, 0, mapOffsetY + mapOutH, outW, chartOutH)
    }

    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
    if (blob) {
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.download = `${(routeStore.name.value ?? 'itineraire').trim() || 'itineraire'}.png`
      link.href = url
      link.click()
      URL.revokeObjectURL(url)
    }
  } finally {
    container.style.cssText = savedContainerCss
    document.documentElement.style.overflow = savedHtmlOverflow
    mapRef.value?.setRouteLineScale(1)
    mapRef.value?.setDirectionStatic(false)
    mapInst.setPixelRatio(savedPixelRatio)
    mapInst.resize()
    // Démonte le chart d'export (Vue détruit l'instance Chart.js via onBeforeUnmount).
    exportChartRef.value?.destroy()
    exportChartMounted.value = false
    await applyStyleForExport(savedStyleId)
    if (state.colorMode !== savedColorMode) { state.colorMode = savedColorMode; mapRef.value?.applyColorMode() }
    if (state.showClimbs !== savedShowClimbs) { state.showClimbs = savedShowClimbs; mapRef.value?.installClimbMarkers() }
    exporting.value = false
  }
}

// ─── Resize handles ───────────────────────────────────────────────────────────

function startResize(e: MouseEvent) {
  resizing = true; resizeStartY = e.clientY; resizeStartFlex = mapFlex.value
  document.addEventListener('mousemove', onResize); document.addEventListener('mouseup', stopResize)
  e.preventDefault()
}
function onResize(e: MouseEvent) {
  if (!resizing || !rightColEl.value) return
  const colH = (rightColEl.value as HTMLElement).getBoundingClientRect().height
  if (colH === 0) return
  const delta = (e.clientY - resizeStartY) / colH
  mapFlex.value = Math.max(0.2, Math.min(0.8, resizeStartFlex + delta))
}
function stopResize() {
  resizing = false
  document.removeEventListener('mousemove', onResize); document.removeEventListener('mouseup', stopResize)
  mapRef.value?.resize(); chartRef.value?.resize()
}
function startResizeH(e: MouseEvent) {
  resizingH = true; resizeStartX = e.clientX; resizeStartWidth = sidebarWidth.value
  document.addEventListener('mousemove', onResizeH); document.addEventListener('mouseup', stopResizeH)
  e.preventDefault()
}
function onResizeH(e: MouseEvent) {
  if (!resizingH) return
  sidebarWidth.value = Math.max(130, Math.min(500, resizeStartWidth + (e.clientX - resizeStartX)))
}
function stopResizeH() {
  resizingH = false
  document.removeEventListener('mousemove', onResizeH); document.removeEventListener('mouseup', stopResizeH)
  mapRef.value?.resize(); chartRef.value?.resize()
}

// ─── Mobile sheet ─────────────────────────────────────────────────────────────

// La bande de pastilles sous la poignée sert aussi à redimensionner : c'est la première
// chose que le pouce rencontre, et la poignée seule est étroite. Les éléments interactifs
// qu'elle contient (saisie de la vitesse) gardent la main, sinon ils deviendraient
// inutilisables. Le reste du panneau — le graphe — garde ses propres gestes.
function onSheetBodyTouchStart(ev: TouchEvent) {
  const el = ev.target as HTMLElement | null
  if (!el?.closest('.mobile-chart-stats')) return
  if (el.closest('input, button, select, textarea, a')) return
  onSheetHandleTouchStart(ev)
}

function onSheetHandleTouchStart(ev: TouchEvent) {
  if (ev.touches.length !== 1) return
  const startY = ev.touches[0].clientY; const startH = mobileSheetHeight.value
  // Hauteur voulue par le doigt, avant écrêtage : c'est le dépassement sous le minimum
  // qui referme le panneau. Comparer la hauteur écrêtée fermerait sur simple appui dès
  // que la hauteur par défaut frôle le minimum (écrans courts).
  let rawH = startH
  const onMove = (e: TouchEvent) => {
    if (e.touches.length !== 1) return
    rawH = startH + (startY - e.touches[0].clientY)
    mobileSheetHeight.value = Math.min(SHEET_HEIGHT_MAX, Math.max(SHEET_HEIGHT_MIN, rawH))
    chartRef.value?.resize()
  }
  const onEnd = () => {
    window.removeEventListener('touchmove', onMove); window.removeEventListener('touchend', onEnd)
    if (rawH < SHEET_HEIGHT_MIN - 40) mobileSheetOpen.value = false
    chartRef.value?.resize()
  }
  window.addEventListener('touchmove', onMove, { passive: true }); window.addEventListener('touchend', onEnd)
}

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
watch([routeStore.waypoints, routeStore.acceptedUturns, routeStore.name, routeStore.sport, routeStore.profile], () => {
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
  if (shareCopiedTimer) clearTimeout(shareCopiedTimer)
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
          <button v-if="!readOnly" type="button" class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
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
              <!-- Type d'itinéraire (sport + profil de routage), réservé à l'édition. -->
              <template v-if="!readOnly">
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
    <div class="route-builder-main">

      <!-- Stats sidebar -->
      <RouteBuilderStats
        v-show="state.showStatsSidebar"
        :sidebar-width="sidebarWidth"
        @select-climb="onSelectClimb"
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

<style scoped>
.season-label { min-width: 3.5rem; }
/* ─── Page layout ─────────────────────────────────────────────────────────── */
.route-builder-page {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  /* Hauteur = viewport moins la navbar réelle (--rb-navbar-h, mesurée en JS) : un
     4rem figé faisait déborder la page de 3rem quand la navbar wrappe sur deux lignes
     (contrôles du bas coupés). Fallback 4rem avant la première mesure. */
  height: calc(100vh - var(--rb-navbar-h, 4rem));
  height: calc(100dvh - var(--rb-navbar-h, 4rem));
  padding: 0.5rem 0.75rem 0;
  gap: 0.5rem;
  overflow: hidden;
}
@media (max-width: 767px), (max-height: 500px) {
  .route-builder-page {
    padding: 0;
    gap: 0;
    /* La navbar mobile est plus basse que le `padding-top: 4rem` réservé sur le
       body : on remonte la page de l'écart mesuré (--rb-navbar-h, posé en JS) pour
       que la carte affleure sous la navbar, et on ajuste la hauteur en conséquence.
       En mode PWA standalone, --rb-available-h est posé par JS depuis
       window.visualViewport.height (hauteur réellement visible, hors barre maison
       et barre de geste Android) ; en navigateur classique, 100dvh s'applique. */
    margin-top: calc(var(--rb-navbar-h, 4rem) - 4rem);
    height: calc(var(--rb-available-h, 100dvh) - var(--rb-navbar-h, 4rem));
  }
  /* La poignée de redimensionnement du panneau stats n'a pas lieu d'être quand le
     panneau est masqué (mobile / paysage) : sinon elle laisse une colonne de 8px. */
  .resize-handle-h { display: none !important; }
}
@media (max-height: 500px) {
  .route-builder-header-card,
  .route-stats-sidebar { display: none !important; }
}

.route-builder-main {
  display: flex;
  align-items: stretch;
  gap: 0.75rem;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
@media (max-width: 767px) {
  .route-builder-main { gap: 0; }
  :deep(.route-stats-sidebar) { display: none !important; }
}

.route-builder-right {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.route-builder-map-wrap {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  position: relative;
}

.route-builder-chart-wrap {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

/* ─── Resize handles ──────────────────────────────────────────────────────── */
.resize-handle {
  flex: 0 0 8px;
  cursor: ns-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  user-select: none;
}
.resize-handle::after {
  content: '';
  display: block;
  width: 48px;
  height: 4px;
  border-radius: 2px;
  background: #d1d5db;
  transition: background 0.15s;
}
.resize-handle:hover::after { background: #9ca3af; }

.resize-handle-h {
  flex: 0 0 8px;
  cursor: ew-resize;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  user-select: none;
}
.resize-handle-h::after {
  content: '';
  display: block;
  width: 4px;
  height: 48px;
  border-radius: 2px;
  background: #d1d5db;
  transition: background 0.15s;
}
.resize-handle-h:hover::after { background: #9ca3af; }

/* ─── Header ──────────────────────────────────────────────────────────────── */
.route-name-input { min-width: 0; font-weight: 600; }

/* Rappel du type d'activité, collé au début du nom. */
.route-sport-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.9rem;
  height: 1.9rem;
  border-radius: 0.4rem;
  background: rgba(13, 110, 253, 0.1);
  color: var(--bs-primary);
}

/* Le menu d'actions loge les contrôles de type d'itinéraire : il lui faut de la
   largeur, sinon les libellés de sport et de profil sont à l'étroit. Il loge aussi
   les bascules de POI (une entrée par catégorie) : sur un écran bas, il dépasserait
   la fenêtre — d'où la hauteur plafonnée et le défilement interne.
   Le plafond exact est posé en JS à l'ouverture (sizeActionsMenu), à partir de la
   position réelle du bouton ; la valeur ci-dessous n'est qu'un repli, volontairement
   prudent — la place perdue sous le bandeau du créateur y est déduite en dur. */

.route-actions-menu {
  min-width: 16rem;
  max-height: calc(100dvh - var(--rb-navbar-h, 4rem) - 4rem);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.route-actions-menu .profile-desc { white-space: normal; }

/* ─── Saved toast ─────────────────────────────────────────────────────────── */
.saved-toast {
  position: fixed;
  /* Sous la navbar réelle (--rb-navbar-h, mesurée en JS) : un offset fixe passerait
     dessous quand la navbar wrappe sur deux lignes avec beaucoup de menus. */
  top: calc(var(--rb-navbar-h, 4rem) + 0.5rem);
  left: 50%;
  transform: translateX(-50%);
  z-index: 1060;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.5rem 1rem;
  border-radius: 2rem;
  background: #198754;
  color: #fff;
  font-weight: 600;
  font-size: 0.9rem;
  box-shadow: 0 4px 16px rgba(0,0,0,0.2);
  pointer-events: none;
}
.saved-toast-enter-active, .saved-toast-leave-active { transition: opacity 0.25s, transform 0.25s; }
.saved-toast-enter-from, .saved-toast-leave-to { opacity: 0; transform: translate(-50%, -0.5rem); }

/* ─── Mobile sheet ────────────────────────────────────────────────────────── */
.mobile-sheet {
  position: fixed;
  inset: 0;
  z-index: 1040;
  display: flex;
  align-items: flex-end;
  background: rgba(0,0,0,0.25);
}
.mobile-sheet-panel {
  width: 100%;
  background: var(--bs-body-bg);
  border-radius: 1rem 1rem 0 0;
  box-shadow: 0 -4px 24px rgba(0,0,0,0.18);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.mobile-sheet-handle {
  display: flex;
  justify-content: center;
  padding: 0.65rem;
  flex-shrink: 0;
  cursor: ns-resize;
  touch-action: none;
}
.mobile-sheet-grip {
  width: 40px;
  height: 4px;
  border-radius: 2px;
  background: #d1d5db;
  display: block;
}
/* La bande de pastilles prolonge la poignée : on lui prend le geste vertical, en lui
   laissant le geste horizontal — elle défile quand les pastilles débordent. */
.mobile-sheet-body :deep(.mobile-chart-stats) {
  touch-action: pan-x;
}
.mobile-sheet-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}
.mobile-sheet-enter-active, .mobile-sheet-leave-active { transition: opacity 0.2s; }
.mobile-sheet-enter-from, .mobile-sheet-leave-to { opacity: 0; }

/* ─── Export dialog ────────────────────────────────────────────────────────── */
.modal-backdrop-custom {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.5);
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
}
.modal-dialog-custom {
  background: var(--bs-body-bg);
  border-radius: 0.75rem;
  width: min(440px, 96vw);
  overflow: hidden;
}
.modal-header-custom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 1rem 1.25rem 0.75rem;
  border-bottom: 1px solid var(--bs-border-color);
}
.modal-body-custom { padding: 1.25rem; }

/* Modale des actions (téléphone) : entrées empilées en pleine largeur, cibles tactiles.
   Avec les bascules de POI la liste dépasse l'écran ; le dialogue étant en
   overflow:hidden, c'est au corps de défiler (sinon le bas serait simplement coupé). */
.actions-modal-body {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  max-height: calc(100dvh - 9rem);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.actions-modal-group {
  margin: 0.5rem 0 0.15rem;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--bs-secondary-color);
}
.actions-modal-group:first-child { margin-top: 0; }
.actions-modal-item {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  width: 100%;
  padding: 0.7rem 0.75rem;
  border: none;
  border-radius: 0.5rem;
  background: transparent;
  color: var(--bs-body-color);
  font-size: 0.95rem;
  text-align: left;
  text-decoration: none;
}
.actions-modal-item:hover:not(:disabled),
.actions-modal-item:active:not(:disabled) { background: var(--bs-secondary-bg); }
.actions-modal-item:disabled { opacity: 0.5; }
.actions-modal-item > i { width: 1.25rem; text-align: center; }

.modal-enter-active, .modal-leave-active { transition: opacity 0.15s; }
.modal-enter-from, .modal-leave-to { opacity: 0; }

/* ─── Alertes en surimpression de la carte ────────────────────────────────── */
/* Colonne calée sous la rangée de contrôles du haut (contrôles droite : top 56px) et
   entre les deux colonnes de boutons (34px de large + 10px de marge de chaque côté). */
/* Colonne calée à DROITE, sous la rangée de contrôles du haut. Le décalage de 54px la
   laisse passer à gauche de la colonne de boutons de droite (34px de large + 10px de
   marge), qui commence elle aussi à 56px. */
.map-notices {
  position: absolute;
  top: 56px;
  right: 54px;
  width: min(400px, calc(100% - 64px));
  /* Au-dessus de TOUT ce que porte la carte, `.wp-tooltip` (z-index 20) compris : une bulle
     ouverte près du bord recouvrirait sinon l'alerte. */
  z-index: 25;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  align-items: stretch;
  max-height: calc(100% - 76px);
  overflow-y: auto;
  pointer-events: none;
}
.map-notice {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.6rem 0.75rem;
  border: 1px solid;
  border-radius: 0.5rem;
  font-size: 0.875rem;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18);
}
.map-notice--warning {
  background: var(--bs-warning-bg-subtle);
  border-color: #ffe08a;
  color: var(--bs-warning-text-emphasis);
}
.map-notice--danger {
  background: var(--bs-danger-bg-subtle);
  border-color: #fca5a5;
  color: #7f1d1d;
}
/* Panneau des demi-tours assumés, sans crochet actif : rappel neutre, pas une alerte. */
.map-notice--muted {
  background: var(--bs-secondary-bg);
  border-color: var(--bs-border-color);
  color: var(--bs-body-color);
}
.map-notice-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.map-notice-body {
  margin: 0;
  font-size: 0.8rem;
  opacity: 0.85;
}
.map-notice-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.map-notice-chip {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.25rem 0.6rem;
  border: 1px solid currentColor;
  border-radius: 999px;
  background: rgba(var(--bs-body-bg-rgb), 0.7);
  color: inherit;
  font-size: 0.8rem;
  cursor: pointer;
  transition: background 0.12s;
}
.map-notice-chip:hover { background: var(--bs-body-bg); }
/* Puce d'action icône seule (coche « ok ici » / croix « demi-tour ko ») : carrée,
   sans le padding horizontal d'une puce à texte. */
.map-notice-chip--icon {
  gap: 0;
  padding: 0.25rem 0.45rem;
}
/* Puce déjà cadrée : l'utilisateur est allé voir ce point, on le distingue de ceux
   qu'il reste à inspecter quand il rouvre l'alerte. */
.map-notice-chip.is-visited {
  background: var(--bs-success-bg-subtle);
  border-color: #a3cfbb;
  color: var(--bs-success-text-emphasis);
}
.map-notice-chip.is-visited:hover { background: #c5e1d3; }
/* Action groupée « tout ramener sur le tracé » : puce pleine pour la détacher des puces
   de cadrage point par point qui la suivent. Toujours dans l'alerte --warning (ambre). */
.map-notice-chip--action {
  background: #664d03;
  border-color: #664d03;
  color: #fff8e6;
  font-weight: 600;
}
.map-notice-chip--action:hover { background: #7a5c04; }
/* Puce « demi-tour normal ici » : soudée à sa puce de point en un seul groupe segmenté
   (coins internes carrés, bordure mitoyenne fusionnée), teinte d'acceptation pour se
   distinguer de la puce d'anomalie rouge. */
.map-notice-chip-pair { display: flex; }
.map-notice-chip-pair > .map-notice-chip:not(:only-child):first-child {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.map-notice-chip-pair > .map-notice-chip:not(:only-child):last-child {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  margin-left: -1px;
}
.map-notice-chip-pair > .map-notice-chip:hover { position: relative; z-index: 1; }
.map-notice-chip--uturn {
  background: var(--bs-success-bg-subtle);
  border-color: #a3cfbb;
  color: var(--bs-success-text-emphasis);
}
.map-notice-chip--uturn:hover { background: #b9dcc9; }
/* Demi-tour assumé : puce cochée en gris (le verdict tient), doublée d'une puce rouge
   « demi-tour ko » qui le renvoie dans les crochets actifs. */
.map-notice-chip.is-accepted {
  background: var(--bs-secondary-bg);
  border-color: var(--bs-border-color);
  color: var(--bs-secondary-color);
}
.map-notice-chip.is-accepted:hover { background: var(--bs-secondary-bg); }
.map-notice-chip--reflag {
  background: #dc2626;
  border-color: #dc2626;
  color: #fff;
}
.map-notice-chip--reflag:hover { background: #b91c1c; }
/* Lien « tout revérifier » dans l'en-tête du panneau : discret, aligné sur le texte. */
.map-notice-recheck {
  border: 0;
  background: none;
  padding: 0.15rem 0.3rem;
  color: inherit;
  font-size: 0.78rem;
  text-decoration: underline;
  cursor: pointer;
  opacity: 0.8;
}
.map-notice-recheck:hover { opacity: 1; }
.map-notice-actions {
  pointer-events: auto;
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
.btn-close-sm { --bs-btn-close-focus-shadow: none; padding: 0.25rem; background-size: 0.65em; }
.map-notice-help {
  border: 0;
  background: none;
  padding: 0.15rem;
  line-height: 1;
  color: inherit;
  opacity: 0.65;
  cursor: pointer;
  transition: opacity 0.12s;
}
.map-notice-help:hover,
.map-notice-help.is-open { opacity: 1; }

/* Pastille de réouverture : discrète (elle vit en permanence sur la carte tant que
   l'alerte n'est pas corrigée) mais assez colorée pour rester repérable. */
.map-notice-pill {
  pointer-events: auto;
  align-self: flex-end;   /* la pastille reste compacte dans une pile désormais étirée */
  display: flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.3rem 0.7rem;
  border: 1px solid #fca5a5;
  border-radius: 999px;
  background: var(--bs-danger-bg-subtle);
  color: #7f1d1d;
  font-size: 0.8rem;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  transition: background 0.12s;
}
.map-notice-pill:hover { background: var(--bs-danger-bg-subtle); }
/* Pastille qui ne cache qu'un rappel de demi-tours assumés : gris neutre, pas le rouge
   d'une alerte à corriger. */
.map-notice-pill--muted {
  border-color: var(--bs-border-color);
  background: var(--bs-secondary-bg);
  color: var(--bs-body-color);
}
.map-notice-pill--muted:hover { background: var(--bs-secondary-bg); }
/* Pastille « demi-tour ok ici » : teinte d'acceptation (comme la puce --uturn de l'alerte),
   pas le rouge d'un rappel d'anomalie. */
.map-notice-pill--uturn {
  border-color: #a3cfbb;
  background: var(--bs-success-bg-subtle);
  color: var(--bs-success-text-emphasis);
}
.map-notice-pill--uturn:hover { background: #b9dcc9; }

.map-notice-enter-active,
.map-notice-leave-active { transition: opacity 0.15s ease, transform 0.15s ease; }
.map-notice-enter-from,
.map-notice-leave-to { opacity: 0; transform: translateY(-6px); }
.map-notice-leave-active { position: absolute; }

/* Sur téléphone, les alertes se rangent sous les menus « Carte / Affichage / Mode »
   (3 boutons btn-sm à partir de 10px ≈ 120px de haut) au lieu de barrer toute la largeur
   au ras du haut. Cartes bornées, tout calé à gauche — « Enregistrer quand même »
   compris. */
@media (max-width: 767px), (max-height: 500px) {
  .map-notices {
    left: 10px;
    right: 10px;
    top: 130px;
    width: auto;
    max-height: calc(100% - 150px);
    align-items: flex-start;
  }
  .map-notices > .map-notice { width: min(17rem, 100%); }
  .map-notices .map-notice-pill,
  .map-notices > .map-notice-actions { align-self: flex-start; }
}
</style>
