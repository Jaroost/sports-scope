<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount, useTemplateRef, nextTick } from 'vue'
import { t } from '../i18n'
import {
  mapStyleFor, ROUTE_LINE_LAYOUT, ROUTE_BORDER_PAINT,
  MAP_OVERLAYS, MAP_OVERLAY_GROUPS, overlaysInGroup,
  overlaySource, overlaySourceId, overlayLayers,
  mapStyleComboFor, combosOverlaysForStyle, styleCoverageGeoJSON, hasCoverageTable,
} from '../mapStyles'
import { RouteBuilderState } from '../pageState'
import MapStyleDropdown from './MapStyleDropdown.vue'
import { routeHistory } from '../stores/routeHistory'
import { routeStore, MAX_WAYPOINTS } from '../stores/routeStore'
import { persistDefaultMapStyle, persistAutoSwitch, persistOverlays, sportPreferences, mapStyleChain, userPreferences } from '../userPreferences'
import type { MapStyleId } from '../userPreferences'
import { selectionStore } from '../stores/selectionStore'
import { sunStore } from '../stores/sunStore'
import { windStore } from '../stores/windStore'
import { buildWindSegments, windPaintExpression, WIND_COLORS, WIND_STATES } from '../windExposure'
import { buildWeatherSegments, weatherPaintExpression, WEATHER_COLORS, WEATHER_STATES } from '../weatherExposure'
import { weatherStore } from '../stores/weatherStore'
import DepartureField from './DepartureField.vue'
import { exploredStore } from '../stores/exploredStore'
import { surfaceStore } from '../stores/surfaceStore'
import { closureStore } from '../stores/closureStore'
import { heatmapStore, HEATMAP_MIN_ZOOM } from '../stores/heatmapStore'
import { buildSurfaceSegments, surfacePaintExpression, SURFACES, SURFACE_COLORS, buildWaySegments, wayPaintExpression, WAY_TYPES, WAY_COLORS } from '../surfaces'
import { buildSunSegments, sunPaintExpression, SUN_COLORS, SUN_STATES } from '../sunExposure'
import { placesStore } from '../stores/placesStore'
import type { Place } from '../stores/placesStore'
import { savedPoisStore } from '../stores/savedPoisStore'
import type { SavedPoi } from '../savedPois'
import { categoryForType, POI_CATEGORIES } from '../poiCategories'
import { MARKER_KINDS, markerMeta, markerKindLabel } from '../routeMarkers'
import type { MarkerKind } from '../routeMarkers'
import {
  GRADE_BUCKETS, haversine, buildGradedSegments, geomIdxForKm,
  bearingFromRoute, bearingAlongRoute, simplifyTrack, formatDistancePrecise,
  nearestGeomIndex, buildOffsetDisplayLine, displayClimbName,
  buildDistancesM, turnsFromVoiceHints,
} from '../routeHelpers'
import {
  streetViewUrl,
} from '../streetView'
import type { Climb, ClimbLocality, Coord, LngLat } from '../routeHelpers'
import { buildCoordPopupContent, attachLongPress } from '../mapCoordPopup'
import { avoidZones, avoidAvailable, loadAvoidZones, saveAvoidZones, newAvoidZone, zoneAt, circleRing } from '../avoidZones'
import { createScaledMarkerGroup, mergeOverlappingMarkers, MARKER_SCALE_VAR } from '../mapMarkerGroup'
import {
  escapeHtml, googleMapsUrl, osmEditUrl, osmUrl, popupHeaderHtml, popupLinkHtml, popupMapLinksHtml, popupOpeningHoursHtml,
} from '../placePopup'
import { followSwissPath, SwissPathError } from '../swissPaths'
import { turnIcon, turnLabel } from '../navHelpers'
import { useMapLocation } from '../composables/useMapLocation'
import { useMapRadar } from '../composables/useMapRadar'
import { usePlaceSearch, placeShortName, flyToPlace, reverseGeocode } from '../composables/usePlaceSearch'
import { useMapMeasure, MEASURE_SOURCE, MEASURE_LINE_LAYER } from '../composables/useMapMeasure'
import {
  assignWaypointGeomIndices, waypointPosForEdge, waypointPosForVertex, inheritsFree,
  insertionPasses,
} from '../routeInsert'
import type { PlaceResult } from '../composables/usePlaceSearch'
import { useDismissOnOutside } from '../composables/useDismissOnOutside'

const props = defineProps<{ state: RouteBuilderState }>()
const emit = defineEmits<{
  'waypoints-changed': []
  'select-place': [place: Place]
  'hover-place': [place: Place | null]
  'retry-places': []
  'toggle-chart': []
  'toggle-mobile-sheet': []
}>()

const mapEl = useTemplateRef('mapEl')

// Couleur (hors mode pente), opacité et épaisseur du tracé, réglables PAR SPORT dans le
// profil. L'opacité s'applique dans tous les modes ; la couleur ne sert qu'en mode uni
// (le mode pente garde son dégradé). L'épaisseur sert de base aux largeurs des couches
// du tracé : bordure, ligne, tronçons libres et sélection s'en déduisent pour rester
// proportionnés (cf. routeLineBaseWidths). Relus à chaque changement de sport, d'où des
// fonctions plutôt que des constantes.
function routePrefs() {
  return sportPreferences(routeStore.sport.value).route
}

// Icône FontAwesome du sport courant (même logique que la sidebar Stats).
function sportIcon() {
  const s = routeStore.sport.value
  return s === 'skitour' || s === 'nordic' ? 'fa-person-skiing-nordic' : s === 'snowshoe' ? 'fa-shoe-prints' : s === 'hiking' ? 'fa-person-hiking' : s === 'mtb' ? 'fa-mountain' : 'fa-bicycle'
}

let mapInstance: any = null
let _maplibregl: any = null
// Accès paresseux à la carte pour les groupes de marqueurs (créés avant elle).
const markerGroupDeps = { getMap: () => mapInstance, getMaplibre: () => _maplibregl }
const waypointMarkers: any[] = []
let hoverMarker: any = null
// Point d'insertion sous le curseur, projeté sur l'arête du tracé (pas snappé au sommet).
// Mémorisé au survol pour que le clic insère exactement sous le « + », et non sur le
// sommet de géométrie le plus proche (qui sautait « par grille » sur les tronçons droits).
let hoverInsert: { lng: number; lat: number; edgeIdx: number } | null = null
// « Ma position » (point bleu + disque d'incertitude) : voir useMapLocation.
const { locationVisible, locating, toggle: toggleLocation, reinstallLayers: reinstallLocation } =
  useMapLocation(markerGroupDeps)
// Radar de précipitations animé (frames RainViewer, comme l'appli compagnon) : voir useMapRadar.
const {
  radarVisible, radarLoading, playing: radarPlaying, frames: radarFrames, frameIndex: radarFrameIndex,
  currentFrame: radarFrame, offsetMinutes: radarOffset,
  toggle: toggleRadar, togglePlay: toggleRadarPlay, seek: seekRadar, reinstallLayers: reinstallRadar,
} = useMapRadar({ getMap: () => mapInstance })
const radarClock = computed(() =>
  radarFrame.value
    ? new Date(radarFrame.value.time * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '')
const radarCaption = computed(() =>
  radarOffset.value === 0
    ? t('routes.radar.now')
    : radarOffset.value > 0
      ? `+${radarOffset.value} min`
      : `${radarOffset.value} min`)
const hoverMarkerVisible = ref(false)
// Niveau de zoom affiché en bas à droite de la carte, suivi en continu pendant le geste.
const liveZoom = ref<number | null>(null)
let suppressNextMapClick = false
let suppressNextWpClick = false
let overClimbMarker = false
const divergentMarkers: any[] = []
let chartCrossMarker: any = null
let selectionMarkerA: any = null
let selectionMarkerB: any = null
let selectionMarkerAKm: number | null = null
let selectionMarkerBKm: number | null = null
let selectionMarkerDragging = false
const climbGroup = createScaledMarkerGroup(markerGroupDeps)
const turnAnomalyMarkers: any[] = []
const snapMarkers: any[] = []
const placeGroup = createScaledMarkerGroup(markerGroupDeps)
// Permet de retrouver l'élément DOM d'un POI à partir de ses coordonnées, pour
// surligner le bon marqueur au survol (depuis la carte ou la liste latérale).
const placeMarkerEls = new Map<string, HTMLElement>()
// ── POI sauvegardés (table `pois`, globaux à l'utilisateur) ──────────────────
// Marqueurs persistants distincts des POI Overpass : posés à la main ou épinglés,
// rendus en permanence (indépendamment d'une recherche Overpass). Badge étoile pour
// les distinguer ; clic → popup renommer/supprimer.
const savedPoiGroup = createScaledMarkerGroup(markerGroupDeps)
let savedPoiPopup: any = null
// Mode d'édition courant, piloté par le dropdown « Mode d'édition » (hors lecture
// seule) : 'route' modifie le tracé au clic, 'poi' pose un POI, 'marker' pose un
// repère, 'measure' mesure à vol d'oiseau. Par défaut on édite l'itinéraire.
type EditMode = 'route' | 'poi' | 'marker' | 'measure'
const editMode = ref<EditMode>('route')
// Dérivés conservés pour les gardes de clic/survol de la carte.
const placePoiMode = computed(() => editMode.value === 'poi')
const placeMarkerMode = computed(() => editMode.value === 'marker')
const measureMode = computed(() => editMode.value === 'measure')
// Dialogue de création d'un POI (nom + catégorie) ouvert au clic en mode « poser ».
const poiDialog = ref<{ lng: number; lat: number; name: string; category: string } | null>(null)
const POI_CATS = POI_CATEGORIES

// ── Repères d'itinéraire (départ / arrivée / parking) ────────────────────────
// Posés à la main et enregistrés avec l'itinéraire (routeStore.markers). Rendus en
// permanence, déplaçables, éditables via popup. Distincts des POI (cf. routeMarkers.ts).
const MARKER_KIND_LIST = MARKER_KINDS
const routeMarkerGroup = createScaledMarkerGroup(markerGroupDeps)
let routeMarkerPopup: any = null
// Dialogue de création d'un repère (type + libellé optionnel).
const markerDialog = ref<{ lng: number; lat: number; kind: MarkerKind; label: string } | null>(null)

// ── Mesure à vol d'oiseau ────────────────────────────────────────────────────
// Mode « règle » : chaque clic pose un point, et l'on affiche la distance directe
// (orthodromie) cumulée le long des segments posés. Purement éphémère — rien n'est
// enregistré avec l'itinéraire, et le tracé n'est jamais modifié. Tout le sous-système
// (points, poignées, glisser-déposer, ligne) vit dans useMapMeasure.
const {
  points: measurePoints, totalM: measureTotalM,
  addPoint: addMeasurePoint, undoPoint: undoMeasurePoint, clear: clearMeasure,
  onMapClick: onMeasureMapClick, updateLayer: updateMeasureLayer,
} = useMapMeasure({
  getMap: () => mapInstance,
  getMaplibre: () => _maplibregl,
  suppressNextMapClick: () => {
    // Le relâchement d'une poignée produit un clic sur la carte si le curseur l'a quittée.
    suppressNextMapClick = true
    setTimeout(() => { suppressNextMapClick = false }, 50)
  },
})

// Dropdown ouvert dans la toolbar de la carte, ou null. Un seul à la fois : ouvrir
// un dropdown (style de carte / « Affichage » / « Mode d'édition ») ferme l'autre.
// 'style' est piloté par MapStyleDropdown via v-model:open.
const openMenu = ref<'style' | 'display' | 'edit' | null>(null)
const EDIT_MODES: Array<{ mode: EditMode; icon: string; labelKey: string }> = [
  { mode: 'route',   icon: 'fa-route',            labelKey: 'routes.edit_mode_route' },
  { mode: 'poi',     icon: 'fa-map-location-dot', labelKey: 'routes.edit_mode_poi' },
  { mode: 'marker',  icon: 'fa-signs-post',       labelKey: 'routes.edit_mode_marker' },
  { mode: 'measure', icon: 'fa-ruler',            labelKey: 'routes.edit_mode_measure' },
]
const currentEditMode = computed(() => EDIT_MODES.find((m) => m.mode === editMode.value) ?? EDIT_MODES[0])
let hoveredPlaceEl: HTMLElement | null = null
let selectedPlaceEl: HTMLElement | null = null
let placePopup: any = null
// Popup informatif d'un point quelconque du tracé (lecture seule) : mêmes liens
// qu'un point d'itinéraire (coordonnées, Google Maps, Street View, Komoot).
let routePointPopup: any = null
// Popup d'un point quelconque de la carte (clic droit / appui long n'importe où) :
// coordonnées copiables, Google Maps, Street View. Voir mapCoordPopup.
let coordPopup: any = null
// Popup de désambiguïsation d'insertion : quand le point cliqué correspond à plusieurs
// passes du tracé (même endroit parcouru plusieurs fois), on demande sur laquelle insérer.
let insertChoicePopup: any = null
// Index (dans `cands`) de la passe actuellement mise en évidence par le bouton œil de la
// popup de choix, ou null. Sert à basculer (ré-appuyer sur le même œil l'éteint) et à
// nettoyer la mise en évidence à la fermeture de la popup.
let insertPreviewIdx: number | null = null
let detachLongPress: (() => void) | null = null
let waypointGeomIndices: number[] = []
let selectedWpIdx = -1

// Recherche de lieu : la logique (Nominatim, pays du profil, anti-rebond) vit dans
// usePlaceSearch, partagée avec la navigation. Ne restent ici que l'état d'affichage de la
// barre repliable et le recadrage de la carte, qui appartiennent au créateur.
const {
  searchQuery, searchResults, searchOpen, searching,
  clearSearch: resetSearch,
} = usePlaceSearch()
const searchExpanded = ref(false)
const searchInputEl = useTemplateRef('searchInputEl')

const TERRAIN_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'

// ─── Utils ────────────────────────────────────────────────────────────────────

function getInitialView(skip: boolean) {
  if (skip) return { center: [2.35, 48.85], zoom: 6 }
  try {
    const raw = localStorage.getItem('sportsScope.routeBuilderView')
    if (raw) {
      const v = JSON.parse(raw)
      if (Array.isArray(v.center) && v.center.length === 2 && typeof v.zoom === 'number') return v
    }
  } catch { /* ignore */ }
  return { center: [2.35, 46.6], zoom: 5 }
}

function saveMapView() {
  if (!mapInstance) return
  try {
    const c = mapInstance.getCenter()
    localStorage.setItem('sportsScope.routeBuilderView', JSON.stringify({ center: [c.lng, c.lat], zoom: mapInstance.getZoom() }))
  } catch { /* ignore */ }
}

function flagSvg(kind: 'start' | 'end') {
  if (kind === 'start') {
    return `<svg width="28" height="36" viewBox="0 0 28 36" xmlns="http://www.w3.org/2000/svg">
      <line x1="4" y1="2" x2="4" y2="34" stroke="#1f2937" stroke-width="2" stroke-linecap="round"/>
      <circle cx="4" cy="34" r="2.5" fill="#1f2937"/>
      <path d="M4 4 L24 4 L24 18 L4 18 Z" fill="#22c55e" stroke="#15803d" stroke-width="1"/>
    </svg>`
  }
  const cells = []
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      const x = 4 + col * 5, y = 4 + row * 5
      const dark = (row + col) % 2 === 0
      cells.push(`<rect x="${x}" y="${y}" width="5" height="5" fill="${dark ? '#ef4444' : '#ffffff'}"/>`)
    }
  }
  return `<svg width="28" height="36" viewBox="0 0 28 36" xmlns="http://www.w3.org/2000/svg">
    <line x1="4" y1="2" x2="4" y2="34" stroke="#1f2937" stroke-width="2" stroke-linecap="round"/>
    <circle cx="4" cy="34" r="2.5" fill="#1f2937"/>
    <rect x="4" y="4" width="20" height="15" fill="none" stroke="#7f1d1d" stroke-width="1"/>
    ${cells.join('')}
  </svg>`
}

// ─── Sens de parcours ─────────────────────────────────────────────────────────

const FLOW_LAYER = 'builder-route-flow'
// Halo sombre sous le flux, pour que le blanc reste lisible sur les couleurs claires du
// dégradé de pente (jaune / orange) comme sur une couleur de tracé claire.
const FLOW_HALO_LAYER = 'builder-route-flow-halo'
// Largeur du halo relative à celle du flux. `line-dasharray` s'exprimant en multiples de
// la largeur du trait, le motif du halo doit être divisé d'autant pour se superposer
// exactement à celui du flux.
const FLOW_HALO_RATIO = 2
const ARROWS_LAYER = 'builder-route-arrows'
// Ligne de repère sur le tracé réel, sous les voies dédoublées (cf. displayLine).
const BASE_SOURCE = 'builder-route-base'
const BASE_LAYER = 'builder-route-base-line'
const REDUCED_MOTION = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

// `line-dasharray` n'est pas interpolable : on anime en cyclant sur une séquence de motifs
// dont la partie pleine avance d'un cran à chaque pas (période de 7 unités de largeur de
// trait). Le traitillé blanc semble ainsi défiler dans le sens du tracé. La séquence est
// fixe et courte pour que MapLibre garde ses motifs en cache.
const FLOW_DASHES: number[][] = [
  [0, 4, 3], [0.5, 4, 2.5], [1, 4, 2], [1.5, 4, 1.5], [2, 4, 1], [2.5, 4, 0.5], [3, 4, 0],
  [0, 0.5, 3, 3.5], [0, 1, 3, 3], [0, 1.5, 3, 2.5], [0, 2, 3, 2], [0, 2.5, 3, 1.5], [0, 3, 3, 1], [0, 3.5, 3, 0.5],
]
const FLOW_STEP_MS = 55
let flowRaf: number | null = null
let flowStep = -1
let directionStatic = false

// Boucle d'animation du flux. requestAnimationFrame se met en pause tout seul quand
// l'onglet passe en arrière-plan ; on ne repeint la carte que lorsque le motif change
// vraiment (≈18 fois par seconde, pas à chaque frame).
function startRouteFlow() {
  if (flowRaf !== null || REDUCED_MOTION || directionStatic || !mapInstance) return
  const tick = (ts: number) => {
    flowRaf = requestAnimationFrame(tick)
    if (!mapInstance?.getLayer(FLOW_LAYER)) return
    const step = Math.floor(ts / FLOW_STEP_MS) % FLOW_DASHES.length
    if (step === flowStep) return
    flowStep = step
    mapInstance.setPaintProperty(FLOW_LAYER, 'line-dasharray', FLOW_DASHES[step])
    if (mapInstance.getLayer(FLOW_HALO_LAYER)) {
      mapInstance.setPaintProperty(FLOW_HALO_LAYER, 'line-dasharray', FLOW_DASHES[step].map((d) => d / FLOW_HALO_RATIO))
    }
  }
  flowRaf = requestAnimationFrame(tick)
}

function stopRouteFlow() {
  if (flowRaf === null) return
  cancelAnimationFrame(flowRaf)
  flowRaf = null
}

// Bascule le repère de sens en mode statique (flèches). Utilisé par l'export image :
// une animation n'y veut rien dire, et une carte qui se repeint en continu rendrait la
// capture non déterministe.
function setDirectionStatic(on: boolean) {
  directionStatic = on
  if (!mapInstance) return
  const static_ = on || REDUCED_MOTION
  if (mapInstance.getLayer(ARROWS_LAYER)) mapInstance.setLayoutProperty(ARROWS_LAYER, 'visibility', static_ ? 'visible' : 'none')
  for (const id of [FLOW_HALO_LAYER, FLOW_LAYER]) {
    if (mapInstance.getLayer(id)) mapInstance.setLayoutProperty(id, 'visibility', static_ ? 'none' : 'visible')
  }
  if (static_) stopRouteFlow()
  else if (routeStore.geometry.value.length >= 2) startRouteFlow()
}

// Chevron blanc (cerné de noir translucide pour rester lisible sur tout fond de
// tracé) pointant vers la droite. La couche symbole le fait pivoter pour l'aligner
// sur le sens de la ligne, indiquant ainsi le sens de parcours.
function buildArrowImage(size = 28): ImageData {
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const draw = () => {
    ctx.beginPath()
    ctx.moveTo(size * 0.34, size * 0.24)
    ctx.lineTo(size * 0.7, size * 0.5)
    ctx.lineTo(size * 0.34, size * 0.76)
    ctx.stroke()
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.4)'
  ctx.lineWidth = size * 0.22
  draw()
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = size * 0.12
  draw()
  return ctx.getImageData(0, 0, size, size)
}

// ─── Grade paint ──────────────────────────────────────────────────────────────

function gradePaintExpression() {
  return [
    'match', ['coalesce', ['get', 'bucket'], -1],
    0, GRADE_BUCKETS[0].color, 1, GRADE_BUCKETS[1].color, 2, GRADE_BUCKETS[2].color,
    3, GRADE_BUCKETS[3].color, 4, GRADE_BUCKETS[4].color, 5, GRADE_BUCKETS[5].color,
    6, GRADE_BUCKETS[6].color, '#fc4c02',
  ]
}

// ─── Map init ─────────────────────────────────────────────────────────────────

async function initMap() {
  if (!mapEl.value) return
  const maplibregl = (await import('maplibre-gl')).default
  await import('maplibre-gl/dist/maplibre-gl.css')
  _maplibregl = maplibregl
  const { center, zoom } = getInitialView(!!routeStore.currentId.value)
  props.state.viewCenter = { lng: center[0], lat: center[1] }
  props.state.viewZoom = zoom
  mapInstance = new maplibregl.Map({
    container: mapEl.value,
    style: mapStyleFor(props.state.mapStyleId) as any,
    center,
    zoom,
    // On désactive l'attribution par défaut (étalée « MapLibre | swisstopo ») pour la
    // remplacer par sa version compacte : juste une icône ⓘ qu'on déplie d'un clic.
    attributionControl: false,
    ...({ preserveDrawingBuffer: true } as any),
  })
  mapInstance.addControl(new maplibregl.NavigationControl({ visualizePitch: false, showZoom: false }), 'top-right')
  mapInstance.addControl(new maplibregl.AttributionControl({ compact: true }))
  mapInstance.on('styleimagemissing', (e: any) => {
    mapInstance.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) })
  })
  await new Promise<void>((resolve) => {
    mapInstance.on('load', () => {
      installRouteLayer()
      installOverlays()
      mapInstance.on('click', (e: any) => {
        if (suppressNextMapClick) { suppressNextMapClick = false; return }
        // Tooltip « point quelconque » (clic droit / appui long) ouverte : un clic ne
        // fait que la refermer, sans ajouter de point au tracé.
        if (coordPopup) { closeCoordPopup(); return }
        // Mode « mesurer » : le clic pose un point de mesure, sans jamais toucher au
        // tracé. Testé avant la garde de lecture seule : mesurer reste possible sur un
        // itinéraire verrouillé.
        if (measureMode.value) {
          onMeasureMapClick(e.lngLat.lng, e.lngLat.lat)
          return
        }
        // Mode « poser un POI » : le clic ouvre le dialogue de création d'un POI
        // sauvegardé au point cliqué, sans toucher au tracé.
        if (placePoiMode.value && !routeStore.readOnly.value) {
          // Calque POI masqué : les POI sont invisibles, le mode est inerte.
          if (!props.state.showPois) return
          if (savedPoiPopup) closeSavedPoiPopup()
          openPoiDialog(e.lngLat.lng, e.lngLat.lat)
          return
        }
        // Mode « poser un repère » : le clic ouvre le dialogue de création (type +
        // libellé) au point cliqué, sans toucher au tracé.
        if (placeMarkerMode.value && !routeStore.readOnly.value) {
          // Calque repères masqué : les repères sont invisibles, le mode est inerte.
          if (!props.state.showMarkers) return
          if (routeMarkerPopup) closeRouteMarkerPopup()
          openMarkerDialog(e.lngLat.lng, e.lngLat.lat)
          return
        }
        // Lecture seule : le clic ne modifie jamais le tracé. Il referme une tooltip
        // ouverte (POI ou point du trajet), ou — si l'on clique sur le tracé — ouvre
        // une tooltip informative sur le point du trajet le plus proche.
        if (routeStore.readOnly.value) {
          if (placePopup) { closePlacePopup(); return }
          if (savedPoiPopup) { closeSavedPoiPopup(); return }
          if (routeMarkerPopup) { closeRouteMarkerPopup(); return }
          if (routePointPopup) { closeRoutePointPopup(); return }
          const idx = nearestGeomIndexAt(e.point)
          if (idx != null) {
            const [lng, lat] = routeStore.geometry.value[idx]
            showRoutePointPopup(lng, lat)
          }
          return
        }
        // Tooltip de POI (cimetière/boulangerie) ouverte : le clic ne fait que la
        // refermer, sans ajouter de point au trajet.
        if (placePopup) { closePlacePopup(); return }
        // Popup d'un POI sauvegardé ouvert : le clic ne fait que le refermer.
        if (savedPoiPopup) { closeSavedPoiPopup(); return }
        // Popup d'un repère ouvert : le clic ne fait que le refermer.
        if (routeMarkerPopup) { closeRouteMarkerPopup(); return }
        // Un point sélectionné (tooltip ouverte) : le clic ne fait que refermer la
        // tooltip, sans ajouter de nouveau point au trajet.
        if (selectedWpIdx >= 0) { deselectAll(); return }
        // Col épinglé : le clic désélectionne sans ajouter de point au trajet.
        if (selectionStore.selectionPinned.value) {
          selectionStore.selectionRange.value = null
          selectionStore.selectionPinned.value = false
          updateSelectionLayer()
          return
        }
        deselectAll()
        // Calque « Points de passage » masqué : puisque les points ne sont pas
        // visibles, un clic sur la carte ne doit rien faire (pas d'ajout au tracé).
        if (!props.state.showWaypoints) return
        if (hoverInsert) {
          if (atWaypointLimit()) return
          // On calcule au clic si le point vise plusieurs passes du tracé (superposition).
          // Une seule passe → insertion directe ; plusieurs → on demande laquelle.
          // Dans tous les cas on propose aussi d'ajouter le point à la fin (aller-retour) :
          // le popup s'ouvre donc même quand il n'y a qu'une seule passe.
          let cands = insertionCandidatesAt(e.point)
          if (!cands.length) {
            const h = hoverInsert
            cands = [{ lng: h.lng, lat: h.lat, insertAt: insertPositionForEdge(h.edgeIdx), geomLo: h.edgeIdx, geomHi: h.edgeIdx + 1 }]
          }
          showInsertChoicePopup(cands)
        } else {
          addWaypoint(e.lngLat.lng, e.lngLat.lat)
        }
      })
      mapInstance.on('mousemove', (e: any) => {
        // Filet de sécurité : un mousemove qui atteint le canvas (bouton relâché) prouve
        // qu'on n'est sur aucun marqueur HTML. Si le marqueur a été recréé pendant le survol
        // (sélection du col, réinstallation des marqueurs), son mouseleave ne part jamais et
        // overClimbMarker resterait coincé à true, bloquant l'insertion de point.
        const oe = e.originalEvent as MouseEvent | undefined
        if (overClimbMarker && oe && oe.buttons === 0 && oe.target === mapInstance.getCanvas()) overClimbMarker = false
        // Mode « mesurer » : viseur, et pas de marqueur d'insertion sur le tracé.
        if (measureMode.value) {
          hideHoverMarker()
          mapInstance.getCanvas().style.cursor = 'crosshair'
          return
        }
        // Mode « poser un POI/repère » : pas de marqueur d'insertion de point sur le
        // tracé. Curseur viseur seulement si le calque correspondant est visible ;
        // sinon le mode est inerte (rien ne se pose au clic) et rien ne le suggère.
        if ((placePoiMode.value || placeMarkerMode.value) && !routeStore.readOnly.value) {
          hideHoverMarker()
          const layerShown = placePoiMode.value ? props.state.showPois : props.state.showMarkers
          mapInstance.getCanvas().style.cursor = layerShown ? 'crosshair' : ''
          return
        }
        if (routeStore.readOnly.value) {
          hideHoverMarker()
          // Curseur « pointer » au survol du tracé pour signaler qu'il est cliquable.
          mapInstance.getCanvas().style.cursor = nearestGeomIndexAt(e.point) != null ? 'pointer' : ''
          return
        }
        if (overClimbMarker) { hideHoverMarker(); return }
        // Calque « Points de passage » masqué : aucun ajout possible, donc pas de
        // marqueur d'insertion au survol du tracé qui le suggérerait.
        if (!props.state.showWaypoints) { hideHoverMarker(); return }
        if (routeStore.waypoints.value.length < 2) { hideHoverMarker(); return }
        const hit = nearestPointOnRouteAt(e.point)
        if (hit == null) { hideHoverMarker(); return }
        if (isNearWaypoint(e.point)) { hideHoverMarker(); return }
        selectionStore.hoverIdx.value = hit.vertexIdx
        hoverInsert = { lng: hit.lng, lat: hit.lat, edgeIdx: hit.edgeIdx }
        showHoverMarker([hit.lng, hit.lat])
      })
      mapInstance.on('mouseout', hideHoverMarker)
      // Glisser le « + » du tracé : dès que le curseur s'éloigne, un point est inséré entre le
      // précédent et le suivant (rang de l'arête survolée) et suit le curseur ; au relâchement
      // il est posé là où on l'a lâché. Un simple clic, lui, garde son comportement d'insertion.
      // Écouteur DOM en capture sur le conteneur : il passe avant ceux de MapLibre
      // (preventDefault sur l'évènement 'mousedown' de la carte ne suffit pas à bloquer le
      // déplacement).
      mapInstance.getContainer().addEventListener('mousedown', (oe: MouseEvent) => {
        if (!hoverInsert || routeStore.readOnly.value || overClimbMarker || oe.button !== 0) return
        if ((oe.target as Element).closest('.maplibregl-marker, .maplibregl-popup, button, a')) return
        const hit = hoverInsert
        const startX = oe.clientX, startY = oe.clientY
        // Désarme le déplacement de la carte AVANT que MapLibre ne traite l'appui, sans lui
        // cacher l'évènement : il lui faut le mousedown pour émettre ensuite le « click »
        // qui insère un point (stopPropagation le privait de ce clic).
        mapInstance.dragPan.disable()
        let insertAt = -1
        const toLngLat = (ev: MouseEvent) => {
          const rect = mapInstance.getContainer().getBoundingClientRect()
          return mapInstance.unproject([ev.clientX - rect.left, ev.clientY - rect.top])
        }
        let cur: { lng: number; lat: number } | null = null
        let pushed: { lng: number; lat: number } | null = null
        const stopLive = startLiveReroute(() => {
          if (insertAt < 0 || !cur || cur === pushed) return
          const wps = routeStore.waypoints.value
          if (!wps[insertAt]) return
          pushed = cur
          const next = wps.slice()
          next[insertAt] = { ...next[insertAt], lng: cur.lng, lat: cur.lat }
          routeStore.waypoints.value = next
          emit('waypoints-changed')
        })
        const onMove = (ev: MouseEvent) => {
          if (insertAt < 0) {
            const dx = ev.clientX - startX, dy = ev.clientY - startY
            if (dx * dx + dy * dy < 16 || atWaypointLimit()) return
            deselectAll()
            insertAt = insertPositionForEdge(hit.edgeIdx)
            insertWaypointAt(insertAt, hit.lng, hit.lat)
            mapInstance.getCanvas().style.cursor = 'grabbing'
          }
          const ll = toLngLat(ev)
          cur = { lng: ll.lng, lat: ll.lat }
          // Le recalcul du tracé déclenché par l'insertion reconstruit les marqueurs : on
          // relit donc le marqueur à chaque mouvement plutôt que de garder l'ancien, détruit.
          const m = waypointMarkers[insertAt]
          if (m) {
            m.setLngLat([ll.lng, ll.lat])
            const el = m.getElement()
            el.style.display = ''
            el.style.zIndex = '9999'
          }
        }
        const onUp = (ev: MouseEvent) => {
          window.removeEventListener('mousemove', onMove)
          window.removeEventListener('mouseup', onUp)
          stopLive()
          mapInstance.dragPan.enable()
          if (insertAt < 0) return
          mapInstance.getCanvas().style.cursor = 'crosshair'
          suppressNextMapClick = true
          suppressNextWpClick = true
          setTimeout(() => { suppressNextMapClick = false; suppressNextWpClick = false }, 50)
          const ll = toLngLat(ev)
          const wps = routeStore.waypoints.value
          if (!wps[insertAt]) return
          const next = wps.slice()
          next[insertAt] = { ...next[insertAt], lng: ll.lng, lat: ll.lat }
          routeStore.waypoints.value = next
          refreshWaypointMarkers()
          emit('waypoints-changed')
        }
        window.addEventListener('mousemove', onMove)
        window.addEventListener('mouseup', onUp)
      }, true)
      // Clic droit (ordinateur) n'importe où : tooltip coordonnées / Google Maps / Street View.
      mapInstance.on('contextmenu', (e: any) => {
        e.preventDefault?.()
        showCoordPopup(e.lngLat.lng, e.lngLat.lat, e.point)
      })
      // Appui long (mobile) : même tooltip. On supprime le clic synthétique de relâchement
      // pour qu'il n'ajoute pas un point au tracé (suppressNextMapClick), avec garde temporelle
      // au cas où aucun clic ne serait émis. Voir attachLongPress.
      detachLongPress = attachLongPress(mapInstance.getCanvas(), (clientX, clientY) => {
        const rect = mapInstance.getContainer().getBoundingClientRect()
        const px = { x: clientX - rect.left, y: clientY - rect.top }
        const ll = mapInstance.unproject([px.x, px.y])
        showCoordPopup(ll.lng, ll.lat, px)
        suppressNextMapClick = true
        suppressNextWpClick = true
        setTimeout(() => { suppressNextMapClick = false; suppressNextWpClick = false }, 500)
      })
      mapInstance.on('moveend', () => { if (!routeStore.currentId.value) saveMapView() })
      // Le chevauchement des marqueurs de points ne dépend que de la caméra : on le
      // réévalue quand elle s'immobilise (cf. regroupWaypointMarkers).
      mapInstance.on('moveend', regroupWaypointMarkers)
      liveZoom.value = mapInstance.getZoom()
      mapInstance.on('zoom', () => { liveZoom.value = mapInstance.getZoom() })
      // Centre et zoom de la vue courante, tenus à jour pour la notice « fond hors zone »
      // (cf. styleCoverageWarn, COVERAGE_WARN_MIN_ZOOM dans mapStyles.ts).
      const publishView = () => {
        const c = mapInstance.getCenter()
        props.state.viewCenter = { lng: c.lng, lat: c.lat }
        props.state.viewZoom = mapInstance.getZoom()
        const b = mapInstance.getBounds()
        props.state.viewBounds = { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }
      }
      mapInstance.on('moveend', publishView)
      mapInstance.on('moveend', refreshHeatmap)
      mapInstance.on('zoomend', () => updateCoverageLayer())
      publishView()
      // Facteur d'échelle des marqueurs, publié pour le CSS ET pour les groupes de
      // marqueurs, qui le réappliquent après chaque repositionnement (cf. mapMarkerGroup).
      const applyMarkerScale = () => {
        const z = mapInstance.getZoom()
        const scale = Math.max(0.35, Math.min(1, (z - 5) / 9))
        mapInstance.getContainer().style.setProperty(MARKER_SCALE_VAR, String(scale))
      }
      mapInstance.on('zoom', applyMarkerScale)
      applyMarkerScale()
      // En lecture seule, pas de curseur « crosshair » qui suggérerait l'ajout de points.
      mapInstance.getCanvas().style.cursor = routeStore.readOnly.value ? '' : 'crosshair'
      // POI sauvegardés de l'utilisateur : chargés une fois, rendus en permanence.
      void savedPoisStore.load().then(() => installSavedPoiMarkers())
      // Repères de l'itinéraire (déjà chargés si l'on rouvre un itinéraire existant).
      installRouteMarkers()
      startClusterCycle()
      resolve()
    })
  })
}

// ─── Route layers ─────────────────────────────────────────────────────────────

function installRouteLayer() {
  if (!mapInstance) return
  // Tracé continu en une seule feature, porteur des repères de sens (flux animé, flèches).
  // Il reçoit la ligne d'AFFICHAGE (dédoublée sur les recouvrements, cf. displayLine), pas
  // la géométrie brute : sur un aller-retour, chaque voie a ainsi son propre sens.
  if (!mapInstance.getSource('builder-route')) {
    mapInstance.addSource('builder-route', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } } })
  }
  if (!mapInstance.getSource('builder-route-graded')) {
    mapInstance.addSource('builder-route-graded', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({ id: 'builder-route-border', type: 'line', source: 'builder-route-graded', layout: ROUTE_LINE_LAYOUT, paint: ROUTE_BORDER_PAINT })
    // Ligne de repère : le tracé RÉEL, en couleur unie et plus fin, dessiné uniquement là où
    // l'affichage se dédouble (cf. displayLine). Elle donne la position exacte de
    // l'itinéraire entre ses deux voies, et reste la cible d'édition — c'est elle qu'on
    // survole et qu'on clique pour insérer un point, sans avoir à viser une voie décalée.
    mapInstance.addSource(BASE_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({
      id: BASE_LAYER, type: 'line', source: BASE_SOURCE, layout: ROUTE_LINE_LAYOUT,
      paint: { 'line-color': routePrefs().color, 'line-width': 2, 'line-opacity': props.state.routeOpacity },
    })
    mapInstance.addLayer({ id: 'builder-route-line', type: 'line', source: 'builder-route-graded', layout: ROUTE_LINE_LAYOUT, paint: { 'line-color': gradePaintExpression(), 'line-width': 5, 'line-opacity': props.state.routeOpacity } })
  }
  // « Mes sorties » : carte de chaleur des cellules déjà roulées, sous le tracé (cf. heatmapStore).
  if (!mapInstance.getSource('builder-heatmap')) {
    mapInstance.addSource('builder-heatmap', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({
      id: 'builder-heatmap-layer', type: 'heatmap', source: 'builder-heatmap',
      paint: {
        'heatmap-weight': ['interpolate', ['linear'], ['get', 'n'], 1, 0.3, 10, 1],
        'heatmap-intensity': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 15, 1.6],
        'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 12, 9, 15, 18, 18, 40],
        'heatmap-opacity': 0.75,
        'heatmap-color': [
          'interpolate', ['linear'], ['heatmap-density'],
          0, 'rgba(124, 58, 237, 0)', 0.15, 'rgba(124, 58, 237, 0.45)', 0.45, 'rgba(219, 39, 119, 0.7)',
          0.75, 'rgba(249, 115, 22, 0.85)', 1, 'rgba(250, 204, 21, 0.95)',
        ],
      },
    }, mapInstance.getLayer('builder-route-border') ? 'builder-route-border' : undefined)
  }
  // Tronçons « libres » : tracés en ligne droite (beeline) entre points, rendus en
  // traitillé pour les distinguer du tracé routé. La géométrie droite est exclue de
  // la source graduée (applyColorMode) pour que le pointillé reste lisible.
  if (!mapInstance.getSource('builder-route-straight')) {
    mapInstance.addSource('builder-route-straight', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({ id: 'builder-route-straight-line', type: 'line', source: 'builder-route-straight', layout: ROUTE_LINE_LAYOUT, paint: { 'line-color': routePrefs().color, 'line-width': 4, 'line-dasharray': [1.6, 1.4], 'line-opacity': props.state.routeOpacity } })
  }
  if (!mapInstance.getSource('builder-divergent')) {
    mapInstance.addSource('builder-divergent', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({ id: 'builder-divergent-line', type: 'line', source: 'builder-divergent', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#d62828', 'line-width': 4, 'line-dasharray': [1.4, 1.4] } })
  }
  // Fermetures saisonnières : la portion du tracé concernée, en pointillé rouge (orangé quand
  // les dates sont estimées), au-dessus du tracé (cf. roadClosures.ts).
  if (!mapInstance.getSource('builder-closures')) {
    mapInstance.addSource('builder-closures', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({
      id: 'builder-closures-line', type: 'line', source: 'builder-closures',
      layout: { 'line-join': 'round', 'line-cap': 'butt' },
      paint: {
        'line-color': ['match', ['get', 'level'], 'closed', '#d62828', '#f59e0b'],
        'line-width': 6, 'line-dasharray': [1.2, 1.2],
      },
    })
  }
  if (!mapInstance.getSource('builder-avoid')) {
    mapInstance.addSource('builder-avoid', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    mapInstance.addLayer({ id: 'builder-avoid-fill', type: 'fill', source: 'builder-avoid', paint: { 'fill-color': '#d62828', 'fill-opacity': 0.15 } })
    mapInstance.addLayer({ id: 'builder-avoid-line', type: 'line', source: 'builder-avoid', paint: { 'line-color': '#d62828', 'line-width': 1.5 } })
    updateAvoidLayer()
  }
  if (!mapInstance.getSource('builder-route-selected')) {
    mapInstance.addSource('builder-route-selected', { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } } })
    mapInstance.addLayer({ id: 'builder-route-selected-line', type: 'line', source: 'builder-route-selected', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#00b4d8', 'line-width': 7 } })
  }
  // Mesure à vol d'oiseau : segments droits en traitillé, au-dessus du tracé, dans une
  // couleur qui ne se confond ni avec l'itinéraire ni avec les tronçons libres.
  if (!mapInstance.getSource(MEASURE_SOURCE)) {
    mapInstance.addSource(MEASURE_SOURCE, { type: 'geojson', data: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } } })
    mapInstance.addLayer({ id: MEASURE_LINE_LAYER, type: 'line', source: MEASURE_SOURCE, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#0f766e', 'line-width': 3, 'line-dasharray': [2, 1.6] } })
  }
  // Sens de parcours : flux animé (traitillé blanc qui défile vers l'avant) posé au-dessus
  // du tracé, sur la géométrie continue de `builder-route`.
  if (!mapInstance.getLayer(FLOW_LAYER)) {
    flowStep = -1
    const flowLayout = { 'line-join': 'round', 'line-cap': 'butt', visibility: REDUCED_MOTION || directionStatic ? 'none' : 'visible' }
    mapInstance.addLayer({
      id: FLOW_HALO_LAYER,
      type: 'line',
      source: 'builder-route',
      layout: { ...flowLayout },
      paint: {
        'line-color': 'rgba(0,0,0,0.45)',
        'line-width': 4,
        'line-opacity': props.state.routeOpacity,
        'line-dasharray': FLOW_DASHES[0].map((d) => d / FLOW_HALO_RATIO),
      },
    })
    mapInstance.addLayer({
      id: FLOW_LAYER,
      type: 'line',
      source: 'builder-route',
      layout: { ...flowLayout },
      paint: { 'line-color': '#ffffff', 'line-width': 2, 'line-opacity': props.state.routeOpacity, 'line-dasharray': FLOW_DASHES[0] },
    })
  }
  // Variante statique du même repère : flèches espacées en pixels écran (constantes au
  // zoom). Masquée par défaut, elle prend le relais du flux quand l'animation n'a pas de
  // sens — export image, ou préférence système « animations réduites ».
  if (!mapInstance.hasImage('route-arrow')) {
    mapInstance.addImage('route-arrow', buildArrowImage(28), { pixelRatio: 2 })
  }
  if (!mapInstance.getLayer(ARROWS_LAYER)) {
    mapInstance.addLayer({
      id: ARROWS_LAYER,
      type: 'symbol',
      source: 'builder-route',
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 90,
        'icon-image': 'route-arrow',
        'icon-size': 0.85,
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        visibility: REDUCED_MOTION || directionStatic ? 'visible' : 'none',
      },
    })
  }
  // Applique l'échelle d'affichage (élargissement mobile) aux largeurs natives ci-dessus.
  setRouteLineScale(1)
}

// Épaisseurs natives (px écran) des couches de tracé. Utilisé par l'export image pour
// élargir le tracé proportionnellement à la résolution, sinon il devient invisible.
function routeLineBaseWidths(): Record<string, number> {
  const width = routePrefs().width
  return {
    'builder-route-border': width + 3,
    'builder-route-line': width,
    'builder-route-straight-line': Math.max(2, width - 1),
    // Nettement plus fine que les voies : la ligne de repère marque la position du tracé,
    // elle ne doit pas se lire comme un troisième passage.
    [BASE_LAYER]: Math.max(1.5, width * 0.4),
    // Plus fin que le tracé : la couleur de l'itinéraire reste visible de part et d'autre
    // du flux blanc (et la longueur des traitillés suit, `line-dasharray` étant exprimé
    // en multiples de la largeur du trait).
    [FLOW_LAYER]: Math.max(1.5, width * 0.45),
    [FLOW_HALO_LAYER]: Math.max(1.5, width * 0.45) * FLOW_HALO_RATIO,
    'builder-route-selected-line': width + 2,
    'builder-divergent-line': 4,
  }
}
// Sur petit écran tactile, on élargit légèrement le tracé pour offrir une cible de clic
// plus généreuse (insertion de point sur la ligne) et éviter les clics au mauvais endroit.
const ROUTE_LINE_DISPLAY_SCALE = window.matchMedia('(max-width: 767px), (max-height: 500px)').matches ? 1.3 : 1
function setRouteLineScale(factor: number) {
  if (!mapInstance) return
  // factor === 1 = état d'affichage par défaut (à l'init et après un export) : on applique
  // l'élargissement mobile. Tout autre facteur vient de l'export (mise à l'échelle selon la
  // résolution de sortie) et doit rester identique sur mobile et PC — pas de boost mobile.
  const eff = factor === 1 ? ROUTE_LINE_DISPLAY_SCALE : factor
  for (const [id, base] of Object.entries(routeLineBaseWidths())) {
    if (mapInstance.getLayer(id)) mapInstance.setPaintProperty(id, 'line-width', base * eff)
  }
}

// Polyligne d'AFFICHAGE alignée index-pour-index sur routeStore.geometry : identique au
// tracé réel, SAUF sur les portions empruntées plusieurs fois, où elle est décalée
// latéralement pour que chaque passage forme sa propre voie (buildOffsetDisplayLine, le
// même dédoublement qu'en navigation). Sans elle le passage dessiné en dernier masque
// l'autre — et en mode pente une descente recouvre alors entièrement la montée
// correspondante, qui devient impossible à repérer sur la carte.
//
// `routeStore.geometry` reste la vérité géométrique : distances, altitudes, insertion de
// points et export GPX s'appuient sur elle, jamais sur `displayLine`. Elle reste d'ailleurs
// dessinée telle quelle sous les voies (BASE_LAYER), en couleur unie : c'est la ligne qu'on
// vise pour éditer, elle ne bouge donc jamais sous le curseur.
let displayLine: LngLat[] = []
// Décalage appliqué à chaque sommet, en mètres. > 0 ⇔ l'affichage s'écarte du tracé réel.
let displayOff: number[] = []
// Vrai dès qu'une portion du tracé est dédoublée : réserve aux tracés concernés les
// calculs qui n'ont de sens que là (position des marqueurs sur leur voie).
let displayHasOffset = false
// Seuil au-delà duquel on considère le sommet décalé (le même que celui sous lequel
// buildOffsetDisplayLine laisse le sommet en place).
const OFFSET_EPS_M = 1e-3

function updateRouteLayer() {
  if (!mapInstance) return
  // Le tracé a changé : une éventuelle tooltip de point du trajet pointe désormais
  // sur une géométrie obsolète, on la referme.
  closeRoutePointPopup()
  // Tient selectionStore.cumDistKm à jour même quand le chart n'est pas monté (mobile).
  const geom = routeStore.geometry.value
  const cumDistM = [0]
  if (geom.length >= 2) {
    let d = 0
    for (let i = 1; i < geom.length; i++) { d += haversine(geom[i - 1], geom[i]); cumDistM.push(d) }
    selectionStore.cumDistKm = cumDistM.map((m) => m / 1000)
  } else {
    selectionStore.cumDistKm = []
  }
  if (geom.length >= 2) {
    const disp = buildOffsetDisplayLine(geom, cumDistM)
    displayLine = disp.line
    displayOff = disp.off
  } else {
    displayLine = geom.map(([lng, lat]) => [lng, lat] as LngLat)
    displayOff = new Array(geom.length).fill(0)
  }
  displayHasOffset = displayOff.some((o) => o >= OFFSET_EPS_M)
  // Repère de sens (flux animé, flèches) : sur la ligne d'affichage, sinon il courrait
  // entre les deux voies au lieu d'indiquer le sens de chacune d'elles.
  const dispSrc = mapInstance.getSource('builder-route')
  if (dispSrc) {
    dispSrc.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: displayLine } })
  }
  // Sans tracé, rien à animer : on évite de repeindre la carte pour rien.
  if (geom.length >= 2) startRouteFlow()
  else stopRouteFlow()
  applyColorMode()
}

// Vrai si la ligne d'affichage est à jour : sinon (appel avant updateRouteLayer) on
// retombe partout sur la géométrie brute plutôt que de mélanger deux versions du tracé.
function displayReady(): boolean {
  return displayLine.length === routeStore.geometry.value.length
}

// Coordonnées à DESSINER pour les sommets [lo, hi] de la géométrie.
function displayCoords(lo = 0, hi = routeStore.geometry.value.length - 1): LngLat[] {
  if (displayReady()) return displayLine.slice(lo, hi + 1)
  return routeStore.geometry.value.slice(lo, hi + 1).map(([lng, lat]) => [lng, lat] as LngLat)
}

// Position d'AFFICHAGE d'un point de passage : celle de la voie à laquelle il appartient
// quand le tracé s'y dédouble. Deux points au même endroit — l'aller et le retour d'un
// même trajet, le départ et l'arrivée d'une boucle — empilaient sinon leurs marqueurs au
// même pixel : seul le dernier dessiné restait lisible, et c'était le seul qu'on pouvait
// attraper. Chacun rejoint désormais SA voie, celle du passage auquel il appartient.
//
// Le point n'est pas déplacé pour autant : routeStore.waypoints garde ses coordonnées, et
// un glisser-déposer écrit la position du curseur (attachWaypointDrag), pas celle du
// marqueur — le décalage ne s'accumule donc pas à chaque manipulation.
function waypointDisplayPos(idx: number, w: { lng: number; lat: number }): LngLat {
  if (!displayHasOffset || !displayReady()) return [w.lng, w.lat]
  if (waypointGeomIndices.length !== routeStore.waypoints.value.length) return [w.lng, w.lat]
  const g = waypointGeomIndices[idx]
  if (g == null || displayOff[g] < OFFSET_EPS_M) return [w.lng, w.lat]
  return displayLine[g]
}

// Portions du tracé RÉEL sur lesquelles l'affichage s'écarte, en coordonnées vraies : ce
// sont elles que la ligne de repère dessine (une feature par portion contiguë). Ailleurs
// les voies sont déjà sur le tracé, la ligne de repère n'aurait rien à montrer.
function offsetRunFeatures(): any[] {
  const geom = routeStore.geometry.value
  if (!displayReady() || displayOff.length !== geom.length) return []
  const features: any[] = []
  let i = 0
  while (i < geom.length) {
    if (displayOff[i] < OFFSET_EPS_M) { i++; continue }
    let k = i
    while (k < geom.length && displayOff[k] >= OFFSET_EPS_M) k++
    // On déborde d'un sommet de chaque côté quand c'est possible : la ligne de repère
    // rejoint ainsi les voies au lieu de s'arrêter net là où le décalage s'annule.
    const lo = Math.max(0, i - 1), hi = Math.min(geom.length - 1, k)
    if (hi - lo >= 1) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: geom.slice(lo, hi + 1).map(([lng, lat]) => [lng, lat]) },
        properties: {},
      })
    }
    i = k
  }
  return features
}

// Pour chaque arête j (geom[j] → geom[j+1]), renvoie true si elle appartient à un
// tronçon « libre » (ligne droite entre un point et le point libre qui le suit). On se
// base sur les index géométriques des waypoints, alignés sur la règle de routage de
// recomputeRoute : le tronçon i (waypoint[i] → waypoint[i+1]) est droit ssi waypoint[i+1]
// est libre.
function straightEdgeFlags(): boolean[] {
  const geom = routeStore.geometry.value
  const flags = new Array(Math.max(0, geom.length - 1)).fill(false)
  const wps = routeStore.waypoints.value
  // Sans index à jour (longueur incohérente), on retombe sur un tracé entièrement plein.
  if (geom.length < 2 || waypointGeomIndices.length !== wps.length) return flags
  for (let i = 0; i < wps.length - 1; i++) {
    if (!wps[i + 1]?.free) continue
    const a = waypointGeomIndices[i]
    const b = waypointGeomIndices[i + 1]
    if (a == null || b == null) continue
    const lo = Math.min(a, b), hi = Math.max(a, b)
    for (let j = lo; j < hi; j++) flags[j] = true
  }
  return flags
}

// Neuf = magenta (comme la surbrillance « Nouvelles routes » d'une activité), déjà fait = gris.
const EXPLORED_NEW_COLOR = '#e5007d'
const EXPLORED_OLD_COLOR = '#8a94a6'

// `flags` : un drapeau par arête de `coords` (1 = route nouvelle), regroupées en runs.
function buildExploredEdges(coords: LngLat[], flags: number[]): any[] {
  const features: any[] = []
  let j = 0
  while (j < coords.length - 1) {
    const f = flags[j] ?? 0
    let k = j + 1
    while (k < coords.length - 1 && (flags[k] ?? 0) === f) k++
    features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords.slice(j, k + 1) }, properties: { explored: f } })
    j = k
  }
  return features
}

function applyColorMode() {
  if (!mapInstance) return
  const src = mapInstance.getSource('builder-route-graded')
  const straightSrc = mapInstance.getSource('builder-route-straight')
  if (!src) return
  const geom = routeStore.geometry.value
  // Les features sont dessinées sur la ligne d'AFFICHAGE (dédoublée sur les recouvrements),
  // mais toujours découpées et colorées d'après la géométrie réelle : altitudes, distances
  // et pentes ci-dessous restent celles de `geom`, index pour index.
  const coords: LngLat[] = displayCoords()
  const gradeMode = props.state.colorMode === 'grade'
  // Mode soleil : seulement quand le calcul correspond à la géométrie courante ; sinon
  // (calcul en cours) le tracé reste à sa couleur unie en attendant.
  const sunStates = props.state.colorMode === 'sun' && sunStore.states.value?.length === geom.length
    ? sunStore.states.value : null
  const windStates = props.state.colorMode === 'wind' && windStore.states.value?.length === geom.length
    ? windStore.states.value : null
  const weatherStates = props.state.colorMode === 'weather' && weatherStore.states.value?.length === geom.length
    ? weatherStore.states.value : null
  const exploredFlags = props.state.colorMode === 'explored' && exploredStore.flags.value?.length === geom.length - 1
    ? exploredStore.flags.value : null
  const surfaces = props.state.colorMode === 'surface' && surfaceStore.classes.value?.length === geom.length - 1
    ? surfaceStore.classes.value.map((c) => c.surface) : null
  const ways = props.state.colorMode === 'way' && surfaceStore.classes.value?.length === geom.length - 1
    ? surfaceStore.classes.value.map((c) => c.way) : null
  const routedFeatures: any[] = []
  const straightFeatures: any[] = []
  let paint: any = routePrefs().color

  if (coords.length >= 2) {
    if (gradeMode) paint = gradePaintExpression()
    else if (sunStates) paint = sunPaintExpression()
    else if (windStates) paint = windPaintExpression()
    else if (weatherStates) paint = weatherPaintExpression()
    else if (exploredFlags) paint = ['case', ['==', ['get', 'explored'], 1], EXPLORED_NEW_COLOR, EXPLORED_OLD_COLOR]
    else if (surfaces) paint = surfacePaintExpression()
    else if (ways) paint = wayPaintExpression()
    const flags = straightEdgeFlags()
    const altitudes = geom.map((c) => c[2])
    const distances = [0]
    for (let i = 1; i < geom.length; i++) distances.push(distances[i - 1] + haversine(geom[i - 1], geom[i]))

    // Découpe la géométrie en runs contigus de même nature (droit / routé). Les arêtes
    // [j, k) couvrent les sommets j..k.
    let j = 0
    while (j < flags.length) {
      const isStraight = flags[j]
      let k = j
      while (k < flags.length && flags[k] === isStraight) k++
      const sub = coords.slice(j, k + 1)
      if (sub.length >= 2) {
        // En mode pente, les tronçons libres sont aussi colorés : leur altitude est
        // interpolée le long de la ligne droite (open-meteo), la pente y est donc exploitable.
        const target = isStraight ? straightFeatures : routedFeatures
        if (gradeMode) {
          target.push(...buildGradedSegments(sub, altitudes.slice(j, k + 1), distances.slice(j, k + 1)))
        } else if (sunStates) {
          target.push(...buildSunSegments(sub, sunStates.slice(j, k + 1)))
        } else if (windStates) {
          target.push(...buildWindSegments(sub, windStates.slice(j, k + 1)))
        } else if (weatherStates) {
          target.push(...buildWeatherSegments(sub, weatherStates.slice(j, k + 1)))
        } else if (exploredFlags) {
          target.push(...buildExploredEdges(sub, exploredFlags.slice(j, k)))
        } else if (surfaces) {
          target.push(...buildSurfaceSegments(sub, surfaces.slice(j, k)))
        } else if (ways) {
          target.push(...buildWaySegments(sub, ways.slice(j, k)))
        } else {
          target.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: sub }, properties: {} })
        }
      }
      j = k
    }
  }

  src.setData({ type: 'FeatureCollection', features: routedFeatures })
  if (straightSrc) straightSrc.setData({ type: 'FeatureCollection', features: straightFeatures })
  // La ligne de repère garde la couleur du tracé même en mode pente : elle marque la
  // position réelle de l'itinéraire, ce sont les voies qui portent l'information de pente.
  const baseSrc = mapInstance.getSource(BASE_SOURCE)
  if (baseSrc) baseSrc.setData({ type: 'FeatureCollection', features: offsetRunFeatures() })
  if (mapInstance.getLayer(BASE_LAYER)) mapInstance.setPaintProperty(BASE_LAYER, 'line-color', routePrefs().color)
  if (mapInstance.getLayer('builder-route-line')) mapInstance.setPaintProperty('builder-route-line', 'line-color', paint)
  // Le traitillé suit le même code couleur que la ligne pleine en mode pente.
  if (mapInstance.getLayer('builder-route-straight-line')) mapInstance.setPaintProperty('builder-route-straight-line', 'line-color', paint)
}

// ─── Alternatives de tronçon ──────────────────────────────────────────────────
// La comparaison/choix des variantes se fait dans RouteAlternativesDialog (carte
// dédiée) ; ici on ne conserve que l'application de la variante retenue au tracé.

// Remplace la portion du tracé entre les index géométrie lo..hi par la variante
// choisie : on retire les waypoints intérieurs, on ancre les deux extrémités (en
// réutilisant un waypoint de bord s'il est déjà là) et on insère des points de passage
// échantillonnés le long de la variante. recomputeRoute (via waypoints-changed) re-route
// à travers ces points et reproduit la variante.
function applyAlternative(lo: number, hi: number, altCoords: Coord[]) {
  if (routeStore.readOnly.value) return
  recomputeWaypointGeomIndices()
  const wps = routeStore.waypoints.value
  const geom = routeStore.geometry.value
  if (altCoords.length < 2) return
  // Sans tracé, la variante devient l'itinéraire : les deux bouts et ses virages.
  if (geom.length < 2) {
    routeStore.waypoints.value = simplifyTrack(altCoords, 25, MAX_WAYPOINTS).map((c) => ({ lng: c[0], lat: c[1] }))
    deselectAll()
    refreshWaypointMarkers()
    emit('waypoints-changed')
    return
  }
  if (waypointGeomIndices.length !== wps.length) return

  // Waypoints à conserver : ceux avant/au niveau de lo, et ceux après/au niveau de hi.
  const before = wps.filter((_, i) => waypointGeomIndices[i] <= lo)
  const after = wps.filter((_, i) => waypointGeomIndices[i] >= hi)

  // Ancres : réutilise le waypoint de bord s'il coïncide ~avec l'extrémité (< 20 m),
  // sinon ancre neuve sur le point de géométrie exact.
  const ANCHOR_TOL_M = 20
  const startPt = geom[lo]
  const endPt = geom[hi]
  const startAnchor = before.length && haversine([before[before.length - 1].lng, before[before.length - 1].lat], startPt) < ANCHOR_TOL_M
    ? [] : [{ lng: startPt[0], lat: startPt[1] }]
  const endAnchor = after.length && haversine([after[0].lng, after[0].lat], endPt) < ANCHOR_TOL_M
    ? [] : [{ lng: endPt[0], lat: endPt[1] }]

  // Points de passage le long de la variante (hors extrémités, déjà couvertes par les
  // ancres). On ne garde que les sommets significatifs (virages/jonctions) via une
  // simplification Ramer-Douglas-Peucker : bien moins de points qu'un échantillonnage
  // régulier, tout en épinglant la variante à ses jonctions, de sorte que le re-routage
  // à travers les vias la reproduise sans que BRouter recoupe droit. Plafonné pour
  // respecter MAX_WAYPOINTS.
  const budget = MAX_WAYPOINTS - before.length - after.length - startAnchor.length - endAnchor.length
  if (budget < 0) { routeStore.error.value = t('routes.error_max_waypoints', { count: MAX_WAYPOINTS }); return }
  const VIA_SIMPLIFY_TOL_M = 25
  const simplified = simplifyTrack(altCoords, VIA_SIMPLIFY_TOL_M, budget + 2)
  const vias = simplified.slice(1, -1).map((c) => ({ lng: c[0], lat: c[1] }))

  routeStore.waypoints.value = [...before, ...startAnchor, ...vias, ...endAnchor, ...after]
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

function updateSelectionLayer() {
  if (!mapInstance) return
  const src = mapInstance.getSource('builder-route-selected')
  if (!src) return
  if (!selectionStore.selectionRange.value || !selectionStore.cumDistKm.length) {
    src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: [] } }); return
  }
  const i0 = geomIdxForKm(selectionStore.selectionRange.value.startKm, selectionStore.cumDistKm)
  const i1 = geomIdxForKm(selectionStore.selectionRange.value.endKm, selectionStore.cumDistKm)
  const lo = Math.min(i0, i1), hi = Math.max(i0, i1)
  // Sur la ligne d'affichage : une sélection dans le graphe vise UN passage précis, elle
  // doit donc surligner la voie correspondante et pas le milieu des deux.
  src.setData({ type: 'Feature', geometry: { type: 'LineString', coordinates: displayCoords(lo, hi) } })
}

function updateHeatmapLayer() {
  const src = mapInstance?.getSource('builder-heatmap')
  if (!src) return
  src.setData({
    type: 'FeatureCollection',
    features: heatmapStore.points.value.map((p) => ({
      type: 'Feature', properties: { n: p.n }, geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
    })),
  })
}
watch(heatmapStore.points, () => updateHeatmapLayer())

function refreshHeatmap() {
  if (!mapInstance || !heatmapStore.active.value) return
  const b = mapInstance.getBounds()
  heatmapStore.refresh([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], mapInstance.getZoom())
}

function toggleHeatmap() {
  heatmapStore.setActive(!heatmapStore.active.value)
  refreshHeatmap()
}
// Un autre sport n'a pas les mêmes sorties.
watch(routeStore.sport, () => { heatmapStore.invalidate(); refreshHeatmap() })
onBeforeUnmount(() => heatmapStore.setActive(false))

function updateClosureLayer() {
  const src = mapInstance?.getSource('builder-closures')
  if (!src) return
  src.setData({
    type: 'FeatureCollection',
    features: (closureStore.hits.value ?? []).map((h) => ({
      type: 'Feature', properties: { level: h.level }, geometry: { type: 'LineString', coordinates: h.line },
    })),
  })
}
watch(closureStore.hits, () => updateClosureLayer())

function updateDivergentLayer() {
  if (!mapInstance) return
  const src = mapInstance.getSource('builder-divergent')
  if (!src) return
  src.setData({ type: 'FeatureCollection', features: [] })
}

// ─── Climb markers ────────────────────────────────────────────────────────────

// Localités le long du tracé, pour le nom par défaut d'un col sans nom — mêmes
// données et même seuil que RouteBuilderStats.vue (RouteBuilder.vue force toujours
// leur recherche, cf. fetchImportantPlaces), partagés via displayClimbName
// (routeHelpers.ts) pour rester cohérents entre panneau et carte.
const climbLocalities = computed<ClimbLocality[]>(() =>
  placesStore.importantPlaces.value.filter((p) => categoryForType(p.type)?.key === 'localities'),
)

function installClimbMarkers() {
  climbGroup.clear()
  if (!props.state.showClimbs || routeStore.geometry.value.length < 2) return
  routeStore.detectedClimbs.value.forEach((climb) => {
    const pt = routeStore.geometry.value[climb.startIdx]
    if (!pt) return
    climbGroup.add(buildClimbMarkerEl(climb), [pt[0], pt[1]], { anchor: 'bottom-left' })
  })
}

function buildClimbMarkerEl(climb: Climb) {
  const el = document.createElement('div')
  const catClass = climb.category ? `climb-cat-${climb.category}` : 'climb-cat-uncat'
  el.className = `climb-marker ${catClass}`
  const lengthStr = climb.lengthM >= 1000 ? `${(climb.lengthM / 1000).toFixed(1)} km` : `${Math.round(climb.lengthM)} m`
  const name = displayClimbName(climb, climbLocalities.value)
  const nameHtml = name
    ? `<span class="climb-marker-name${climb.name ? '' : ' climb-marker-name-default'}">${escapeHtml(name)}</span>`
    : ''
  el.innerHTML = `${nameHtml}<span class="climb-marker-row"><i class="fa-solid fa-mountain" aria-hidden="true"></i><span class="climb-marker-stats">${lengthStr}&nbsp;·&nbsp;+${Math.round(climb.gain)}m&nbsp;·&nbsp;${climb.avgGrade.toFixed(1)}%</span>${climb.category ? `<span class="climb-marker-cat">${climb.category}</span>` : ''}</span>`
  el.addEventListener('click', (ev) => {
    ev.stopPropagation()
    selectionStore.selectionRange.value = { startKm: climb.startKm, endKm: climb.endKm }
    selectionStore.selectionPinned.value = true
    updateSelectionLayer()
    fitMapToSelection()
  })
  el.addEventListener('mousedown', (ev) => ev.stopPropagation())
  el.addEventListener('mouseenter', () => {
    overClimbMarker = true; hideHoverMarker()
    // Survol = sélection du col (drapeaux + tronçon bleu), remplace la précédente.
    selectionStore.selectionRange.value = { startKm: climb.startKm, endKm: climb.endKm }
    selectionStore.selectionPinned.value = false
  })
  el.addEventListener('mouseleave', () => {
    overClimbMarker = false
    // On quitte le col : on efface la sélection temporaire (sauf si épinglée par un clic).
    if (!selectionStore.selectionPinned.value) selectionStore.selectionRange.value = null
  })
  return el
}

// ─── Place markers (cimetières / boulangeries) ─────────────────────────────────

function placeMarkerKey(lng: number, lat: number) { return `${lng.toFixed(6)},${lat.toFixed(6)}` }

// Ferme le popup de POI et retire le surlignage « actif » de son marqueur. Point
// d'entrée unique pour toute fermeture (bouton, clic carte, ouverture d'un autre POI).
function closePlacePopup() {
  if (placePopup) { placePopup.remove(); placePopup = null }
  if (selectedPlaceEl) { selectedPlaceEl.classList.remove('place-marker--active'); selectedPlaceEl = null }
}

function clearPlaceMarkers() {
  placeGroup.clear()
  placeMarkerEls.clear(); hoveredPlaceEl = null
  closePlacePopup()
}

// Popup proposant d'ouvrir le lieu sur Google Maps et en Street View, comme les
// points de l'itinéraire (même format d'URL `maps?q=lat,lng`). Le lien Street
// View est grisé quand aucune imagerie n'est disponible à proximité.
function showPlacePopup(place: Place) {
  if (!_maplibregl || !mapInstance) return
  closePlacePopup()
  // Décalage de ~15 m : centrée pile sur le lieu, l'épingle rouge de Google masque
  // le POI. On vise juste à côté pour le laisser visible/cliquable.
  const OFFSET = 0.00008
  const mapsUrl = googleMapsUrl(place.lat + OFFSET, place.lng + OFFSET)
  // Caméra Street View orientée depuis le tracé vers le POI (s'il y a un tracé chargé).
  const svUrl = streetViewUrl(place.lat, place.lng, bearingFromRoute(routeStore.geometry.value, place.lng, place.lat))
  const wrap = document.createElement('div')
  wrap.className = 'place-popup'
  // En édition, on propose d'insérer le POI dans le tracé (au plus proche). En lecture
  // seule, le popup reste informatif (Google Maps / Street View seulement).
  const addAction = routeStore.readOnly.value
    ? ''
    : `<button type="button" class="place-popup-link place-popup-link--add-route">
        <i class="fa-solid fa-circle-plus" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.add_to_route'))}</span>
      </button>`
  // « Sauvegarder ce POI » : épingle le POI Overpass dans la table `pois` (hors
  // lecture seule, et seulement si sa catégorie est reconnue).
  const saveAction = routeStore.readOnly.value || !categoryForType(place.type)
    ? ''
    : `<button type="button" class="place-popup-link place-popup-link--save-poi">
        <i class="fa-solid fa-bookmark" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.save_poi'))}</span>
      </button>`
  const hoursRow = place.openingHours ? popupOpeningHoursHtml(place.openingHours) : ''
  wrap.innerHTML = `
    ${popupHeaderHtml(place.name)}
    ${hoursRow}
    ${addAction}
    ${saveAction}
    ${popupMapLinksHtml(mapsUrl, svUrl)}`
  // closeOnClick désactivé : la fermeture sur clic carte est gérée dans le handler
  // de clic de la carte, pour que ce clic ne fasse que fermer sans ajouter de point.
  placePopup = new _maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
    .setLngLat([place.markerLng, place.markerLat])
    .setDOMContent(wrap)
    .addTo(mapInstance)
  // Remplit le marqueur du POI tant que son popup est ouvert (même rendu que le survol).
  selectedPlaceEl = placeMarkerEls.get(placeMarkerKey(place.markerLng, place.markerLat)) ?? null
  if (selectedPlaceEl) selectedPlaceEl.classList.add('place-marker--active')
  wrap.querySelector('.place-popup-close')?.addEventListener('click', closePlacePopup)
  wrap.querySelector('.place-popup-link--add-route')?.addEventListener('click', () => {
    insertWaypointSmart(place.lng, place.lat)
    closePlacePopup()
  })
  wrap.querySelector('.place-popup-link--save-poi')?.addEventListener('click', () => {
    void savePlaceAsPoi(place)
    closePlacePopup()
  })
}

function closeRoutePointPopup() {
  if (routePointPopup) { routePointPopup.remove(); routePointPopup = null }
}

function closeCoordPopup() {
  if (coordPopup) { coordPopup.remove(); coordPopup = null }
}

// Tooltip d'un point quelconque de la carte (clic droit / appui long). Lecture seule :
// n'ajoute jamais de point au tracé, propose juste les coordonnées et les liens carto.
function showCoordPopup(lng: number, lat: number, point?: { x: number; y: number }) {
  if (!_maplibregl || !mapInstance) return
  closeCoordPopup()
  // En édition, le popup propose d'insérer ce point dans le tracé (au plus proche).
  // En lecture seule, pas d'action d'ajout : tooltip purement informative.
  const onAdd = routeStore.readOnly.value
    ? undefined
    : (plng: number, plat: number) => { insertWaypointSmart(plng, plat); closeCoordPopup() }
  // Si le clic vise le tracé (proximité testée en pixels), oriente Street View dans le
  // sens de parcours ; sinon point quelconque, vue par défaut.
  const onRoute = point != null && nearestGeomIndexAt(point) != null
  const heading = onRoute ? bearingAlongRoute(routeStore.geometry.value, lng, lat) : undefined
  coordPopup = new _maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
    .setLngLat([lng, lat])
    .setDOMContent(buildCoordPopupContent(lng, lat, closeCoordPopup, onAdd, heading, avoidAction(lng, lat)))
    .addTo(mapInstance)
}

// ─── Zones à éviter ───────────────────────────────────────────────────────────

function avoidAction(lng: number, lat: number) {
  if (routeStore.readOnly.value || !avoidAvailable.value) return undefined
  const zone = zoneAt(avoidZones.value, lng, lat)
  return {
    icon: zone ? 'fa-solid fa-circle-check' : 'fa-solid fa-ban',
    label: t(zone ? 'routes.avoid.remove_here' : 'routes.avoid.add_here'),
    run: async () => {
      closeCoordPopup()
      const next = zone
        ? avoidZones.value.filter((z) => z.id !== zone.id)
        : [...avoidZones.value, newAvoidZone(lng, lat)]
      if (await saveAvoidZones(next)) emit('waypoints-changed')
      else routeStore.error.value = t('routes.avoid.save_error')
    },
  }
}

function updateAvoidLayer() {
  const src = mapInstance?.getSource('builder-avoid')
  if (!src) return
  // Le destinataire d'un lien partagé n'a que faire de ses propres zones sur ce tracé.
  const zones = routeStore.shareLocked.value ? [] : avoidZones.value
  src.setData({
    type: 'FeatureCollection',
    features: zones.map((z) => ({
      type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(z.lng, z.lat, z.radius_m)] },
    })),
  })
}
watch(avoidZones, () => updateAvoidLayer())
loadAvoidZones()

// Popup informatif pour un point quelconque du tracé (lecture seule). Reprend le
// même contenu que la tooltip d'un point d'itinéraire — coordonnées copiables,
// Google Maps, Street View, Komoot — mais ancré sur le point cliqué du tracé.
function showRoutePointPopup(lng: number, lat: number) {
  if (!_maplibregl || !mapInstance) return
  closeRoutePointPopup()
  const komootUrl = `https://www.komoot.com/plan/@${lat},${lng},13z?sport=touringbicycle&p[0][loc]=${lat},${lng}`
  // Caméra Street View orientée dans le sens de parcours du tracé à cet endroit.
  const svUrl = streetViewUrl(lat, lng, bearingAlongRoute(routeStore.geometry.value, lng, lat))
  const wrap = document.createElement('div')
  wrap.className = 'place-popup'
  wrap.innerHTML = `
    ${popupHeaderHtml(t('routes.route_point'))}
    <div class="wp-tooltip-coords-row">
      <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${lat.toFixed(6)}" title="${t('routes.copy_latitude')}">
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lat</span>${lat.toFixed(6)}</span>
      </button>
      <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${lng.toFixed(6)}" title="${t('routes.copy_longitude')}">
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lng</span>${lng.toFixed(6)}</span>
      </button>
    </div>
    <a class="wp-tooltip-action" href="${googleMapsUrl(lat, lng)}" target="_blank" rel="noopener noreferrer">
      <i class="fa-brands fa-google" aria-hidden="true"></i>
      <span>Google Maps</span>
    </a>
    <a class="wp-tooltip-action wp-tooltip-action--streetview" href="${svUrl}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-street-view" aria-hidden="true"></i>
      <span>${t('routes.street_view')}</span>
    </a>
    <a class="wp-tooltip-action" href="${osmUrl(lat, lng)}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-map" aria-hidden="true"></i>
      <span>OpenStreetMap</span>
    </a>
    <a class="wp-tooltip-action wp-tooltip-action--komoot" href="${komootUrl}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-person-biking" aria-hidden="true"></i>
      <span>Komoot</span>
    </a>`
  // closeOnClick désactivé : la fermeture sur clic carte est gérée dans le handler
  // de clic, pour qu'un clic ne fasse que fermer la tooltip (cf. handler lecture seule).
  routePointPopup = new _maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
    .setLngLat([lng, lat])
    .setDOMContent(wrap)
    .addTo(mapInstance)
  wrap.querySelector('.place-popup-close')?.addEventListener('click', closeRoutePointPopup)
  wrap.querySelectorAll('.wp-tooltip-action--copy').forEach((btn) => {
    btn.addEventListener('click', (ev: any) => {
      ev.stopPropagation(); ev.preventDefault()
      const el = ev.currentTarget as HTMLElement
      copyCoords(el, el.dataset.coord || '')
    })
  })
}

// Rend une icône persistante et cliquable pour chaque POI ponctuel filtré (eau,
// boulangeries, cimetières…). Réutilise le pattern des marqueurs de cols
// (observateur de scale au zoom). Les localités n'ont pas de marqueur (liste seule).
function installPlaceMarkers() {
  clearPlaceMarkers()
  if (!props.state.showPois) return
  for (const place of placesStore.filteredPlaces.value) {
    const cat = categoryForType(place.type)
    if (!cat || !cat.point) continue
    const el = buildPlaceMarkerEl(place)
    placeGroup.add(el, [place.markerLng, place.markerLat], { anchor: 'bottom' })
    placeMarkerEls.set(placeMarkerKey(place.markerLng, place.markerLat), el)
  }
}

function buildPlaceMarkerEl(place: Place) {
  const el = document.createElement('div')
  const cat = categoryForType(place.type)
  const icon = cat?.icon ?? 'fa-location-dot'
  el.className = 'place-marker'
  // Couleur pilotée par le registre (currentColor → bordure et remplissage au survol).
  el.style.color = cat?.color ?? '#6b7280'
  el.title = place.name
  el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`
  el.addEventListener('click', (ev) => {
    ev.stopPropagation()
    emit('select-place', place)
  })
  el.addEventListener('mousedown', (ev) => ev.stopPropagation())
  el.addEventListener('mouseenter', () => { overClimbMarker = true; hideHoverMarker(); emit('hover-place', place) })
  el.addEventListener('mouseleave', () => { overClimbMarker = false; emit('hover-place', null) })
  return el
}

// ─── Hover / cross markers ────────────────────────────────────────────────────

function showHoverMarker(coord: any) {
  if (!_maplibregl || !mapInstance || !coord) return
  const lngLat = [coord[0], coord[1]]
  if (!hoverMarker) {
    const el = document.createElement('div')
    el.className = 'route-insert-marker'
    el.innerHTML = '<i class="fa-solid fa-plus"></i>'
    hoverMarker = new _maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(lngLat).addTo(mapInstance)
  } else {
    hoverMarker.setLngLat(lngLat)
    hoverMarker.getElement().style.display = ''
  }
}

function hideHoverMarker() {
  selectionStore.hoverIdx.value = null
  hoverInsert = null
  if (hoverMarker) hoverMarker.getElement().style.display = 'none'
}

function showChartCrossMarker(lng: number, lat: number) {
  if (!_maplibregl || !mapInstance) return
  if (!chartCrossMarker) {
    const el = document.createElement('div')
    el.className = 'chart-cross-marker'
    chartCrossMarker = new _maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(mapInstance)
  } else {
    chartCrossMarker.setLngLat([lng, lat])
    chartCrossMarker.getElement().style.display = ''
  }
}

function hideChartCrossMarker() {
  if (chartCrossMarker) chartCrossMarker.getElement().style.display = 'none'
}

// Marqueurs d'alerte « amas de virages » : posés à la sauvegarde quand un point mal
// placé déclenche plusieurs virages serrés au même endroit (cf. detectTurnAnomalies).
// Purement informatifs ; retirés dès que l'utilisateur ferme l'avertissement.
function clearTurnAnomalyMarkers() {
  turnAnomalyMarkers.forEach((m) => m.remove())
  turnAnomalyMarkers.length = 0
}

function showTurnAnomalyMarkers(anomalies: Array<{ lng: number; lat: number; kind?: string; accepted?: boolean }>) {
  if (!_maplibregl || !mapInstance) return
  clearTurnAnomalyMarkers()
  for (const a of anomalies) {
    const el = document.createElement('div')
    // Demi-tour assumé : marqueur estompé (coché), pour le distinguer d'un crochet actif.
    el.className = a.accepted ? 'turn-anomaly-marker turn-anomaly-marker--accepted' : 'turn-anomaly-marker'
    // Même icône que la puce correspondante dans l'alerte, pour relier les deux d'un coup d'œil.
    el.innerHTML = a.accepted
      ? '<i class="fa-solid fa-check"></i>'
      : (a.kind === 'uturn'
        ? '<i class="fa-solid fa-arrows-turn-to-dots"></i>'
        : '<i class="fa-solid fa-triangle-exclamation"></i>')
    const marker = new _maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat([a.lng, a.lat])
      .addTo(mapInstance)
    turnAnomalyMarkers.push(marker)
  }
}

// Marqueurs d'alerte « point accroché au loin » : même rôle que ci-dessus pour l'autre
// avertissement, afin que les points en cause se repèrent sur la carte sans avoir à
// ouvrir leur bulle. Posés à l'endroit CLIQUÉ (et non sur le tracé) : c'est l'écart entre
// les deux que l'avertissement dénonce.
function clearSnapMarkers() {
  snapMarkers.forEach((m) => m.remove())
  snapMarkers.length = 0
}

function showSnapMarkers(points: Array<{ lng: number; lat: number }>) {
  if (!_maplibregl || !mapInstance) return
  clearSnapMarkers()
  for (const p of points) {
    const el = document.createElement('div')
    el.className = 'snap-warning-marker'
    el.innerHTML = '<i class="fa-solid fa-map-pin"></i>'
    const marker = new _maplibregl.Marker({ element: el, anchor: 'center' })
      .setLngLat([p.lng, p.lat])
      .addTo(mapInstance)
    snapMarkers.push(marker)
  }
}

// Surligne le POI survolé en remplissant son marqueur (le fond passe à la couleur
// du POI). lng/lat sont les coordonnées du marqueur (markerLng/markerLat), qui
// servent de clé. Le survol peut venir de la carte ou de la liste latérale.
function showPlaceHoverMarker(lng: number, lat: number, distanceM: number) {
  const el = placeMarkerEls.get(placeMarkerKey(lng, lat)) ?? null
  if (el !== hoveredPlaceEl) {
    if (hoveredPlaceEl) hoveredPlaceEl.classList.remove('place-marker--hover')
    if (el) el.classList.add('place-marker--hover')
    hoveredPlaceEl = el
  }
  placesStore.placeHoverKm = distanceM / 1000
}

function hidePlaceHoverMarker() {
  if (hoveredPlaceEl) { hoveredPlaceEl.classList.remove('place-marker--hover'); hoveredPlaceEl = null }
  placesStore.placeHoverKm = null
}

// ─── POI sauvegardés ──────────────────────────────────────────────────────────
// Rendu permanent des POI de la table `pois` (posés à la main ou épinglés). Style
// identique aux POI Overpass + badge étoile (.place-marker--saved). Filtrés par
// l'état d'affichage par catégorie (savedPoisStore.show).

function clearSavedPoiMarkers() {
  savedPoiGroup.clear()
}

function installSavedPoiMarkers() {
  clearSavedPoiMarkers()
  if (!props.state.showPois) return
  for (const poi of savedPoisStore.pois.value) {
    if (savedPoisStore.show[poi.category] === false) continue
    savedPoiGroup.add(buildSavedPoiMarkerEl(poi), [poi.lng, poi.lat], { anchor: 'bottom' })
  }
}

function buildSavedPoiMarkerEl(poi: SavedPoi) {
  const el = document.createElement('div')
  const cat = POI_CATEGORIES.find((c) => c.key === poi.category)
  const icon = cat?.icon ?? 'fa-location-dot'
  el.className = 'place-marker place-marker--saved'
  el.style.color = cat?.color ?? '#6b7280'
  el.title = poi.name
  el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`
  el.addEventListener('click', (ev) => { ev.stopPropagation(); showSavedPoiPopup(poi) })
  el.addEventListener('mousedown', (ev) => ev.stopPropagation())
  el.addEventListener('mouseenter', () => { overClimbMarker = true; hideHoverMarker() })
  el.addEventListener('mouseleave', () => { overClimbMarker = false })
  return el
}

function closeSavedPoiPopup() {
  if (savedPoiPopup) { savedPoiPopup.remove(); savedPoiPopup = null }
}

// Popup d'un POI sauvegardé : renommer / supprimer (hors lecture seule) en plus des
// liens Google Maps / Street View (mêmes que les POI Overpass).
function showSavedPoiPopup(poi: SavedPoi) {
  if (!_maplibregl || !mapInstance) return
  closeSavedPoiPopup()
  const OFFSET = 0.00008
  const mapsUrl = googleMapsUrl(poi.lat + OFFSET, poi.lng + OFFSET)
  // Caméra Street View orientée depuis le tracé vers le POI (s'il y a un tracé chargé).
  const svUrl = streetViewUrl(poi.lat, poi.lng, bearingFromRoute(routeStore.geometry.value, poi.lng, poi.lat))
  const wrap = document.createElement('div')
  wrap.className = 'place-popup'
  const editActions = routeStore.readOnly.value ? '' : `
    <button type="button" class="place-popup-link place-popup-link--rename">
      <i class="fa-solid fa-pen" aria-hidden="true"></i>
      <span>${escapeHtml(t('routes.rename_poi'))}</span>
    </button>
    <button type="button" class="place-popup-link place-popup-link--delete">
      <i class="fa-solid fa-trash" aria-hidden="true"></i>
      <span>${escapeHtml(t('routes.delete_poi'))}</span>
    </button>`
  wrap.innerHTML = `
    ${popupHeaderHtml(poi.name)}
    ${editActions}
    ${popupMapLinksHtml(mapsUrl, svUrl)}`
  savedPoiPopup = new _maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
    .setLngLat([poi.lng, poi.lat])
    .setDOMContent(wrap)
    .addTo(mapInstance)
  wrap.querySelector('.place-popup-close')?.addEventListener('click', closeSavedPoiPopup)
  wrap.querySelector('.place-popup-link--rename')?.addEventListener('click', async () => {
    const name = window.prompt(t('routes.poi_name'), poi.name)?.trim()
    closeSavedPoiPopup()
    if (name) { await savedPoisStore.update(poi.id, { name }); installSavedPoiMarkers() }
  })
  wrap.querySelector('.place-popup-link--delete')?.addEventListener('click', async () => {
    closeSavedPoiPopup()
    await savedPoisStore.remove(poi.id)
    installSavedPoiMarkers()
  })
}

// Ouvre le dialogue de création (nom + catégorie) au point cliqué en mode « poser ».
function openPoiDialog(lng: number, lat: number) {
  poiDialog.value = { lng, lat, name: '', category: POI_CATEGORIES[0].key }
}

// Enregistre le POI saisi dans le dialogue. Nom vide → libellé de la catégorie.
async function savePoiFromDialog() {
  const d = poiDialog.value
  if (!d) return
  const cat = POI_CATEGORIES.find((c) => c.key === d.category) ?? POI_CATEGORIES[0]
  const name = d.name.trim() || t(`profile.poi.${cat.labelKey}`)
  poiDialog.value = null
  const poi = await savedPoisStore.add({ name, category: cat.key, lng: d.lng, lat: d.lat, source: 'custom' })
  if (poi) installSavedPoiMarkers()
}

// Épingle un POI Overpass découvert : le sauvegarde dans la table `pois`.
async function savePlaceAsPoi(place: Place) {
  const cat = categoryForType(place.type)
  if (!cat) return
  const poi = await savedPoisStore.add({ name: place.name, category: cat.key, lng: place.lng, lat: place.lat, source: 'overpass' })
  if (poi) installSavedPoiMarkers()
}

// ─── Repères d'itinéraire (départ / arrivée / parking) ──────────────────────────
// Rendu permanent des repères posés à la main (routeStore.markers), déplaçables et
// éditables hors lecture seule. Réinstallés à chaque mutation (ajout / drag / édition
// / suppression) et au chargement d'un itinéraire (refreshRouteMarkers).

function clearRouteMarkers() {
  routeMarkerGroup.clear()
}

function installRouteMarkers() {
  clearRouteMarkers()
  if (!props.state.showMarkers) return
  const editable = !routeStore.readOnly.value
  routeStore.markers.value.forEach((marker, idx) => {
    // Le groupe réduit le repère quand on dézoome (comme les cols), via --wp-scale.
    const m = routeMarkerGroup.add(buildRouteMarkerEl(marker), [marker.lng, marker.lat], { anchor: 'bottom-left', draggable: editable })
    if (!m) return
    if (editable) {
      // Fige le déplacement de la carte pendant le drag et écrit la nouvelle position
      // dans le store à la fin (le tableau reste indexé comme au rendu).
      m.on('dragstart', () => { overClimbMarker = true; if (routeMarkerPopup) closeRouteMarkerPopup() })
      m.on('dragend', () => {
        const { lng, lat } = m.getLngLat()
        const cur = routeStore.markers.value[idx]
        if (cur) routeStore.markers.value[idx] = { ...cur, lng, lat }
        overClimbMarker = false
      })
    }
  })
}

function buildRouteMarkerEl(marker: { kind: string; lng: number; lat: number; label?: string; address?: string }) {
  const el = document.createElement('div')
  const meta = markerMeta(marker.kind)
  const icon = meta?.icon ?? 'fa-location-dot'
  const kindLabel = markerKindLabel(marker.kind)
  // Libellé toujours visible (pastille type « col ») : type + libellé libre éventuel.
  const text = marker.label ? `${escapeHtml(kindLabel)} · ${escapeHtml(marker.label)}` : escapeHtml(kindLabel)
  el.className = 'route-marker'
  el.style.color = meta?.color ?? '#6b7280'
  el.title = marker.label ? `${kindLabel} · ${marker.label}` : kindLabel
  el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i><span class="route-marker-label">${text}</span>`
  el.addEventListener('click', (ev) => {
    ev.stopPropagation()
    // Zoome raisonnablement sur le repère (sans jamais dézoomer) et ouvre le popup
    // (Google Maps / Street View, plus renommer / supprimer hors lecture seule).
    flyTo(marker.lng, marker.lat, Math.max(mapInstance?.getZoom() ?? 15, 15))
    showRouteMarkerPopup(marker)
  })
  el.addEventListener('mousedown', (ev) => ev.stopPropagation())
  el.addEventListener('mouseenter', () => { overClimbMarker = true; hideHoverMarker() })
  el.addEventListener('mouseleave', () => { overClimbMarker = false })
  return el
}

function closeRouteMarkerPopup() {
  if (routeMarkerPopup) { routeMarkerPopup.remove(); routeMarkerPopup = null }
}

// Popup d'un repère : titre = libellé (ou type), liens Google Maps / Street View (mêmes
// que les POI) et — hors lecture seule — actions renommer / supprimer. Retrouve le repère
// par identité de coordonnées.
function showRouteMarkerPopup(marker: { kind: string; lng: number; lat: number; label?: string; address?: string }) {
  if (!_maplibregl || !mapInstance) return
  closeRouteMarkerPopup()
  const title = marker.label ? `${markerKindLabel(marker.kind)} — ${marker.label}` : markerKindLabel(marker.kind)
  const addressRow = marker.address ? `<div class="place-popup-address">${escapeHtml(marker.address)}</div>` : ''
  const OFFSET = 0.00008
  const mapsUrl = googleMapsUrl(marker.lat + OFFSET, marker.lng + OFFSET)
  // Navigation Google Maps en voiture depuis la position courante vers le repère
  // (l'app mobile prend le relais du lien si elle est installée) : les repères sont
  // des points d'accès (parking, départ), on s'y rend en voiture.
  const dirUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${marker.lat},${marker.lng}`
  // Caméra Street View orientée depuis le tracé vers le repère (s'il y a un tracé chargé).
  const svUrl = streetViewUrl(marker.lat, marker.lng, bearingFromRoute(routeStore.geometry.value, marker.lng, marker.lat))
  const wrap = document.createElement('div')
  wrap.className = 'place-popup'
  const editActions = routeStore.readOnly.value ? '' : `
    <button type="button" class="place-popup-link place-popup-link--rename">
      <i class="fa-solid fa-pen" aria-hidden="true"></i>
      <span>${escapeHtml(t('routes.marker_edit_label'))}</span>
    </button>
    <button type="button" class="place-popup-link place-popup-link--address">
      <i class="fa-solid fa-location-dot" aria-hidden="true"></i>
      <span>${escapeHtml(t('routes.marker_edit_address'))}</span>
    </button>
    <button type="button" class="place-popup-link place-popup-link--delete">
      <i class="fa-solid fa-trash" aria-hidden="true"></i>
      <span>${escapeHtml(t('routes.marker_delete'))}</span>
    </button>`
  wrap.innerHTML = `
    ${popupHeaderHtml(title)}
    ${addressRow}
    ${editActions}
    ${popupLinkHtml({ href: mapsUrl, icon: 'fa-brands fa-google', label: 'Google Maps' })}
    ${popupLinkHtml({ href: dirUrl, icon: 'fa-solid fa-diamond-turn-right', label: t('routes.directions') })}
    ${popupLinkHtml({ href: svUrl, icon: 'fa-solid fa-street-view', label: t('routes.street_view'), className: 'place-popup-link--streetview' })}`
  routeMarkerPopup = new _maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
    .setLngLat([marker.lng, marker.lat])
    .setDOMContent(wrap)
    .addTo(mapInstance)
  wrap.querySelector('.place-popup-close')?.addEventListener('click', closeRouteMarkerPopup)
  wrap.querySelector('.place-popup-link--rename')?.addEventListener('click', () => {
    const label = window.prompt(t('routes.marker_label'), marker.label || '')
    if (label == null) return
    const idx = routeStore.markers.value.indexOf(marker as any)
    closeRouteMarkerPopup()
    if (idx < 0) return
    const clean = label.trim()
    const cur = routeStore.markers.value[idx]
    const { label: _oldLabel, ...rest } = cur
    routeStore.markers.value[idx] = clean ? { ...rest, label: clean } : rest
    installRouteMarkers()
  })
  wrap.querySelector('.place-popup-link--address')?.addEventListener('click', () => {
    const address = window.prompt(t('routes.marker_address'), marker.address || '')
    if (address == null) return
    const idx = routeStore.markers.value.indexOf(marker as any)
    closeRouteMarkerPopup()
    if (idx < 0) return
    const clean = address.trim()
    const cur = routeStore.markers.value[idx]
    const { address: _oldAddress, ...rest } = cur
    routeStore.markers.value[idx] = clean ? { ...rest, address: clean } : rest
    installRouteMarkers()
  })
  wrap.querySelector('.place-popup-link--delete')?.addEventListener('click', () => {
    const idx = routeStore.markers.value.indexOf(marker as any)
    closeRouteMarkerPopup()
    if (idx < 0) return
    routeStore.markers.value.splice(idx, 1)
    installRouteMarkers()
  })
}

// Sélectionne le mode d'édition (dropdown). Ferme les dialogues/popups de pose en
// cours pour repartir d'un état propre, et referme le menu.
function setEditMode(mode: EditMode) {
  editMode.value = mode
  openMenu.value = null
  if (mode !== 'poi') poiDialog.value = null
  if (mode !== 'marker') markerDialog.value = null
  // Quitter le mode mesure efface la mesure en cours : elle n'est ni enregistrée ni
  // visible ailleurs, la garder afficherait une ligne orpheline sur la carte.
  if (mode !== 'measure') clearMeasure()
}

// Ouvre le dialogue de création (type + libellé) au point cliqué en mode « poser ».
function openMarkerDialog(lng: number, lat: number) {
  markerDialog.value = { lng, lat, kind: MARKER_KINDS[0].kind, label: '' }
}

// Enregistre le repère saisi dans le dialogue et le rend immédiatement. L'adresse est
// détectée après coup (Nominatim /reverse) et ajoutée au repère quand elle arrive — la
// pose elle-même n'attend jamais le réseau.
async function saveMarkerFromDialog() {
  const d = markerDialog.value
  if (!d) return
  const label = d.label.trim()
  const marker = label ? { kind: d.kind, lng: d.lng, lat: d.lat, label } : { kind: d.kind, lng: d.lng, lat: d.lat }
  routeStore.markers.value.push(marker)
  markerDialog.value = null
  installRouteMarkers()
  const address = await reverseGeocode(d.lat, d.lng)
  if (!address) return
  const idx = routeStore.markers.value.indexOf(marker)
  if (idx < 0) return
  routeStore.markers.value[idx] = { ...routeStore.markers.value[idx], address }
  routeHistory.amend('markers')
  // Reconstruit les repères de la carte : le gestionnaire de clic posé par
  // installRouteMarkers() plus haut a capturé l'ancien objet (sans adresse) dans sa
  // closure, il faut le réinstaller pour qu'un clic ouvre la popup à jour.
  installRouteMarkers()
}

// ─── Selection markers ────────────────────────────────────────────────────────

function updateSelectionMarkers() {
  if (!_maplibregl || !mapInstance || selectionMarkerDragging) return
  if (!selectionStore.selectionRange.value || !selectionStore.cumDistKm.length || !routeStore.geometry.value.length) {
    if (selectionMarkerA) { selectionMarkerA.remove(); selectionMarkerA = null }
    if (selectionMarkerB) { selectionMarkerB.remove(); selectionMarkerB = null }
    selectionMarkerAKm = null; selectionMarkerBKm = null; return
  }
  const { startKm, endKm } = selectionStore.selectionRange.value
  const ptStart = routeStore.geometry.value[geomIdxForKm(startKm, selectionStore.cumDistKm)]
  const ptEnd = routeStore.geometry.value[geomIdxForKm(endKm, selectionStore.cumDistKm)]
  if (!ptStart || !ptEnd) return
  if (!selectionMarkerA) selectionMarkerA = makeSelectionMarker('start')
  if (!selectionMarkerB) selectionMarkerB = makeSelectionMarker('end')
  selectionMarkerAKm = startKm; selectionMarkerBKm = endKm
  selectionMarkerA.setLngLat([ptStart[0], ptStart[1]])
  selectionMarkerB.setLngLat([ptEnd[0], ptEnd[1]])
}

function makeSelectionMarker(kind: 'start' | 'end') {
  const el = document.createElement('div')
  el.className = 'sel-flag-marker'
  el.style.cssText = 'width:28px;height:36px;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.35));cursor:grab'
  el.innerHTML = flagSvg(kind)
  el.addEventListener('mouseenter', () => { overClimbMarker = true; hideHoverMarker() })
  el.addEventListener('mouseleave', () => { overClimbMarker = false })
  const marker = new _maplibregl.Marker({ element: el, anchor: 'bottom-left', draggable: true })
    .setLngLat([0, 0])
    .addTo(mapInstance)
  marker.on('dragstart', () => { selectionMarkerDragging = true })
  marker.on('drag', () => {
    const { lng: dLng, lat: dLat } = marker.getLngLat()
    let best = 0, bestDist = Infinity
    for (let i = 0; i < routeStore.geometry.value.length; i++) {
      const dx = routeStore.geometry.value[i][0] - dLng
      const dy = routeStore.geometry.value[i][1] - dLat
      const d = dx * dx + dy * dy
      if (d < bestDist) { bestDist = d; best = i }
    }
    const km = selectionStore.cumDistKm[best]
    if (km == null) return
    marker.setLngLat([routeStore.geometry.value[best][0], routeStore.geometry.value[best][1]])
    if (marker === selectionMarkerA) selectionMarkerAKm = km
    else selectionMarkerBKm = km
    const lo = Math.min(selectionMarkerAKm ?? km, selectionMarkerBKm ?? km)
    const hi = Math.max(selectionMarkerAKm ?? km, selectionMarkerBKm ?? km)
    selectionStore.selectionRange.value = { startKm: lo, endKm: hi }
    selectionStore.selectionPinned.value = true
    updateSelectionLayer()
  })
  marker.on('dragend', () => { selectionMarkerDragging = false; fitMapToSelection() })
  return marker
}

// ─── Fit to bounds ────────────────────────────────────────────────────────────

function fitMapToRoute() {
  if (!mapInstance || routeStore.geometry.value.length < 2) return
  const lngs = routeStore.geometry.value.map((c) => c[0])
  const lats = routeStore.geometry.value.map((c) => c[1])
  mapInstance.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 40, duration: 500 })
}

function fitMapToSelection() {
  if (!mapInstance || !selectionStore.selectionRange.value || !routeStore.geometry.value.length) return
  const i0 = geomIdxForKm(selectionStore.selectionRange.value.startKm, selectionStore.cumDistKm)
  const i1 = geomIdxForKm(selectionStore.selectionRange.value.endKm, selectionStore.cumDistKm)
  const slice = routeStore.geometry.value.slice(Math.min(i0, i1), Math.max(i0, i1) + 1)
  if (slice.length < 2) return
  const lngs = slice.map((c) => c[0]), lats = slice.map((c) => c[1])
  mapInstance.fitBounds([[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]], { padding: 60, duration: 500 })
}

function flyTo(lng: number, lat: number, zoom = 15) {
  mapInstance?.flyTo({ center: [lng, lat], zoom, duration: 600 })
}

function fitBounds(sw: [number, number], ne: [number, number], opts = {}) {
  mapInstance?.fitBounds([sw, ne], { padding: 40, duration: 0, ...opts })
}

// ─── Waypoints ────────────────────────────────────────────────────────────────

function recomputeWaypointGeomIndices() {
  waypointGeomIndices = assignWaypointGeomIndices(routeStore.waypoints.value, routeStore.geometry.value)
}

function atWaypointLimit(): boolean {
  if (routeStore.waypoints.value.length >= MAX_WAYPOINTS) {
    routeStore.error.value = t('routes.error_max_waypoints', { count: MAX_WAYPOINTS })
    return true
  }
  return false
}

function addWaypoint(lng: number, lat: number) {
  if (atWaypointLimit()) return
  const wps = routeStore.waypoints.value
  // Ergonomie : si le dernier point est libre, le nouveau l'est aussi par défaut,
  // jusqu'à ce qu'on rebascule le dernier point en point accroché à la route.
  const inheritFree = wps.length > 0 && wps[wps.length - 1].free === true && !wps[wps.length - 1].path
  routeStore.waypoints.value = [...wps, inheritFree ? { lng, lat, free: true } : { lng, lat }]
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

function removeWaypoint(idx: number) {
  routeStore.waypoints.value = routeStore.waypoints.value.filter((_, i) => i !== idx)
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

function moveWaypoint(from: number, to: number) {
  const wps = routeStore.waypoints.value
  if (from < 0 || from >= wps.length) return
  to = Math.max(0, Math.min(wps.length - 1, to))
  if (to === from) return
  const next = wps.slice()
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  routeStore.waypoints.value = next
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

function toggleWaypointFree(idx: number) {
  const wps = routeStore.waypoints.value
  if (idx < 0 || idx >= wps.length) return
  const next = wps.slice()
  next[idx] = { ...next[idx], free: !next[idx].free }
  delete next[idx].path
  delete next[idx].forks
  routeStore.waypoints.value = next
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

// Inverse le sens du parcours. Le drapeau `free` d'un point marque son tronçon
// ENTRANT comme droit (waypoint[i] → waypoint[i+1] droit ssi waypoint[i+1].free) :
// après inversion, on réaffecte les drapeaux pour que chaque tronçon garde sa nature
// (droit / routé) et que la géométrie soit préservée à l'identique. `uturn_ok`, lui,
// qualifie le point lui-même (et non un tronçon) : il le suit tel quel.
function reverseWaypoints() {
  const wps = routeStore.waypoints.value
  if (wps.length < 2) return
  const n = wps.length
  const reversed = wps.slice().reverse().map((w) => ({ lng: w.lng, lat: w.lat, ...(w.uturn_ok ? { uturn_ok: true } : {}) })) as Array<{ lng: number; lat: number; free?: boolean; uturn_ok?: boolean; path?: [number, number][]; forks?: number[][] }>
  // Le tronçon j du tableau inversé (reversed[j] → reversed[j+1]) correspond au
  // tronçon original (n-2-j) ; il est droit ssi l'ancien waypoint[n-1-j] était libre.
  for (let j = 0; j < n - 1; j++) {
    if (wps[n - 1 - j]?.free) reversed[j + 1].free = true
    const path = wps[n - 1 - j]?.path
    if (path) reversed[j + 1].path = [...path].reverse()
    const forks = wps[n - 1 - j]?.forks
    if (forks) reversed[j + 1].forks = forks
  }
  routeStore.waypoints.value = reversed
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

// Redéfinit le départ (ou l'arrivée) du parcours sur un point existant : le tableau
// de points est pivoté pour amener `startIdx` en tête, les autres gardant leur ordre
// relatif — d'où une simple renumérotation « en rond » (1→N décalés). Pensé pour les
// boucles : sur un tracé ouvert, le raccordement entre l'ancien dernier point et
// l'ancien premier devient un vrai tronçon, routé par BRouter au recalcul.
// Chaque point garde son drapeau `free` (qui qualifie son tronçon entrant, préservé
// par la rotation) ; seul le nouveau premier point perd le sien, désormais sans objet.
function rotateWaypointsToStart(startIdx: number) {
  const wps = routeStore.waypoints.value
  const n = wps.length
  if (n < 2) return
  const k = ((startIdx % n) + n) % n
  if (k === 0) return
  const next = [...wps.slice(k), ...wps.slice(0, k)]
  const first = { ...next[0] }
  delete first.free
  delete first.path
  delete first.forks
  next[0] = first
  routeStore.waypoints.value = next
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

// Remplace le tronçon entrant d'un point par le chemin swisstopo qui le relie au précédent.
async function followSwissPathTo(idx: number) {
  const wps = routeStore.waypoints.value
  const from = wps[idx - 1]
  const to = wps[idx]
  if (!from || !to) return
  deselectAll()
  routeStore.error.value = null
  try {
    const { path, forks } = await followSwissPath([from.lng, from.lat], [to.lng, to.lat])
    // Le tracé a pu changer pendant le chargement des tuiles.
    const current = routeStore.waypoints.value
    const at = current.indexOf(to)
    if (at < 1 || current[at - 1] !== from) return
    const next = current.slice()
    next[at] = { ...to, free: true, path, forks }
    routeStore.waypoints.value = next
    refreshWaypointMarkers()
    emit('waypoints-changed')
  } catch (e) {
    const reason = e instanceof SwissPathError ? e.reason : 'unavailable'
    routeStore.error.value = t(`routes.swiss_path_${reason}`)
  }
}

function addReturnTo(idx: number) {
  if (atWaypointLimit()) return
  const wps = routeStore.waypoints.value
  if (wps.length < 2 || idx >= wps.length - 1) return
  routeStore.waypoints.value = [...wps, { ...wps[idx] }]
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

// Rang d'insertion (index dans le tableau de waypoints) pour une arête donnée : le tronçon
// entre waypoint i et i+1 couvre les arêtes [wgi[i], wgi[i+1][, donc une arête dans ce
// tronçon s'insère en i+1. Sert à l'insertion ET à l'aperçu « Point N » au survol.
// Les index ne sont rafraîchis que par un routage réussi : on les recalcule ici pour ne
// pas dépendre d'un état obsolète (après un échec BRouter, l'insertion se bloquerait sinon
// en silence). Renvoie la fin du tableau si les index sont indisponibles.
function insertPositionForEdge(edgeIdx: number): number {
  recomputeWaypointGeomIndices()
  return waypointPosForEdge(edgeIdx, waypointGeomIndices, routeStore.waypoints.value.length)
}

// Insère un point à un rang donné (index dans le tableau de waypoints), aux coordonnées
// fournies. Cœur commun de l'insertion sur le tracé (« + », ou choix de passe).
function insertWaypointAt(insertAt: number, lng: number, lat: number) {
  const next = routeStore.waypoints.value.slice()
  next.splice(insertAt, 0, inheritsFree(next, insertAt) ? { lng, lat, free: true } : { lng, lat })
  routeStore.waypoints.value = next
  hideHoverMarker()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

// Insère un point à l'endroit exact du « + » (point projeté sur l'arête `edgeIdx`),
// dans le tronçon de waypoints qui contient cette arête.
function insertWaypointAtHover(hit: { lng: number; lat: number; edgeIdx: number }) {
  if (atWaypointLimit()) return
  insertWaypointAt(insertPositionForEdge(hit.edgeIdx), hit.lng, hit.lat)
}

// Passes candidates sous un point cliqué. Un tracé qui repasse au même endroit superpose
// plusieurs arêtes (souvent des sommets identiques, même voie OSM routée deux fois) au
// pixel près : chacune appartient à un tronçon de waypoints DIFFÉRENT, donc à un rang
// d'insertion différent. On regroupe les arêtes candidates (à quelques pixels du clic) par
// rang — une passe couvre plusieurs arêtes — en gardant l'arête la plus proche du clic, et
// on renvoie une entrée par passe : point projeté + rang d'insertion. Plusieurs entrées =
// ambiguïté à trancher par l'utilisateur.
function insertionCandidatesAt(
  point: { x: number; y: number },
): Array<{ lng: number; lat: number; insertAt: number; geomLo: number; geomHi: number }> {
  if (!mapInstance || routeStore.geometry.value.length < 2) return []
  const px = routeStore.geometry.value.map((pt) => mapInstance.project([pt[0], pt[1]]))
  recomputeWaypointGeomIndices()
  const passes = insertionPasses(px, point, waypointGeomIndices, routeStore.waypoints.value.length)
  // Retour en coordonnées géographiques : le point projeté vit sur l'arête, entre ses deux
  // sommets écran (une déprojection par passe, pas une par arête candidate). `geomLo`/`geomHi`
  // bornent le tronçon de géométrie qui recevrait le point (cf. waypointPosForEdge) — c'est ce
  // que le bouton œil de la popup de choix met en évidence.
  return passes.map(({ edgeIdx, t, insertAt }) => {
    const a = px[edgeIdx], b = px[edgeIdx + 1]
    const ll = mapInstance.unproject([a.x + t * (b.x - a.x), a.y + t * (b.y - a.y)])
    const geomLo = waypointGeomIndices[insertAt - 1] ?? edgeIdx
    const geomHi = waypointGeomIndices[insertAt] ?? edgeIdx + 1
    return { lng: ll.lng, lat: ll.lat, insertAt, geomLo, geomHi }
  })
}

function closeInsertChoicePopup() {
  if (insertChoicePopup) { insertChoicePopup.remove(); insertChoicePopup = null }
  clearInsertPreview()
}

// Efface la mise en évidence posée par le bouton œil de la popup de choix, s'il y en a une.
function clearInsertPreview() {
  if (insertPreviewIdx === null) return
  insertPreviewIdx = null
  selectionStore.selectionRange.value = null
  selectionStore.selectionPinned.value = false
  updateSelectionLayer()
}

// Met en évidence (ou éteint si déjà active) la voie du tronçon `geomLo`..`geomHi` — celui
// qui recevrait le point si on choisissait cette passe. Réutilise la sélection du graphe
// (même mécanisme que le survol d'un col) : `updateSelectionLayer` surligne sur la ligne
// d'AFFICHAGE dédoublée, donc la bonne voie parmi celles qui se superposent ici.
function toggleInsertPreview(i: number, cand: { geomLo: number; geomHi: number }) {
  if (insertPreviewIdx === i) { clearInsertPreview(); return }
  const startKm = selectionStore.cumDistKm[cand.geomLo]
  const endKm = selectionStore.cumDistKm[cand.geomHi]
  if (startKm == null || endKm == null) return
  insertPreviewIdx = i
  selectionStore.selectionRange.value = { startKm, endKm }
  selectionStore.selectionPinned.value = true
  updateSelectionLayer()
}

// Popup de choix quand plusieurs passes se superposent sous le clic : un bouton par passe,
// libellé par le numéro du point qui serait créé, et un bouton œil pour mettre en évidence
// sur la carte le tronçon correspondant (utile pour distinguer des voies confondues au clic).
function showInsertChoicePopup(cands: Array<{ lng: number; lat: number; insertAt: number; geomLo: number; geomHi: number }>) {
  if (!_maplibregl || !mapInstance || !cands.length) return
  closeInsertChoicePopup()
  const anchor = cands[0]
  const wrap = document.createElement('div')
  wrap.className = 'place-popup insert-choice-popup'
  const rows = cands.map((c, i) =>
    `<div class="insert-choice-row">
       <button type="button" class="wp-tooltip-action insert-choice-btn" data-i="${i}">
         <i class="fa-solid fa-location-dot" aria-hidden="true"></i>
         <span>${cands.length > 1 ? t('routes.insert_as_point', { n: c.insertAt + 1 }) : t('routes.insert_between')}</span>
       </button>
       ${cands.length > 1 ? `<button type="button" class="insert-choice-eye" data-i="${i}" aria-label="${t('routes.insert_choice_preview')}" title="${t('routes.insert_choice_preview')}">
         <i class="fa-regular fa-eye" aria-hidden="true"></i>
       </button>` : ''}
     </div>`).join('') + `<div class="insert-choice-row">
       <button type="button" class="wp-tooltip-action insert-choice-end">
         <i class="fa-solid fa-right-left" aria-hidden="true"></i>
         <span>${t('routes.insert_at_end')}</span>
       </button>
     </div>`
  wrap.innerHTML = `
    <div class="place-popup-header">
      <span class="place-popup-name">${t(cands.length > 1 ? 'routes.insert_choice_title' : 'routes.insert_choice_title_single')}</span>
      <button type="button" class="place-popup-close" aria-label="${t('routes.close')}">×</button>
    </div>
    ${rows}
  `
  insertChoicePopup = new _maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
    .setLngLat([anchor.lng, anchor.lat])
    .setDOMContent(wrap)
    .addTo(mapInstance)
  wrap.querySelector('.place-popup-close')?.addEventListener('click', closeInsertChoicePopup)
  wrap.querySelectorAll('.insert-choice-btn').forEach((btn) => {
    btn.addEventListener('click', (ev: any) => {
      ev.stopPropagation()
      const c = cands[Number((ev.currentTarget as HTMLElement).dataset.i)]
      if (c) insertWaypointAt(c.insertAt, c.lng, c.lat)
      closeInsertChoicePopup()
    })
  })
  wrap.querySelector('.insert-choice-end')?.addEventListener('click', (ev: any) => {
    ev.stopPropagation()
    addWaypoint(anchor.lng, anchor.lat)
    closeInsertChoicePopup()
  })
  const eyeButtons = wrap.querySelectorAll('.insert-choice-eye')
  eyeButtons.forEach((btn) => {
    btn.addEventListener('click', (ev: any) => {
      ev.stopPropagation()
      const i = Number((ev.currentTarget as HTMLElement).dataset.i)
      const c = cands[i]
      if (!c) return
      toggleInsertPreview(i, c)
      eyeButtons.forEach((b, bi) => b.classList.toggle('insert-choice-eye--active', bi === insertPreviewIdx))
    })
  })
}

// Insère un point quelconque (POI ou clic droit) dans le tracé, au plus proche : on
// repère le sommet de la géométrie routée le plus proche du point, puis le tronçon de
// waypoints auquel il appartient, et on insère le nouveau point dans ce tronçon. Sans
// tracé encore routé (moins de deux points, ou index pas à jour), on ajoute à la fin.
function insertWaypointSmart(lng: number, lat: number) {
  if (atWaypointLimit()) return
  recomputeWaypointGeomIndices()
  const wps = routeStore.waypoints.value
  const geom = routeStore.geometry.value
  if (wps.length < 2 || geom.length < 2 || waypointGeomIndices.length !== wps.length) {
    addWaypoint(lng, lat)
    return
  }
  const nearIdx = nearestGeomIndex([lng, lat], geom).idx
  const insertAt = waypointPosForVertex(nearIdx, waypointGeomIndices, wps.length)
  const next = wps.slice()
  next.splice(insertAt, 0, inheritsFree(next, insertAt) ? { lng, lat, free: true } : { lng, lat })
  routeStore.waypoints.value = next
  deselectAll()
  refreshWaypointMarkers()
  emit('waypoints-changed')
}

function nearestGeomIndexAt(point: { x: number; y: number }) {
  if (!mapInstance || !routeStore.geometry.value.length) return null
  const features = mapInstance.queryRenderedFeatures(
    [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]],
    { layers: ['builder-route-line', 'builder-route-straight-line', BASE_LAYER] },
  )
  if (!features.length) return null
  let best = -1, bestDist = Infinity
  for (let i = 0; i < routeStore.geometry.value.length; i++) {
    const pt = routeStore.geometry.value[i]
    const px = mapInstance.project([pt[0], pt[1]])
    const dx = px.x - point.x, dy = px.y - point.y
    const d = dx * dx + dy * dy
    if (d < bestDist) { bestDist = d; best = i }
  }
  return best >= 0 ? best : null
}

// Renvoie le point du tracé le plus proche du curseur, projeté sur l'arête (et non snappé
// au sommet de géométrie le plus proche) : { lng, lat, edgeIdx, vertexIdx }. edgeIdx est
// l'arête geom[j]→geom[j+1] sur laquelle tombe la projection ; vertexIdx le sommet le plus
// proche (pour le surlignage du graphe via hoverIdx). Le « + » suit ainsi la ligne en
// continu, y compris sur les tronçons droits dépourvus de sommets intermédiaires (où il
// sautait auparavant d'un point à l'autre, « par grille »). Gardé par queryRenderedFeatures
// pour ne réagir qu'au survol réel du tracé.
function nearestPointOnRouteAt(point: { x: number; y: number }) {
  if (!mapInstance || routeStore.geometry.value.length < 2) return null
  const features = mapInstance.queryRenderedFeatures(
    [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]],
    { layers: ['builder-route-line', 'builder-route-straight-line', BASE_LAYER] },
  )
  if (!features.length) return null
  const geom = routeStore.geometry.value
  const px = geom.map((pt) => mapInstance.project([pt[0], pt[1]]))
  let bestEdge = -1, bestT = 0, bestDist = Infinity
  for (let j = 0; j < px.length - 1; j++) {
    const a = px[j], b = px[j + 1]
    const vx = b.x - a.x, vy = b.y - a.y
    const len2 = vx * vx + vy * vy
    let t = len2 > 0 ? ((point.x - a.x) * vx + (point.y - a.y) * vy) / len2 : 0
    if (t < 0) t = 0; else if (t > 1) t = 1
    const cx = a.x + t * vx, cy = a.y + t * vy
    const dx = cx - point.x, dy = cy - point.y
    const d = dx * dx + dy * dy
    if (d < bestDist) { bestDist = d; bestEdge = j; bestT = t }
  }
  if (bestEdge < 0) return null
  const a = px[bestEdge], b = px[bestEdge + 1]
  const ll = mapInstance.unproject([a.x + bestT * (b.x - a.x), a.y + bestT * (b.y - a.y)])
  const vertexIdx = bestT < 0.5 ? bestEdge : bestEdge + 1
  return { lng: ll.lng, lat: ll.lat, edgeIdx: bestEdge, vertexIdx }
}

function isNearWaypoint(point: { x: number; y: number }) {
  if (!mapInstance) return false
  const TOL = 22
  for (const w of routeStore.waypoints.value) {
    const px = mapInstance.project([w.lng, w.lat])
    const dx = px.x - point.x, dy = px.y - point.y
    if (dx * dx + dy * dy <= TOL * TOL) return true
  }
  return false
}

// ─── Waypoint markers ─────────────────────────────────────────────────────────

function selectWaypoint(idx: number) {
  waypointMarkers.forEach((m, i) => {
    if (!m) return
    const el = m.getElement()
    el.classList.remove('wp-marker--selected')
    el.style.zIndex = i === idx ? '9999' : '1'
  })
  if (selectedWpIdx === idx) {
    selectedWpIdx = -1
    waypointMarkers.forEach((m) => { if (m) m.getElement().style.zIndex = '' })
    regroupWaypointMarkers()
    return
  }
  selectedWpIdx = idx
  if (waypointMarkers[idx]) {
    const el = waypointMarkers[idx].getElement()
    el.classList.add('wp-marker--selected')
    el.style.zIndex = '9999'
  }
  // Le point sélectionné doit rester visible : il prend la tête de son amas.
  regroupWaypointMarkers()
}

function deselectAll() {
  waypointMarkers.forEach((m) => {
    if (!m) return
    m.getElement().classList.remove('wp-marker--selected')
    m.getElement().style.zIndex = ''
  })
  selectedWpIdx = -1
  regroupWaypointMarkers()
}

// Écart écran en deçà duquel deux points sont regroupés. Volontairement la MOITIÉ du
// diamètre d'un marqueur (.wp-marker fait 28 px, mis à l'échelle par --wp-scale) : on tolère
// qu'ils se chevauchent à moitié plutôt que d'exiger qu'ils ne se touchent pas. Un seuil
// deux fois plus petit sépare les points un niveau de zoom entier plus tôt — chaque niveau
// double les distances à l'écran. Deux disques à demi superposés restent distincts et
// cliquables ; en deçà, les numéros deviennent illisibles et regrouper reprend son intérêt.
const CLUSTER_GAP_PX = 13

// Regroupement à l'écran des points de passage. En dézoomant, plusieurs points tombent sur
// les mêmes pixels : le marqueur dessiné en dernier masquait alors purement et simplement
// les autres, sans que rien ne le signale — on croyait voir un point là où il y en avait
// cinq, et on ne pouvait attraper que celui du dessus. On n'en affiche donc plus qu'un par
// amas, portant le nombre de points qu'il représente ; les autres réapparaissent en zoomant.
//
// Les marqueurs ne sont pas reconstruits (leurs tooltips sont lourdes) : on ne fait
// qu'ajouter ou retirer une classe et un attribut. Le regroupement ne dépendant que de la
// caméra, il est recalculé à chaque fin de mouvement.
// Représentant de chaque marqueur dans son amas (−1 s'il est lui-même affiché), tel que
// rendu par le dernier regroupWaypointMarkers. Lu au clic pour retrouver les points cachés.
let waypointMergedInto: number[] = []

function regroupWaypointMarkers() {
  if (!mapInstance || !waypointMarkers.length) return
  const scale = parseFloat(mapInstance.getContainer().style.getPropertyValue(MARKER_SCALE_VAR) || '1')
  const pts = waypointMarkers.map((m) => (m ? mapInstance.project(m.getLngLat()) : null))
  // Le point sélectionné (tooltip ouverte) est prioritaire : il représente son amas au lieu
  // d'être masqué par un voisin, sinon la tooltip disparaîtrait sous le curseur.
  const { mergedInto, hides } = mergeOverlappingMarkers(pts, CLUSTER_GAP_PX * (scale || 1), selectedWpIdx)
  waypointMergedInto = mergedInto
  waypointMarkers.forEach((m, i) => {
    if (!m) return
    const el = m.getElement() as HTMLElement
    el.classList.toggle('wp-marker--merged', mergedInto[i] >= 0)
    // Nombre total de points de l'amas (lui compris), pas seulement ceux qu'il cache — un
    // badge « +2 » sur trois points superposés se lisait comme deux points en plus du numéro
    // déjà visible, pas comme la taille de l'amas.
    if (hides[i] > 0) {
      el.dataset.merged = String(hides[i] + 1)
    } else {
      delete el.dataset.merged
      // Un marqueur qui vient de perdre la tête de son amas (zoom, déplacement) garde sinon
      // le dernier chiffre affiché par le défilement (tickClusterCycle) au lieu du sien —
      // deux points fraîchement séparés pouvaient alors afficher le même numéro.
      clusterCyclePos.delete(i)
      const textEl = el.querySelector('.wp-marker-num-text') as HTMLElement | null
      if (textEl) textEl.textContent = String(i + 1)
    }
  })
}

// ─── Défilement des numéros d'un amas ──────────────────────────────────────────
// Le badge dit combien de points l'amas cache, mais pas LESQUELS : on fait défiler en
// continu le numéro affiché sur le marqueur parmi tous ceux de l'amas, pour qu'on puisse
// les repérer d'un coup d'œil sans avoir à zoomer. Le clic garde son rôle habituel
// (zoomer jusqu'à séparation, cf. activateWaypoint) — le défilement est purement passif.
const CLUSTER_CYCLE_MS = 1400
let clusterCycleTimer: ReturnType<typeof setInterval> | null = null
// Rang courant (dans l'amas trié par index) affiché par chaque marqueur représentant un
// amas — clé : index du marqueur, valeur : rang. Vidée à chaque reconstruction des
// marqueurs pour ne jamais pointer sur un amas dont la composition a changé entretemps.
let clusterCyclePos = new Map<number, number>()

function startClusterCycle() {
  if (clusterCycleTimer !== null || REDUCED_MOTION) return
  clusterCycleTimer = setInterval(tickClusterCycle, CLUSTER_CYCLE_MS)
}

function stopClusterCycle() {
  if (clusterCycleTimer === null) return
  clearInterval(clusterCycleTimer)
  clusterCycleTimer = null
}

function tickClusterCycle() {
  waypointMarkers.forEach((m, i) => {
    if (!m) return
    const el = m.getElement() as HTMLElement
    if (!el.dataset.merged) return  // pas (ou plus) la tête d'un amas
    const members = clusterMembers(i).sort((a, b) => a - b)
    if (members.length < 2) return
    const pos = ((clusterCyclePos.get(i) ?? members.indexOf(i)) + 1) % members.length
    clusterCyclePos.set(i, pos)
    // On ne fait fondre que le CHIFFRE (span interne) : le disque reste plein en
    // permanence, seul son contenu change — sans quoi le point semblait disparaître à
    // chaque bascule plutôt que simplement changer de numéro.
    const textEl = el.querySelector('.wp-marker-num-text') as HTMLElement | null
    if (!textEl) return
    textEl.classList.add('wp-marker-num-text--fade')
    setTimeout(() => {
      textEl.textContent = String(members[pos] + 1)
      textEl.classList.remove('wp-marker-num-text--fade')
    }, 180)
  })
}

// Nombre de niveaux de zoom qu'un clic sur un amas peut franchir d'un coup. Deux points
// rigoureusement confondus ne se sépareront jamais : mieux vaut avancer par paliers que
// foncer au zoom maximal pour rien. Un amas qui résiste se re-clique.
const CLUSTER_ZOOM_STEP = 4

// Clic (ou tap) sur un point de passage. Sur un marqueur d'amas, ouvrir la tooltip du seul
// point visible n'aurait guère de sens : on zoome sur l'amas jusqu'à ce que ses points se
// séparent. Le badge disparaît alors de lui-même et le clic reprend son rôle normal.
// Indices des points que le marqueur `idx` représente à l'écran, lui compris : un seul
// élément s'il est isolé, tout son amas s'il en cache d'autres.
function clusterMembers(idx: number): number[] {
  const n = routeStore.waypoints.value.length
  if (waypointMergedInto.length !== n) return [idx]
  const members = [idx]
  for (let i = 0; i < n; i++) if (waypointMergedInto[i] === idx) members.push(i)
  return members
}

function activateWaypoint(idx: number) {
  if (!mapInstance) return
  // Point déjà ouvert : le clic le referme, comme partout ailleurs. Un amas dont la tooltip
  // est ouverte (on a dézoomé après l'avoir sélectionné) resterait sinon impossible à fermer
  // autrement que par sa croix.
  if (selectedWpIdx === idx) { selectWaypoint(idx); return }
  const members = clusterMembers(idx)
  if (members.length < 2) { selectWaypoint(idx); return }
  const lls = members.map((i) => waypointMarkers[i].getLngLat())
  const lngs = lls.map((l) => l.lng), lats = lls.map((l) => l.lat)
  // Marge proportionnée à la carte : 80 px de chaque côté n'ont pas de sens sur la vue
  // réduite d'un téléphone.
  const box = mapInstance.getContainer()
  const pad = Math.max(20, Math.min(80, Math.floor(Math.min(box.clientWidth, box.clientHeight) / 6)))
  mapInstance.fitBounds(
    [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
    { padding: pad, maxZoom: mapInstance.getZoom() + CLUSTER_ZOOM_STEP, duration: 500 },
  )
}

async function copyCoords(btn: HTMLElement, text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
    document.body.appendChild(ta); ta.select()
    try { document.execCommand('copy') } catch { /* ignore */ }
    document.body.removeChild(ta)
  }
  const icon = btn.querySelector('i')
  if (icon) {
    icon.classList.replace('fa-regular', 'fa-solid')
    icon.classList.replace('fa-copy', 'fa-check')
    icon.classList.add('wp-tooltip-coords--copied')
    setTimeout(() => {
      icon.classList.replace('fa-check', 'fa-copy')
      icon.classList.replace('fa-solid', 'fa-regular')
      icon.classList.remove('wp-tooltip-coords--copied')
    }, 1200)
  }
}

// Sections repliables de la tooltip d'un point (accordéon). L'état ouvert/fermé est
// mémorisé le temps de la session : les marqueurs sont reconstruits à chaque changement
// de tracé, sans quoi tout se replierait à la moindre action.
const wpOpenSections = new Set<string>(['common'])

function wpTooltipSection(key: string, label: string, bodyHtml: string, open: boolean): string {
  if (!bodyHtml.trim()) return ''
  return `<details class="wp-tooltip-group" data-section="${key}"${open ? ' open' : ''}>
    <summary class="wp-tooltip-group-summary">
      <i class="fa-solid fa-chevron-right wp-tooltip-group-chevron" aria-hidden="true"></i>
      <span>${label}</span>
    </summary>
    <div class="wp-tooltip-group-body">${bodyHtml}</div>
  </details>`
}

function refreshWaypointMarkers() {
  if (!_maplibregl || !mapInstance) return
  waypointMarkers.forEach((m) => m.remove()); waypointMarkers.length = 0
  clusterCyclePos.clear()
  selectedWpIdx = -1
  if (!props.state.showWaypoints) return
  // Lecture seule (vue partagée) : on affiche les mêmes marqueurs numérotés et leur
  // tooltip informatif (coordonnées, Google Maps, Street View, Komoot), mais sans les
  // éléments d'édition (déplacement, réordonnancement, inversion, libération, suppression).
  const ro = routeStore.readOnly.value
  // Place chaque marqueur sur la voie de son passage là où le tracé se dédouble
  // (waypointDisplayPos) : il faut pour cela savoir à quel sommet de la géométrie chaque
  // point correspond. Sur le chemin normal (recomputeRoute) les index viennent d'être
  // recalculés ; on ne refait le calcul — une programmation dynamique sur toute la
  // géométrie — que s'ils sont manifestement périmés.
  if (displayHasOffset && waypointGeomIndices.length !== routeStore.waypoints.value.length) {
    recomputeWaypointGeomIndices()
  }
  routeStore.waypoints.value.forEach((w, idx) => {
    const el = document.createElement('div')
    el.className = w.free ? 'wp-marker wp-marker--free' : 'wp-marker'
    const isLast = idx === routeStore.waypoints.value.length - 1
    const isFirst = idx === 0
    const komootNeighbors = [
      idx > 0 ? routeStore.waypoints.value[idx - 1] : null,
      w,
      idx < routeStore.waypoints.value.length - 1 ? routeStore.waypoints.value[idx + 1] : null,
    ].filter(Boolean)
    const komootPoints = komootNeighbors.map((p: any, i) => `p[${i}][loc]=${p.lat},${p.lng}`).join('&')
    const komootUrl = `https://www.komoot.com/plan/@${w.lat},${w.lng},13z?sport=touringbicycle&${komootPoints}`
    // Caméra Street View orientée dans le sens de parcours du tracé à ce waypoint.
    const svUrl = streetViewUrl(w.lat, w.lng, bearingAlongRoute(routeStore.geometry.value, w.lng, w.lat))

    const setStartBtn = isFirst ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--set-start">
      <i class="fa-solid fa-flag-checkered fa-flip-horizontal" aria-hidden="true"></i>
      <span>${t('routes.set_as_start')}</span>
    </button>`
    const setFinishBtn = isLast ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--set-finish">
      <i class="fa-solid fa-flag-checkered" aria-hidden="true"></i>
      <span>${t('routes.set_as_finish')}</span>
    </button>`
    const reverseBtn = `<button type="button" class="wp-tooltip-action wp-tooltip-action--reverse">
      <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
      <span>${t('routes.reverse_route')}</span>
    </button>`
    const returnBtn = isLast ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--return">
      <i class="fa-solid fa-right-left" aria-hidden="true"></i>
      <span>${t('routes.return_via_same_route')}</span>
    </button>`
    const freeBtn = `<button type="button" class="wp-tooltip-action wp-tooltip-action--free">
      <i class="fa-solid fa-bezier-curve" aria-hidden="true"></i>
      <span>${w.free ? t('routes.anchor_to_road') : t('routes.make_free')}</span>
    </button>`
    const swissBtn = idx === 0 ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--swisspath">
      <i class="fa-solid fa-route" aria-hidden="true"></i>
      <span>${t('routes.follow_swiss_path')}</span>
    </button>`
    const deleteBtn = `<button type="button" class="wp-tooltip-action wp-tooltip-action--delete">
      <i class="fa-solid fa-trash" aria-hidden="true"></i>
      <span>${t('routes.remove_waypoint')}</span>
    </button>`
    const gmapsBtn = `<a class="wp-tooltip-action" href="${googleMapsUrl(w.lat, w.lng)}" target="_blank" rel="noopener noreferrer">
      <i class="fa-brands fa-google" aria-hidden="true"></i>
      <span>Google Maps</span>
    </a>`
    const streetViewBtn = `<a class="wp-tooltip-action wp-tooltip-action--streetview" href="${svUrl}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-street-view" aria-hidden="true"></i>
      <span>${t('routes.street_view')}</span>
    </a>`
    const osmBtn = `<a class="wp-tooltip-action" href="${osmUrl(w.lat, w.lng)}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-map" aria-hidden="true"></i>
      <span>OpenStreetMap</span>
    </a>`
    const komootBtn = `<a class="wp-tooltip-action wp-tooltip-action--komoot" href="${komootUrl}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-person-biking" aria-hidden="true"></i>
      <span>Komoot</span>
    </a>`
    const osmEditBtn = `<a class="wp-tooltip-action" href="${osmEditUrl(w.lat, w.lng)}" target="_blank" rel="noopener noreferrer">
      <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
      <span>${t('routes.osm_edit')}</span>
    </a>`
    const coordsRow = `<div class="wp-tooltip-coords-row">
      <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${w.lat.toFixed(6)}" title="${t('routes.copy_latitude')}">
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lat</span>${w.lat.toFixed(6)}</span>
      </button>
      <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${w.lng.toFixed(6)}" title="${t('routes.copy_longitude')}">
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lng</span>${w.lng.toFixed(6)}</span>
      </button>
    </div>`

    // Groupe « Courant » : les actions les plus fréquentes, ouvert par défaut. Le demi-tour
    // assumé n'y est pas — il se gère dans l'alerte de virages suspects (cf. RouteBuilder.vue).
    const commonBody = `
      ${ro ? '' : returnBtn + freeBtn + swissBtn}
      ${gmapsBtn}
      ${streetViewBtn}
      ${osmBtn}`

    // Groupe « Autres » : replié par défaut. « Supprimer » n'y est pas — il reste
    // toujours visible sous les deux groupes.
    const moreBody = `
      ${ro ? '' : setStartBtn + setFinishBtn + reverseBtn}
      ${komootBtn}
      ${osmEditBtn}
      ${coordsRow}`

    el.innerHTML = `
      <div class="wp-tooltip">
        <div class="wp-tooltip-header">
          <span class="wp-tooltip-title">Point&nbsp;${ro ? (idx + 1) : `<input type="number" class="wp-tooltip-num-input" min="1" max="${routeStore.waypoints.value.length}" value="${idx + 1}" title="${t('routes.reorder_waypoint')}" />`}</span>
          <button type="button" class="wp-tooltip-close" aria-label="Fermer">×</button>
        </div>
        ${wpTooltipSection('common', t('routes.wp_group_common'), commonBody, wpOpenSections.has('common'))}
        ${wpTooltipSection('more', t('routes.wp_group_more'), moreBody, wpOpenSections.has('more'))}
        ${ro ? '' : deleteBtn}
        <div class="wp-tooltip-arrow"></div>
      </div>
      <span class="wp-marker-num"><span class="wp-marker-num-text">${idx + 1}</span></span>
    `
    const marker = new _maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(waypointDisplayPos(idx, w)).addTo(mapInstance)
    if (!ro) attachWaypointDrag(el, marker, idx)
    el.addEventListener('click', (ev: any) => {
      ev.stopPropagation()
      if (suppressNextWpClick) { suppressNextWpClick = false; return }
      if (ev.target.closest('.wp-tooltip')) return
      activateWaypoint(idx)
    })
    el.querySelector('.wp-tooltip-close')!.addEventListener('click', (ev: any) => { ev.stopPropagation(); deselectAll() })
    el.querySelectorAll('.wp-tooltip-group').forEach((d) => {
      d.addEventListener('toggle', () => {
        const key = (d as HTMLElement).dataset.section
        if (!key) return
        if ((d as HTMLDetailsElement).open) wpOpenSections.add(key)
        else wpOpenSections.delete(key)
      })
    })
    // Actions purement informatives : présentes aussi en lecture seule (vue partagée).
    el.querySelectorAll('.wp-tooltip-action:not(.wp-tooltip-action--delete):not(.wp-tooltip-action--free):not(.wp-tooltip-action--swisspath):not(.wp-tooltip-action--copy):not(.wp-tooltip-action--reverse):not(.wp-tooltip-action--set-start):not(.wp-tooltip-action--set-finish)').forEach((a) => {
      a.addEventListener('click', (ev: any) => { ev.stopPropagation(); deselectAll() })
    })
    el.querySelectorAll('.wp-tooltip-action--copy').forEach((btn) => {
      btn.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault()
        const el = ev.currentTarget as HTMLElement
        copyCoords(el, el.dataset.coord || '')
      })
    })
    if (!ro) {
      // Réordonnancement et actions d'édition : uniquement dans l'éditeur.
      const numInput = el.querySelector('.wp-tooltip-num-input') as HTMLInputElement
      const commitNum = () => {
        const v = parseInt(numInput.value, 10)
        const total = routeStore.waypoints.value.length
        if (!Number.isFinite(v)) { numInput.value = String(idx + 1); return }
        const target = Math.max(1, Math.min(total, v)) - 1
        if (target === idx) { numInput.value = String(idx + 1); return }
        moveWaypoint(idx, target)
      }
      numInput.addEventListener('click', (ev) => ev.stopPropagation())
      numInput.addEventListener('mousedown', (ev) => ev.stopPropagation())
      numInput.addEventListener('keydown', (ev: KeyboardEvent) => {
        ev.stopPropagation()
        if (ev.key === 'Enter') { ev.preventDefault(); numInput.blur() }
        else if (ev.key === 'Escape') { numInput.value = String(idx + 1); numInput.blur() }
      })
      numInput.addEventListener('change', commitNum)
      el.querySelector('.wp-tooltip-action--free')!.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); toggleWaypointFree(idx)
      })
      el.querySelector('.wp-tooltip-action--swisspath')?.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); followSwissPathTo(idx)
      })
      el.querySelector('.wp-tooltip-action--reverse')!.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); reverseWaypoints()
      })
      el.querySelector('.wp-tooltip-action--set-start')?.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); rotateWaypointsToStart(idx)
      })
      el.querySelector('.wp-tooltip-action--set-finish')?.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); rotateWaypointsToStart(idx + 1)
      })
      el.querySelector('.wp-tooltip-action--return')?.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); addReturnTo(idx)
      })
      el.querySelector('.wp-tooltip-action--delete')!.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault(); removeWaypoint(idx)
      })
      el.addEventListener('contextmenu', (ev: any) => { ev.preventDefault(); ev.stopPropagation(); removeWaypoint(idx) })
    }
    waypointMarkers.push(marker)
  })
  regroupWaypointMarkers()
}

// Fin d'un glisser-déposer de marqueur. Un marqueur d'amas représente plusieurs points
// empilés : on les emmène TOUS, du même écart. N'emporter que celui du dessus disloquerait
// l'amas en silence — on croit déplacer ce qu'on voit, c'est-à-dire l'ensemble, et les
// points restés en arrière ne réapparaîtraient qu'en zoomant, le tracé déjà refait.
// Le point saisi, lui, atterrit exactement sous le curseur.
function dropWaypointAt(idx: number, lng: number, lat: number, members: number[] = clusterMembers(idx)) {
  const wps = routeStore.waypoints.value
  const from = wps[idx]
  if (!from) return
  const dLng = lng - from.lng, dLat = lat - from.lat
  const next = wps.slice()
  for (const i of members) {
    next[i] = { ...next[i], lng: next[i].lng + dLng, lat: next[i].lat + dLat }
  }
  routeStore.waypoints.value = next
  emit('waypoints-changed')
}

// Pendant un glisser, relance le routage toutes les secondes avec la position courante
// (`push` ne fait rien si le curseur n'a pas bougé depuis). Renvoie la fonction d'arrêt.
// recomputeRoute annule le calcul précédent : un routage lent ne s'empile pas.
const LIVE_REROUTE_MS = 1000
function startLiveReroute(push: () => void): () => void {
  const timer = setInterval(push, LIVE_REROUTE_MS)
  return () => clearInterval(timer)
}

function attachWaypointDrag(el: HTMLElement, marker: any, idx: number) {
  // Clic molette : bascule le point entre libre et ancré à la route.
  el.addEventListener('auxclick', (ev: MouseEvent) => {
    if (ev.button !== 1) return
    if ((ev.target as Element).closest('.wp-tooltip')) return
    ev.preventDefault(); ev.stopPropagation()
    toggleWaypointFree(idx)
  })

  el.addEventListener('mousedown', (ev: MouseEvent) => {
    // Bouton du milieu : empêche le défilement automatique du navigateur.
    if (ev.button === 1 && !(ev.target as Element).closest('.wp-tooltip')) ev.preventDefault()
    if (ev.button !== 0) return
    if ((ev.target as Element).closest('.wp-tooltip')) return
    ev.preventDefault(); ev.stopPropagation()
    let moved = false
    // Membres figés au départ : le rerouting périodique déplace les points en cours de route,
    // l'amas ne doit pas être recalculé sur leurs positions intermédiaires.
    const members = clusterMembers(idx)
    let cur: { lng: number; lat: number } | null = null
    let pushed: { lng: number; lat: number } | null = null
    const stopLive = startLiveReroute(() => {
      if (!cur || cur === pushed) return
      pushed = cur
      dropWaypointAt(idx, cur.lng, cur.lat, members)
    })
    mapInstance.dragPan.disable()
    mapInstance.getCanvas().style.cursor = 'grabbing'
    el.style.cursor = 'grabbing'
    const onMove = (e: MouseEvent) => {
      moved = true
      const rect = mapInstance.getContainer().getBoundingClientRect()
      const ll = mapInstance.unproject([e.clientX - rect.left, e.clientY - rect.top])
      cur = { lng: ll.lng, lat: ll.lat }
      // Le marqueur est recréé à chaque routage : on relit le courant.
      ;(waypointMarkers[idx] ?? marker).setLngLat([ll.lng, ll.lat])
    }
    const onUp = () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      stopLive()
      mapInstance.dragPan.enable()
      mapInstance.getCanvas().style.cursor = 'crosshair'
      el.style.cursor = ''
      if (!moved) return
      suppressNextMapClick = true
      suppressNextWpClick = true
      setTimeout(() => { suppressNextMapClick = false; suppressNextWpClick = false }, 50)
      if (cur) dropWaypointAt(idx, cur.lng, cur.lat, members)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  })

  el.addEventListener('touchstart', (ev: TouchEvent) => {
    if ((ev.target as Element).closest('.wp-tooltip')) return
    if (ev.touches.length !== 1) return
    ev.preventDefault(); ev.stopPropagation()
    const startTouch = ev.touches[0]
    let moved = false
    const members = clusterMembers(idx)
    let cur: { lng: number; lat: number } | null = null
    let pushed: { lng: number; lat: number } | null = null
    const stopLive = startLiveReroute(() => {
      if (!cur || cur === pushed) return
      pushed = cur
      dropWaypointAt(idx, cur.lng, cur.lat, members)
    })
    mapInstance.dragPan.disable()
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      e.preventDefault()
      const touch = e.touches[0]
      const dx = touch.clientX - startTouch.clientX, dy = touch.clientY - startTouch.clientY
      if (!moved && dx * dx + dy * dy < 25) return
      moved = true
      const rect = mapInstance.getContainer().getBoundingClientRect()
      const ll = mapInstance.unproject([touch.clientX - rect.left, touch.clientY - rect.top])
      cur = { lng: ll.lng, lat: ll.lat }
      ;(waypointMarkers[idx] ?? marker).setLngLat([ll.lng, ll.lat])
    }
    const onTouchEnd = () => {
      stopLive()
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('touchcancel', onTouchEnd)
      mapInstance.dragPan.enable()
      if (!moved) { activateWaypoint(idx); return }
      suppressNextWpClick = true
      setTimeout(() => { suppressNextWpClick = false }, 50)
      if (cur) dropWaypointAt(idx, cur.lng, cur.lat, members)
    }
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    el.addEventListener('touchend', onTouchEnd)
    el.addEventListener('touchcancel', onTouchEnd)
  }, { passive: false })
}

// ─── Map style ────────────────────────────────────────────────────────────────

// Choix manuel de l'utilisateur : ce fond devient le style par défaut du compte pour le
// sport courant. Le changement de sport, lui, applique un style déjà enregistré et ne
// doit donc rien réécrire — cf. applyMapStyle.
// `id` peut être une entrée composée (« Satellite + chemins ») : elle n'est pas un fond,
// on la décompose en fond + overlay, seuls états réellement persistés. Choisir le fond nu
// retire en retour l'overlay de la composée, faute de quoi les deux entrées se
// confondraient.
function setMapStyle(id: string) {
  if (!mapInstance) return
  const combo = mapStyleComboFor(id)
  const styleId = combo ? combo.style : id
  // Re-cliquer l'entrée déjà active laisse `next` à null : pas d'écriture de préférence.
  const current = props.state.overlays
  const governed = combosOverlaysForStyle(styleId)
  let next: string[] | null = null
  if (combo && !current.includes(combo.overlay)) next = [...current, combo.overlay]
  if (!combo && current.some((o) => governed.includes(o))) next = current.filter((o) => !governed.includes(o))
  if (next) setOverlays(next)
  // Bascule automatique active : choisir le fond de SECOURS à la main est une dérogation
  // (elle se met en pause, sinon le favori qui répond encore ramènerait l'ancien fond) ;
  // tout autre fond devient le nouveau favori et la bascule continue avec lui.
  const chain = mapStyleChain()
  const auto = props.state.autoSwitch && chain.length > 1
  const override = auto && chain.includes(styleId) && styleId !== chain[0]
  props.state.autoSwitchPaused = override
  if (styleId === props.state.mapStyleId) return
  if (!override) {
    persistDefaultMapStyle(styleId as MapStyleId)
    props.state.prefsRev++
  }
  applyMapStyle(styleId)
}

// Interrupteur collé au sélecteur de fond : n'a de sens qu'avec un fond de secours distinct
// du favori (réglé dans le profil).
const hasFallbackStyle = computed(() => {
  void props.state.prefsRev
  return mapStyleChain().length > 1
})
function toggleAutoSwitch() {
  if (!hasFallbackStyle.value) return
  // En pause (fond de secours choisi à la main) : le clic reprend la bascule au lieu de l'éteindre.
  if (props.state.autoSwitch && props.state.autoSwitchPaused) {
    props.state.autoSwitchPaused = false
    return
  }
  props.state.autoSwitch = !props.state.autoSwitch
  props.state.autoSwitchPaused = false
  persistAutoSwitch(props.state.autoSwitch, routeStore.sport.value)
}

function applyMapStyle(id: string) {
  props.state.mapStyleId = id
  if (!mapInstance) return
  mapInstance.setStyle(mapStyleFor(id), { diff: false })
  mapInstance.once('style.load', () => {
    installRouteLayer(); installOverlays(); updateCoverageLayer()
    updateRouteLayer(); updateDivergentLayer(); updateClosureLayer(); updateHeatmapLayer(); updateSelectionLayer(); updateMeasureLayer(); installClimbMarkers(); installPlaceMarkers(); installSavedPoiMarkers()
    reinstallLocation()
    reinstallRadar()
    if (props.state.is3D) {
      if (!mapInstance.getSource('terrain-dem')) {
        mapInstance.addSource('terrain-dem', { type: 'raster-dem', tiles: [TERRAIN_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 14 })
      }
      mapInstance.setTerrain({ source: 'terrain-dem', exaggeration: 1.4 })
    }
  })
}

// Couche « couverture du fond » : cellules de la table précalculée du fond affiché, vertes là où
// il a des tuiles au zoom courant, orange là où il en a mais pas aussi profond. Insérée sous le
// tracé, comme les overlays. Idempotente ; réappelée au changement de fond (style.load), de zoom
// et de l'interrupteur. Les fonds sans table (mondiaux) n'ont rien à montrer.
const COVERAGE_SOURCE = 'style-coverage'
const coverageAvailable = computed(() => hasCoverageTable(props.state.mapStyleId))
function updateCoverageLayer() {
  if (!mapInstance) return
  // Entre setStyle et style.load la carte refuse toute modification : style.load rappelle cette fonction.
  try { if (!mapInstance.getStyle()) return } catch { return }
  const data = props.state.showCoverage ? styleCoverageGeoJSON(props.state.mapStyleId, mapInstance.getZoom()) : null
  if (!data) {
    for (const id of ['style-coverage-line', 'style-coverage-fill']) if (mapInstance.getLayer(id)) mapInstance.removeLayer(id)
    if (mapInstance.getSource(COVERAGE_SOURCE)) mapInstance.removeSource(COVERAGE_SOURCE)
    return
  }
  const source = mapInstance.getSource(COVERAGE_SOURCE) as any
  if (source) { source.setData(data); return }
  mapInstance.addSource(COVERAGE_SOURCE, { type: 'geojson', data })
  const beforeId = mapInstance.getLayer('builder-route-border') ? 'builder-route-border' : undefined
  const color = ['case', ['get', 'served'], '#198754', '#fd7e14'] as any
  mapInstance.addLayer({ id: 'style-coverage-fill', type: 'fill', source: COVERAGE_SOURCE, paint: { 'fill-color': color, 'fill-opacity': 0.22 } }, beforeId)
  mapInstance.addLayer({ id: 'style-coverage-line', type: 'line', source: COVERAGE_SOURCE, paint: { 'line-color': color, 'line-width': 1, 'line-opacity': 0.6 } }, beforeId)
}
watch(() => [props.state.showCoverage, props.state.mapStyleId], () => updateCoverageLayer())

// Réconcilie les couches overlay (chemins mondiaux, SuisseMobile/swisstopo) avec
// props.state.overlays : ajoute les actives manquantes, retire les inactives présentes.
// Un overlay peut peser plusieurs couches MapLibre (cf. overlayLayers) mais une seule
// source ; la première couche sert de témoin de présence. Insérées sous le tracé
// (beforeId = builder-route-border) pour rester au-dessus du fond mais sous l'itinéraire.
// Idempotente : appelée au toggle comme après un setStyle (qui efface tout).
function installOverlays() {
  if (!mapInstance) return
  const active = new Set(props.state.overlays)
  const beforeId = mapInstance.getLayer('builder-route-border') ? 'builder-route-border' : undefined
  for (const o of MAP_OVERLAYS) {
    const srcId = overlaySourceId(o.id)
    const layers = overlayLayers(o)
    const present = !!mapInstance.getLayer(layers[0].id)
    if (active.has(o.id) && !present) {
      if (!mapInstance.getSource(srcId)) mapInstance.addSource(srcId, overlaySource(o) as any)
      for (const l of layers) {
        mapInstance.addLayer({
          ...l.spec,
          id: l.id,
          source: srcId,
          paint: { ...(l.spec.paint ?? {}), [l.opacityProp]: props.state.overlayOpacity },
        } as any, beforeId)
      }
    } else if (!active.has(o.id) && present) {
      for (const l of layers) if (mapInstance.getLayer(l.id)) mapInstance.removeLayer(l.id)
      if (mapInstance.getSource(srcId)) mapInstance.removeSource(srcId)
    }
  }
}

// Répercute l'opacité réglée (slider de la section « Couches ») sur toutes les couches
// overlay présentes. Appelée au changement du slider ; les nouvelles couches prennent
// l'opacité directement à l'installation (cf. installOverlays).
function applyOverlayOpacity() {
  if (!mapInstance) return
  for (const o of MAP_OVERLAYS) {
    for (const l of overlayLayers(o)) {
      if (mapInstance.getLayer(l.id)) mapInstance.setPaintProperty(l.id, l.opacityProp, props.state.overlayOpacity)
    }
  }
}
watch(() => props.state.overlayOpacity, applyOverlayOpacity)

// Opacité du tracé (slider du menu « Affichage »). La bordure sombre garde la sienne :
// c'est elle qui détache le tracé du fond, l'estomper aussi le rendrait illisible avant
// même d'être transparent. Les nouvelles couches la prennent à la création
// (installRouteLayer), d'où un simple repeint ici.
function applyRouteOpacity() {
  if (!mapInstance) return
  for (const id of ['builder-route-line', 'builder-route-straight-line', BASE_LAYER, FLOW_HALO_LAYER, FLOW_LAYER]) {
    if (mapInstance.getLayer(id)) mapInstance.setPaintProperty(id, 'line-opacity', props.state.routeOpacity)
  }
}
watch(() => props.state.routeOpacity, applyRouteOpacity)

// Rafraîchit les marqueurs de col quand leur NOM change — renommage depuis le
// panneau de stats (routeStore.climbNames), ou arrivée asynchrone des localités
// qui alimentent le défaut (climbLocalities). Le recalcul des cols eux-mêmes
// (géométrie, sport…) est déjà suivi explicitement par les appels à
// installClimbMarkers() après chaque recompute du tracé (RouteBuilder.vue).
watch([routeStore.climbNames, climbLocalities], () => installClimbMarkers())

function setOverlays(ids: string[]) {
  props.state.overlays = ids
  // Pas de miroir sur le profil depuis la vue partagée : ce qu'un destinataire
  // affiche sur l'itinéraire d'un autre ne doit pas redéfinir les couches de son
  // propre créateur (et y réintroduirait, ou en retirerait, « Routes et chemins »).
  if (!props.state.shared) persistOverlays(ids, routeStore.sport.value)
  installOverlays()
}

// Bascule d'une couche depuis le menu Affichage (multi-sélection : plusieurs couches
// peuvent être actives). Délègue à setOverlays pour la persistance et le rendu.
function toggleOverlay(id: string) {
  const next = props.state.overlays.includes(id)
    ? props.state.overlays.filter((x) => x !== id)
    : [...props.state.overlays, id]
  setOverlays(next)
}

// Le sport gouverne le fond de carte, les overlays et l'aspect du tracé : en changer
// en cours d'édition réaligne la carte sur les préférences de cette pratique. Un
// changement de style réinstalle tout (style.load) ; sinon on repeint sur place.
watch(routeStore.sport, (sport) => {
  const { route } = sportPreferences(sport)
  props.state.overlays = props.state.defaultOverlays(sport)
  props.state.autoSwitchPaused = false
  props.state.autoSwitch = userPreferences().map_switch.auto_switch
  // Le réglage d'opacité du menu « Affichage » repart de la préférence du nouveau sport :
  // c'est un ajustement de séance, pas une valeur qui suit l'utilisateur d'un sport à l'autre.
  props.state.routeOpacity = route.opacity
  installOverlays()
  if (!mapInstance) return
  applyRouteOpacity()
  applyColorMode()      // couleur du mode uni
  setRouteLineScale(1)  // épaisseurs dérivées de route.width
})

function toggleMap3D() {
  if (!mapInstance) return
  props.state.is3D = !props.state.is3D
  if (props.state.is3D) {
    if (!mapInstance.getSource('terrain-dem')) {
      mapInstance.addSource('terrain-dem', { type: 'raster-dem', tiles: [TERRAIN_TILES], encoding: 'terrarium', tileSize: 256, maxzoom: 14 })
    }
    mapInstance.setTerrain({ source: 'terrain-dem', exaggeration: 1.4 })
    mapInstance.easeTo({ pitch: 60, bearing: -20, duration: 700 })
  } else {
    mapInstance.setTerrain(null)
    mapInstance.easeTo({ pitch: 0, bearing: 0, duration: 700 })
  }
}

async function toggleMapSize() {
  props.state.mapExpanded = !props.state.mapExpanded
  await nextTick()
  if (mapInstance) mapInstance.resize()
}

// ─── Toggles ──────────────────────────────────────────────────────────────────

function toggleWaypoints() {
  props.state.showWaypoints = !props.state.showWaypoints
  refreshWaypointMarkers()
  // Curseur « crosshair » seulement quand l'ajout de points est possible : masqué,
  // le clic ne fait rien, donc pas de curseur qui suggérerait l'ajout.
  if (mapInstance && !routeStore.readOnly.value) {
    mapInstance.getCanvas().style.cursor = props.state.showWaypoints ? 'crosshair' : ''
  }
}

function toggleClimbs() {
  props.state.showClimbs = !props.state.showClimbs
  installClimbMarkers()
}

// Affiche/masque les repères d'itinéraire (départ / arrivée / parking). Ferme un
// éventuel popup pour qu'il ne flotte pas sans marqueur après masquage.
function toggleMarkers() {
  props.state.showMarkers = !props.state.showMarkers
  if (!props.state.showMarkers && routeMarkerPopup) closeRouteMarkerPopup()
  // Masqué alors que le mode « poser un repère » est actif : le mode devient inerte,
  // on retire le curseur viseur qui suggérerait encore un ajout possible.
  if (!props.state.showMarkers && placeMarkerMode.value && mapInstance && !routeStore.readOnly.value) {
    mapInstance.getCanvas().style.cursor = ''
  }
  installRouteMarkers()
}

function getCenter(): LngLat | null {
  const c = mapInstance?.getCenter()
  return c ? [c.lng, c.lat] : null
}

// Affiche/masque tous les marqueurs de POI : ceux trouvés le long du tracé
// (Overpass) et ceux enregistrés manuellement. La fermeture d'un éventuel popup
// évite qu'il flotte sans marqueur après le masquage.
function togglePois() {
  props.state.showPois = !props.state.showPois
  if (!props.state.showPois && savedPoiPopup) closeSavedPoiPopup()
  // Masqué alors que le mode « poser un POI » est actif : le mode devient inerte,
  // on retire le curseur viseur qui suggérerait encore un ajout possible.
  if (!props.state.showPois && placePoiMode.value && mapInstance && !routeStore.readOnly.value) {
    mapInstance.getCanvas().style.cursor = ''
  }
  installPlaceMarkers()
  installSavedPoiMarkers()
}

function toggleGrade() {
  props.state.colorMode = props.state.colorMode === 'grade' ? 'none' : 'grade'
  applyColorMode()
}

// Coloration soleil / ombre : exclusive avec les pentes (une seule couleur par tronçon).
function toggleSun() {
  props.state.colorMode = props.state.colorMode === 'sun' ? 'none' : 'sun'
  applyColorMode()
}

// Coloration des routes jamais roulées, exclusive avec les précédentes.
function toggleExplored() {
  props.state.colorMode = props.state.colorMode === 'explored' ? 'none' : 'explored'
  applyColorMode()
}

watch(() => props.state.colorMode, (mode) => exploredStore.setActive(mode === 'explored'), { immediate: true })
watch(exploredStore.flags, () => { if (props.state.colorMode === 'explored') applyColorMode() })
onBeforeUnmount(() => exploredStore.setActive(false))

// Coloration par revêtement, exclusive avec les précédentes.
function toggleSurface() {
  props.state.colorMode = props.state.colorMode === 'surface' ? 'none' : 'surface'
  applyColorMode()
}

function toggleWay() {
  props.state.colorMode = props.state.colorMode === 'way' ? 'none' : 'way'
  applyColorMode()
}

watch(surfaceStore.classes, () => { if (props.state.colorMode === 'surface' || props.state.colorMode === 'way') applyColorMode() })

// Coloration vent de face / de côté / de dos, exclusive avec les précédentes.
function toggleWind() {
  props.state.colorMode = props.state.colorMode === 'wind' ? 'none' : 'wind'
  applyColorMode()
}

const windSummaryParts = computed(() => {
  const s = windStore.exposure.value?.shares
  if (!s) return []
  return WIND_STATES
    .filter((k) => s[k] >= 0.005)
    .map((k) => ({ key: k, color: WIND_COLORS[k], pct: Math.round(s[k] * 100) }))
})

watch(() => props.state.colorMode, (mode) => windStore.setActive(mode === 'wind'), { immediate: true })
watch(windStore.exposure, () => { if (props.state.colorMode === 'wind') applyColorMode() })
onBeforeUnmount(() => windStore.setActive(false))

const sunSummaryParts = computed(() => {
  const s = sunStore.summary.value
  if (!s) return []
  return SUN_STATES
    .filter((k) => s[k] >= 0.005)
    .map((k) => ({ key: k, color: SUN_COLORS[k], pct: Math.round(s[k] * 100) }))
})

function toggleWeather() {
  props.state.colorMode = props.state.colorMode === 'weather' ? 'none' : 'weather'
  applyColorMode()
}

const weatherSummaryParts = computed(() => {
  const s = weatherStore.exposure.value?.shares
  if (!s) return []
  return WEATHER_STATES
    .filter((k) => s[k] >= 0.005)
    .map((k) => ({ key: k, color: WEATHER_COLORS[k], pct: Math.round(s[k] * 100) }))
})
watch(() => props.state.colorMode, (mode) => weatherStore.setActive(mode === 'weather'), { immediate: true })
watch(weatherStore.exposure, () => { if (props.state.colorMode === 'weather') applyColorMode() })
onBeforeUnmount(() => weatherStore.setActive(false))

watch(() => props.state.colorMode, (mode) => sunStore.setActive(mode === 'sun'), { immediate: true })
watch(sunStore.states, () => { if (props.state.colorMode === 'sun') applyColorMode() })
onBeforeUnmount(() => sunStore.setActive(false))

// ─── Intersections ────────────────────────────────────────────────────────────
// Ce que la navigation annoncera (indications BRouter et chemins swisstopo), plus les
// embranchements swisstopo traversés sans annonce.
let turnMarkers: Array<{ remove(): void }> = []

function clearTurnMarkers() {
  turnMarkers.forEach((m) => m.remove())
  turnMarkers = []
}

function addTurnMarker(lngLat: [number, number], className: string, title: string, icon?: string) {
  const el = document.createElement('div')
  el.className = `turn-marker ${className}`
  el.title = title
  if (icon) el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`
  turnMarkers.push(new _maplibregl.Marker({ element: el }).setLngLat(lngLat).addTo(mapInstance!))
}

function installTurnMarkers() {
  clearTurnMarkers()
  const geom = routeStore.geometry.value
  if (!mapInstance || !props.state.showTurns || geom.length < 2) return
  // Les tronçons swisstopo : sommets du chemin et embranchements.
  const followed = routeStore.waypoints.value.filter((w) => w.free && w.path)
  const swissPoints = followed.flatMap((w) => w.path!)
  const onSwiss = (p: [number, number]) => swissPoints.some((q) => haversine(p, q) <= 1)
  const announced: [number, number][] = []
  for (const turn of turnsFromVoiceHints(routeStore.voiceHints.value, geom, buildDistancesM(geom))) {
    const p: [number, number] = [geom[turn.idx][0], geom[turn.idx][1]]
    announced.push(p)
    const swiss = onSwiss(p)
    const label = turnLabel(turn)
    addTurnMarker(p, swiss ? 'turn-marker--swiss' : 'turn-marker--brouter',
      `${swiss ? 'swisstopo' : 'BRouter'} · ${t(label.key, label.params)}`, turnIcon(turn))
  }
  for (const [lng, lat] of followed.flatMap((w) => w.forks ?? [])) {
    if (announced.some((p) => haversine(p, [lng, lat]) <= 1)) continue
    addTurnMarker([lng, lat], 'turn-marker--silent', t('routes.turn_silent_fork'))
  }
}

function toggleTurns() {
  props.state.showTurns = !props.state.showTurns
  installTurnMarkers()
}

watch([routeStore.geometry, routeStore.voiceHints], () => installTurnMarkers())
onBeforeUnmount(clearTurnMarkers)

// Bascule la lecture seule manuelle. En l'activant, on referme les outils
// d'édition ouverts (sélection, survol, tooltips) puis on reconstruit les
// marqueurs de points et le curseur dans leur variante non éditable.
function toggleReadOnly() {
  if (routeStore.shareLocked.value) return
  routeStore.readOnly.value = !routeStore.readOnly.value
  if (routeStore.readOnly.value) {
    // La lecture seule masque le dropdown de mode : on revient au mode par défaut
    // pour ne pas rester bloqué en pose de POI/repère au retour en édition.
    setEditMode('route')
    deselectAll()
    hideHoverMarker()
    closePlacePopup()
    closeRoutePointPopup()
  }
  refreshWaypointMarkers()
  if (mapInstance) mapInstance.getCanvas().style.cursor = routeStore.readOnly.value ? '' : 'crosshair'
}

// ─── Search ───────────────────────────────────────────────────────────────────

// Résultat choisi : on recadre la carte dessus et on referme la liste. Le créateur ne fait
// que déplacer la vue — poser un point reste un geste explicite de l'utilisateur.
function pickPlace(p: PlaceResult) {
  searchOpen.value = false
  searchQuery.value = placeShortName(p)
  flyToPlace(mapInstance, p)
}

function clearSearch() {
  resetSearch()
  searchExpanded.value = false
}

async function openSearch() {
  searchExpanded.value = true
  await nextTick()
  searchInputEl.value?.focus()
}

// ─── Fermeture des menus au geste extérieur ───────────────────────────────────

// Les menus de la toolbar (fond de carte, « Affichage », « Mode d'édition ») ne sont pas
// des dropdowns Bootstrap : rien ne les refermait quand on cliquait ailleurs, ni à la
// souris ni au doigt. On écoute donc nous-mêmes (cf. useDismissOnOutside pour le pourquoi
// de la phase capture et du touchstart).
const mapControlsEl = useTemplateRef('mapControlsEl')
const searchEl = useTemplateRef('searchEl')

useDismissOnOutside(() => mapControlsEl.value, (target) => {
  if (openMenu.value == null) return
  openMenu.value = null
  // Le geste n'a servi qu'à refermer : s'il tombe sur la carte, on neutralise le clic
  // qui suivrait, sinon refermer un menu pose un point au passage.
  if (target?.closest('.route-builder-map')) {
    suppressNextMapClick = true
    suppressNextWpClick = true
    setTimeout(() => { suppressNextMapClick = false; suppressNextWpClick = false }, 500)
  }
})

// Liste des résultats de recherche : même traitement, mais sans neutraliser le clic —
// la liste ne recouvre pas la carte, un appui dessus reste une interaction voulue.
useDismissOnOutside(() => searchEl.value, () => { searchOpen.value = false })

// ─── Watchers ─────────────────────────────────────────────────────────────────

watch(selectionStore.selectionRange, () => {
  updateSelectionLayer()
  updateSelectionMarkers()
})

// Réagit aux toggles de filtre et au rafraîchissement de la liste des lieux.
watch(placesStore.filteredPlaces, () => installPlaceMarkers())

// Réagit à l'ajout/suppression de POI sauvegardés et à leurs bascules d'affichage.
watch(savedPoisStore.pois, () => installSavedPoiMarkers())
watch(savedPoisStore.show, () => installSavedPoiMarkers(), { deep: true })

// ─── Lifecycle ────────────────────────────────────────────────────────────────

onBeforeUnmount(() => {
  stopRouteFlow()
  stopClusterCycle()
  waypointMarkers.forEach((m) => m.remove()); waypointMarkers.length = 0
  divergentMarkers.forEach((m) => m.remove()); divergentMarkers.length = 0
  climbGroup.clear()
  clearTurnAnomalyMarkers()
  clearPlaceMarkers()
  clearSavedPoiMarkers()
  closeSavedPoiPopup()
  closeRoutePointPopup()
  closeCoordPopup()
  closeInsertChoicePopup()
  if (detachLongPress) { detachLongPress(); detachLongPress = null }
  if (hoverMarker) { hoverMarker.remove(); hoverMarker = null }
  if (mapInstance) { mapInstance.remove(); mapInstance = null }
})

// ─── Expose ───────────────────────────────────────────────────────────────────

defineExpose({
  initMap,
  updateRouteLayer,
  setRouteLineScale,
  setDirectionStatic,
  applyColorMode,
  getCenter,
  installClimbMarkers,
  installPlaceMarkers,
  updateSelectionLayer,
  updateSelectionMarkers,
  applyAlternative,
  refreshWaypointMarkers,
  refreshRouteMarkers: installRouteMarkers,
  // Retire le dernier point mesuré, si le mode mesure est actif (Ctrl+Z du créateur).
  undoMeasure: () => {
    if (!measureMode.value) return false
    undoMeasurePoint()
    return true
  },
  recomputeWaypointGeomIndices,
  fitMapToRoute,
  fitMapToSelection,
  flyTo,
  fitBounds,
  showChartCrossMarker,
  hideChartCrossMarker,
  showTurnAnomalyMarkers,
  clearTurnAnomalyMarkers,
  showSnapMarkers,
  showPlaceHoverMarker,
  hidePlaceHoverMarker,
  showPlacePopup,
  setMapStyle,
  // Applique un fond SANS l'enregistrer comme défaut du compte : sert au fond imposé
  // par l'auteur d'un lien partagé, qui ne doit pas écraser la préférence du visiteur
  // (et qui, non connecté, n'a de toute façon rien à enregistrer).
  applyMapStyle,
  setEditMode,
  resize: () => mapInstance?.resize(),
  getMapInstance: () => mapInstance,
})
</script>

<template>
  <div class="map-wrap" :class="{ expanded: state.mapExpanded, 'map-wrap--grey-basemap': state.mapStyleId === 'swissgrau' }">
    <div ref="mapEl" class="route-builder-map"></div>
    <div v-if="liveZoom !== null" class="map-zoom-level" aria-hidden="true">z{{ liveZoom.toFixed(1) }}</div>

    <div ref="mapControlsEl" class="map-controls">
      <div class="map-style-row d-flex shadow-sm">
        <MapStyleDropdown :model-value="state.mapStyleId" :active-overlays="state.overlays"
          :mobile-label="t('strava.map_style_short')" @update:model-value="setMapStyle"
          :open="openMenu === 'style'" @update:open="(v) => openMenu = v ? 'style' : null" />
        <button type="button" class="btn btn-sm map-auto-toggle"
          :class="state.autoSwitch && hasFallbackStyle && !state.autoSwitchPaused ? 'btn-warning text-dark' : state.autoSwitch && hasFallbackStyle ? 'btn-outline-warning' : 'btn-light'"
          :disabled="!hasFallbackStyle" :aria-pressed="state.autoSwitch && hasFallbackStyle"
          :title="hasFallbackStyle ? t(!state.autoSwitch ? 'routes.auto_switch_off' : state.autoSwitchPaused ? 'routes.auto_switch_paused' : 'routes.auto_switch_on') : t('routes.auto_switch_unavailable')"
          @click="toggleAutoSwitch">
          <i class="fa-solid fa-shuffle" aria-hidden="true"></i>
        </button>
      </div>
      <!-- Menu « Affichage » : bascules de calques regroupées (façon menu des couches).
           Les actions de pose (POI / repère) restent des boutons dédiés, hors de ce menu. -->
      <div class="position-relative shadow-sm">
        <button type="button"
          class="btn btn-sm map-ctrl-btn map-ctrl-btn--labeled d-flex align-items-center gap-1"
          :class="openMenu === 'display' ? 'btn-warning text-dark' : 'btn-light'"
          :title="t('routes.display_label')"
          @click="openMenu = openMenu === 'display' ? null : 'display'">
          <i class="fa-solid fa-eye" aria-hidden="true"></i>
          <span>{{ t('routes.display_label') }}</span>
          <i class="fa-solid fa-caret-down" aria-hidden="true"></i>
        </button>
        <!-- Le menu « Affichage » dépasse la hauteur de la carte sur petit écran (couches
             monde + Suisse) : on le borne à la fenêtre et on le laisse défiler. -->
        <ul v-if="openMenu === 'display'" class="dropdown-menu show mt-1 dropdown-scrollable" style="min-width: 14rem; z-index: 10;">
          <li><h6 class="dropdown-header">{{ t('routes.display_label') }}</h6></li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showWaypoints }" @click="toggleWaypoints">
              <i class="fa-solid" :class="state.showWaypoints ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-map-pin fa-fw" aria-hidden="true"></i>{{ t('routes.layer_waypoints') }}
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showClimbs }" @click="toggleClimbs">
              <i class="fa-solid" :class="state.showClimbs ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-mountain fa-fw" aria-hidden="true"></i>{{ t('routes.layer_climbs') }}
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showMarkers }" @click="toggleMarkers">
              <i class="fa-solid" :class="state.showMarkers ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-flag fa-fw" aria-hidden="true"></i>{{ t('routes.layer_markers') }}
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showPois }" @click="togglePois">
              <i class="fa-solid" :class="state.showPois ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-location-dot fa-fw" aria-hidden="true"></i>{{ t('routes.layer_pois') }}
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showGrade }" @click="toggleGrade">
              <i class="fa-solid" :class="state.showGrade ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-palette fa-fw" aria-hidden="true"></i>{{ t('routes.layer_grade') }}
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.colorMode === 'surface' }" @click="toggleSurface">
              <i class="fa-solid" :class="state.colorMode === 'surface' ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-road fa-fw" aria-hidden="true"></i>{{ t('routes.surface.layer') }}
            </button>
          </li>
          <li v-if="state.colorMode === 'surface'">
            <div class="dropdown-item-text px-3 py-1 small d-flex flex-wrap gap-2" style="max-width: 18rem; white-space: normal;">
              <span v-for="k in SURFACES" :key="k" class="d-inline-flex align-items-center gap-1">
                <span class="sun-swatch" :style="{ background: SURFACE_COLORS[k] }"></span>{{ t(`routes.surface.${k}`) }}
              </span>
            </div>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.colorMode === 'way' }" @click="toggleWay">
              <i class="fa-solid" :class="state.colorMode === 'way' ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-signs-post fa-fw" aria-hidden="true"></i>{{ t('routes.surface.way_layer') }}
            </button>
          </li>
          <li v-if="state.colorMode === 'way'">
            <div class="dropdown-item-text px-3 py-1 small d-flex flex-wrap gap-2" style="max-width: 18rem; white-space: normal;">
              <span v-for="k in WAY_TYPES" :key="k" class="d-inline-flex align-items-center gap-1">
                <span class="sun-swatch" :style="{ background: WAY_COLORS[k] }"></span>{{ t(`routes.surface.way_${k}`) }}
              </span>
            </div>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showTurns }" @click="toggleTurns">
              <i class="fa-solid" :class="state.showTurns ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-diamond-turn-right fa-fw" aria-hidden="true"></i>{{ t('routes.layer_turns') }}
            </button>
          </li>
          <li v-if="sunStore.needed.value || windStore.needed.value || weatherStore.needed.value">
            <div class="dropdown-item-text px-3 py-1 small" style="max-width: 18rem; white-space: normal;">
              <DepartureField id="route-departure-input" />
            </div>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.colorMode === 'sun' }" @click="toggleSun">
              <i class="fa-solid" :class="state.colorMode === 'sun' ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-sun fa-fw" aria-hidden="true"></i>{{ t('routes.sun.layer') }}
              <span v-if="state.colorMode === 'sun' && sunStore.loading.value" class="spinner-border spinner-border-sm ms-auto" aria-hidden="true"></span>
            </button>
          </li>
          <li v-if="state.colorMode === 'sun'">
            <div class="dropdown-item-text px-3 py-1 small">
              <div v-if="sunSummaryParts.length" class="d-flex flex-wrap gap-2 mt-2">
                <span v-for="p in sunSummaryParts" :key="p.key" class="d-inline-flex align-items-center gap-1">
                  <span class="sun-swatch" :style="{ background: p.color }"></span>{{ t(`routes.sun.state_${p.key}`) }} {{ p.pct }} %
                </span>
              </div>
              <div v-if="sunStore.states.value && !sunStore.forestAvailable.value" class="text-warning-emphasis mt-1" style="max-width: 16rem; white-space: normal;">
                {{ t('routes.sun.forest_unavailable') }}
              </div>
              <div class="text-muted mt-1" style="max-width: 16rem; white-space: normal;">{{ t('routes.sun.hint') }}</div>
            </div>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.colorMode === 'wind' }" @click="toggleWind">
              <i class="fa-solid" :class="state.colorMode === 'wind' ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-wind fa-fw" aria-hidden="true"></i>{{ t('routes.wind.layer') }}
              <span v-if="state.colorMode === 'wind' && windStore.loading.value" class="spinner-border spinner-border-sm ms-auto" aria-hidden="true"></span>
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.colorMode === 'weather' }" @click="toggleWeather">
              <i class="fa-solid" :class="state.colorMode === 'weather' ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-cloud-sun-rain fa-fw" aria-hidden="true"></i>{{ t('routes.weather.layer') }}
              <span v-if="state.colorMode === 'weather' && weatherStore.loading.value" class="spinner-border spinner-border-sm ms-auto" aria-hidden="true"></span>
            </button>
          </li>
          <li v-if="state.colorMode === 'weather'">
            <div class="dropdown-item-text px-3 py-1 small" style="max-width: 18rem; white-space: normal;">
              <template v-if="weatherStore.exposure.value">
                <div class="d-flex flex-wrap gap-2 mt-2">
                  <span v-for="p in weatherSummaryParts" :key="p.key" class="d-inline-flex align-items-center gap-1">
                    <span class="sun-swatch" :style="{ background: p.color }"></span>{{ t(`routes.weather.state_${p.key}`) }} {{ p.pct }} %
                  </span>
                </div>
                <div v-if="weatherStore.exposure.value.tempMin != null" class="mt-1">
                  {{ t('routes.weather.temp', { min: Math.round(weatherStore.exposure.value.tempMin), max: Math.round(weatherStore.exposure.value.tempMax ?? 0) }) }}
                </div>
                <div v-if="weatherStore.exposure.value.shares.storm > 0" class="mt-1 fw-semibold text-danger">{{ t('routes.weather.storm_warning') }}</div>
              </template>
              <div v-if="weatherStore.unavailable.value" class="text-warning-emphasis mt-1">{{ t('routes.weather.unavailable') }}</div>
              <div class="text-muted mt-1">{{ t('routes.weather.hint') }}</div>
            </div>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.colorMode === 'explored' }" @click="toggleExplored">
              <i class="fa-solid" :class="state.colorMode === 'explored' ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-compass fa-fw" aria-hidden="true"></i>{{ t('routes.explored.layer') }}
              <span v-if="state.colorMode === 'explored' && exploredStore.loading.value" class="spinner-border spinner-border-sm ms-auto" aria-hidden="true"></span>
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: heatmapStore.active.value }" @click="toggleHeatmap">
              <i class="fa-solid" :class="heatmapStore.active.value ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-fire fa-fw" aria-hidden="true"></i>{{ t('routes.heatmap.layer') }}
              <span v-if="heatmapStore.active.value && heatmapStore.loading.value" class="spinner-border spinner-border-sm ms-auto" aria-hidden="true"></span>
            </button>
          </li>
          <li v-if="heatmapStore.active.value">
            <div class="dropdown-item-text px-3 py-1 small" style="max-width: 18rem; white-space: normal;">
              <div v-if="heatmapStore.unavailable.value" class="text-warning-emphasis">{{ t('routes.heatmap.unavailable') }}</div>
              <div v-else-if="heatmapStore.tooFar.value" class="text-warning-emphasis">{{ t('routes.heatmap.too_far', { zoom: HEATMAP_MIN_ZOOM }) }}</div>
              <div class="text-muted mt-1">{{ t('routes.heatmap.hint') }}</div>
            </div>
          </li>
          <li v-if="state.colorMode === 'explored'">
            <div class="dropdown-item-text px-3 py-1 small" style="max-width: 18rem; white-space: normal;">
              <div class="d-flex flex-wrap gap-2">
                <span class="d-inline-flex align-items-center gap-1"><span class="sun-swatch" :style="{ background: EXPLORED_NEW_COLOR }"></span>{{ t('routes.explored.new') }}</span>
                <span class="d-inline-flex align-items-center gap-1"><span class="sun-swatch" :style="{ background: EXPLORED_OLD_COLOR }"></span>{{ t('routes.explored.done') }}</span>
              </div>
              <div v-if="exploredStore.unavailable.value" class="text-warning-emphasis mt-1">{{ t('routes.explored.unavailable') }}</div>
              <div class="text-muted mt-1">{{ t('routes.explored.hint') }}</div>
            </div>
          </li>
          <li v-if="state.colorMode === 'wind'">
            <div class="dropdown-item-text px-3 py-1 small" style="max-width: 18rem; white-space: normal;">
              <template v-if="windStore.exposure.value">
                <div class="d-flex flex-wrap gap-2 mt-2">
                  <span v-for="p in windSummaryParts" :key="p.key" class="d-inline-flex align-items-center gap-1">
                    <span class="sun-swatch" :style="{ background: p.color }"></span>{{ t(`routes.wind.state_${p.key}`) }} {{ p.pct }} %
                  </span>
                </div>
                <div class="mt-1">{{ t('routes.wind.mean', { speed: Math.round(windStore.exposure.value.meanSpeed) }) }}</div>
                <div v-if="Math.abs(windStore.reverseGainM.value) >= 1000" class="mt-1 fw-semibold">
                  {{ t(windStore.reverseGainM.value > 0 ? 'routes.wind.reverse_less' : 'routes.wind.reverse_more', { km: Math.round(Math.abs(windStore.reverseGainM.value) / 1000) }) }}
                </div>
              </template>
              <div v-if="windStore.unavailable.value" class="text-warning-emphasis mt-1">{{ t('routes.wind.unavailable') }}</div>
              <div class="text-muted mt-1">{{ t('routes.wind.hint') }}</div>
            </div>
          </li>
          <li>
            <div class="dropdown-item-text px-3 py-1">
              <label for="route-opacity-slider" class="d-flex align-items-center gap-2 mb-1 small text-muted">
                <i class="fa-solid fa-route fa-fw" aria-hidden="true"></i>{{ t('routes.layer_route_opacity') }}
                <span class="ms-auto">{{ Math.round(state.routeOpacity * 100) }}%</span>
              </label>
              <input id="route-opacity-slider" type="range" class="form-range" min="0.1" max="1" step="0.05"
                :value="state.routeOpacity"
                @input="state.routeOpacity = ($event.target as HTMLInputElement).valueAsNumber" />
            </div>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.is3D }" @click="toggleMap3D">
              <i class="fa-solid" :class="state.is3D ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-cube fa-fw" aria-hidden="true"></i>{{ t('strava.map_3d') }}
            </button>
          </li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: radarVisible }" :disabled="radarLoading" @click="toggleRadar">
              <span v-if="radarLoading" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
              <i v-else class="fa-solid" :class="radarVisible ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-cloud-rain fa-fw" aria-hidden="true"></i>{{ t('routes.radar.label') }}
            </button>
          </li>
          <template v-if="!routeStore.shareLocked.value">
            <li><hr class="dropdown-divider" /></li>
            <li>
              <button type="button" class="dropdown-item d-flex align-items-center gap-2"
                :class="{ active: routeStore.readOnly.value }" @click="toggleReadOnly">
                <i class="fa-solid" :class="routeStore.readOnly.value ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
                <i class="fa-solid fa-lock fa-fw" aria-hidden="true"></i>{{ t('routes.layer_readonly') }}
              </button>
            </li>
          </template>
          <li><hr class="dropdown-divider" /></li>
          <li>
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showCoverage && coverageAvailable }" :disabled="!coverageAvailable"
              :title="coverageAvailable ? undefined : t('routes.layer_coverage_unavailable')"
              @click="state.showCoverage = !state.showCoverage">
              <i class="fa-solid" :class="state.showCoverage && coverageAvailable ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-vector-square fa-fw" aria-hidden="true"></i>{{ t('routes.layer_coverage') }}
            </button>
          </li>
          <template v-for="g in MAP_OVERLAY_GROUPS" :key="g">
            <li><h6 class="dropdown-header">{{ t(`strava.overlay_group_${g}`) }}</h6></li>
            <li v-for="o in overlaysInGroup(g)" :key="o.id">
              <button type="button" class="dropdown-item d-flex align-items-center gap-2"
                :class="{ active: state.overlays.includes(o.id) }" @click="toggleOverlay(o.id)">
                <i class="fa-solid" :class="state.overlays.includes(o.id) ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
                <i class="fa-solid fa-fw" :class="o.icon" aria-hidden="true"></i>{{ t(`strava.overlay_${o.id}`) }}
              </button>
            </li>
          </template>
          <li>
            <div class="dropdown-item-text px-3 py-1">
              <label for="overlay-opacity-slider" class="d-flex align-items-center gap-2 mb-1 small text-muted">
                <i class="fa-solid fa-droplet fa-fw" aria-hidden="true"></i>{{ t('routes.layer_opacity') }}
                <span class="ms-auto">{{ Math.round(state.overlayOpacity * 100) }}%</span>
              </label>
              <input id="overlay-opacity-slider" type="range" class="form-range" min="0.05" max="1" step="0.05"
                :value="state.overlayOpacity"
                @input="state.overlayOpacity = ($event.target as HTMLInputElement).valueAsNumber" />
            </div>
          </li>
          <li class="d-none d-md-block"><hr class="dropdown-divider" /></li>
          <li class="d-none d-md-block">
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showStatsSidebar }" @click="state.showStatsSidebar = !state.showStatsSidebar">
              <i class="fa-solid" :class="state.showStatsSidebar ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-chart-simple fa-fw" aria-hidden="true"></i>{{ t('routes.layer_stats_sidebar') }}
            </button>
          </li>
          <li class="d-none d-md-block">
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: state.showElevationChart }" @click="$emit('toggle-chart')">
              <i class="fa-solid" :class="state.showElevationChart ? 'fa-square-check' : 'fa-square'" aria-hidden="true"></i>
              <i class="fa-solid fa-chart-area fa-fw" aria-hidden="true"></i>{{ t('routes.layer_elevation_chart') }}
            </button>
          </li>
        </ul>
      </div>
      <!-- Menu « Mode d'édition » : détermine l'effet d'un clic sur la carte (modifier
           l'itinéraire / poser un POI / poser un repère). Masqué en lecture seule. -->
      <div v-if="!routeStore.readOnly.value" class="position-relative shadow-sm">
        <button type="button"
          class="btn btn-sm map-ctrl-btn map-ctrl-btn--labeled d-flex align-items-center gap-1"
          :class="editMode === 'route' ? 'btn-light' : 'btn-warning text-dark'"
          :title="t('routes.edit_mode_label')"
          @click="openMenu = openMenu === 'edit' ? null : 'edit'">
          <i class="fa-solid" :class="currentEditMode.icon" aria-hidden="true"></i>
          <span>{{ t('routes.edit_mode_short') }}</span>
          <i class="fa-solid fa-caret-down" aria-hidden="true"></i>
        </button>
        <ul v-if="openMenu === 'edit'" class="dropdown-menu show mt-1" style="min-width: 13rem; z-index: 10;">
          <li><h6 class="dropdown-header">{{ t('routes.edit_mode_label') }}</h6></li>
          <li v-for="m in EDIT_MODES" :key="m.mode">
            <button type="button" class="dropdown-item d-flex align-items-center gap-2"
              :class="{ active: editMode === m.mode }" @click="setEditMode(m.mode)">
              <i class="fa-solid" :class="editMode === m.mode ? 'fa-circle-dot' : 'fa-circle'" aria-hidden="true"></i>
              <i class="fa-solid fa-fw" :class="m.icon" aria-hidden="true"></i>{{ t(m.labelKey) }}
            </button>
          </li>
        </ul>
      </div>
    </div>

    <div v-if="radarVisible && radarFrames.length" class="map-radar-bar shadow-sm">
      <button type="button" class="btn btn-sm btn-light map-radar-play"
        @click="toggleRadarPlay"
        :title="radarPlaying ? t('routes.radar.pause') : t('routes.radar.play')">
        <i :class="radarPlaying ? 'fa-solid fa-pause' : 'fa-solid fa-play'" aria-hidden="true"></i>
      </button>
      <input type="range" class="form-range map-radar-range" min="0"
        :max="radarFrames.length - 1" step="1"
        :value="radarFrameIndex"
        :aria-label="t('routes.radar.time')"
        @input="seekRadar(Number(($event.target as HTMLInputElement).value))">
      <span class="map-radar-time"><strong>{{ radarClock }}</strong> <small>{{ radarCaption }}</small></span>
    </div>

    <div class="map-controls-right">
      <div class="btn-group-vertical btn-group-sm shadow-sm" role="group">
        <button type="button" class="btn btn-light map-ctrl-btn"
          :disabled="!routeStore.hasGeometry.value"
          @click="fitMapToRoute"
          title="Recentrer sur le trajet">
          <i class="fa-solid fa-route" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn map-ctrl-btn"
          :class="locationVisible ? 'btn-warning text-dark active' : 'btn-light'"
          @click="toggleLocation"
          :disabled="locating"
          :title="locationVisible ? 'Masquer ma position' : 'Ma position'"
          :aria-pressed="locationVisible">
          <span v-if="locating" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
          <i v-else class="fa-solid fa-location-crosshairs" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn map-ctrl-btn d-none d-md-flex"
          :class="state.mapExpanded ? 'btn-warning text-dark active' : 'btn-light'"
          @click="toggleMapSize"
          :title="state.mapExpanded ? t('strava.shrink_map') : t('strava.expand_map')"
          :aria-pressed="state.mapExpanded">
          <i :class="state.mapExpanded ? 'fa-solid fa-compress' : 'fa-solid fa-expand'" aria-hidden="true"></i>
        </button>
      </div>
    </div>

    <!-- Search -->
    <div v-if="!routeStore.readOnly.value" ref="searchEl" class="map-search" :class="{ 'map-search--expanded': searchExpanded }">
      <button v-if="!searchExpanded" type="button" class="btn btn-light btn-sm shadow-sm map-search-toggle" @click="openSearch" :title="t('routes.search_placeholder')">
        <i class="fa-solid fa-magnifying-glass"></i>
      </button>
      <template v-else>
        <div class="input-group input-group-sm shadow-sm">
          <span class="input-group-text bg-white">
            <i v-if="searching" class="fa-solid fa-circle-notch fa-spin"></i>
            <i v-else class="fa-solid fa-magnifying-glass"></i>
          </span>
          <input
            ref="searchInputEl"
            v-model="searchQuery"
            type="search"
            class="form-control"
            :placeholder="t('routes.search_placeholder')"
            @focus="searchOpen = searchResults.length > 0"
            @blur="!searchQuery && clearSearch()"
            @keydown.escape="clearSearch"
            @keydown.enter.prevent="searchResults[0] && pickPlace(searchResults[0])"
          />
          <button type="button" class="btn btn-light" @click="clearSearch" :title="t('routes.clear')">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
        <ul v-if="searchOpen" class="map-search-results shadow">
          <li v-for="p in searchResults" :key="p.place_id" @click="pickPlace(p)" class="map-search-result">
            <i class="fa-solid fa-location-dot text-muted me-2"></i>
            <span>{{ p.display_name }}</span>
          </li>
        </ul>
      </template>
    </div>

    <!-- Panneau du mode « mesurer » : total à vol d'oiseau + annulation/effacement.
         Affiché tant que le mode est actif, même sans point posé (il porte la consigne). -->
    <div v-if="measureMode" class="measure-panel shadow" :title="t('routes.measure_tip')">
      <div class="measure-panel-main">
        <i class="fa-solid fa-ruler" aria-hidden="true"></i>
        <span class="measure-panel-total">{{ formatDistancePrecise(measureTotalM) }}</span>
        <span class="measure-panel-hint">{{ measurePoints.length ? t('routes.measure_straight') : t('routes.measure_hint') }}</span>
      </div>
      <button type="button" class="btn btn-sm btn-light" :disabled="!measurePoints.length"
        :title="t('routes.measure_undo')" :aria-label="t('routes.measure_undo')" @click="undoMeasurePoint">
        <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
      </button>
      <button type="button" class="btn btn-sm btn-light" :disabled="!measurePoints.length"
        :title="t('routes.measure_clear')" :aria-label="t('routes.measure_clear')" @click="clearMeasure">
        <i class="fa-solid fa-trash" aria-hidden="true"></i>
      </button>
    </div>

    <!-- Overlays -->
    <!-- Consigne « cliquez pour tracer » : masquée en mode mesure (le clic n'ajoute
         alors rien au tracé, et elle occuperait la place du bandeau de mesure). -->
    <div v-if="routeStore.waypoints.value.length === 0 && !measureMode" class="map-overlay-hint">
      <i class="fa-solid fa-hand-pointer" aria-hidden="true"></i>
      <span>{{ t('routes.click_hint') }}</span>
    </div>
    <div v-if="routeStore.isFetchingRoute.value || routeStore.isFetchingElevation.value || placesStore.isFetchingPlaces.value" class="map-overlay-loading">
      <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>
      <span v-if="routeStore.isFetchingRoute.value">{{ t('routes.computing_route') }}</span>
      <span v-else-if="routeStore.isFetchingElevation.value">{{ t('routes.computing_elevation') }}</span>
      <span v-else>{{ t('routes.places_loading') }}</span>
    </div>
    <!-- Échec chargement POI — affiché uniquement sur mobile, la sidebar gérant le cas sur desktop -->
    <button
      v-if="placesStore.placesFetchFailed.value"
      type="button"
      class="map-overlay-places-error"
      @click="emit('retry-places')"
    >
      <span>{{ t('routes.places_error') }}</span>
      <span class="map-overlay-places-retry">
        <i class="fa-solid fa-rotate-right me-1" aria-hidden="true"></i>{{ t('routes.places_retry') }}
      </span>
    </button>

    <!-- Mobile stats toggle -->
    <button type="button" class="btn btn-light btn-sm shadow-sm mobile-sheet-toggle" @click="$emit('toggle-mobile-sheet')">
      <i :class="`fa-solid ${sportIcon()} me-1`" aria-hidden="true"></i>
      <i class="fa-solid fa-chart-area me-1" aria-hidden="true"></i>
      <span v-if="routeStore.hasGeometry.value">
        {{ routeStore.distanceM.value >= 1000 ? (routeStore.distanceM.value / 1000).toFixed(2) + ' km' : Math.round(routeStore.distanceM.value) + ' m' }}
        · +{{ Math.round(routeStore.elevGainM.value) }} m
      </span>
      <span v-else>Stats</span>
    </button>

    <!-- Dialogue de création d'un POI sauvegardé (mode « poser un POI ») -->
    <div v-if="poiDialog" class="poi-dialog-backdrop" @click.self="poiDialog = null">
      <div class="poi-dialog card shadow">
        <div class="card-body">
          <h6 class="mb-2">{{ t('routes.place_poi') }}</h6>
          <input v-model="poiDialog.name" class="form-control form-control-sm mb-2"
            :placeholder="t('routes.poi_name')" autofocus @keyup.enter="savePoiFromDialog" />
          <select v-model="poiDialog.category" class="form-select form-select-sm mb-3">
            <option v-for="c in POI_CATS" :key="c.key" :value="c.key">{{ t(`profile.poi.${c.labelKey}`) }}</option>
          </select>
          <div class="d-flex gap-2 justify-content-end">
            <button type="button" class="btn btn-sm btn-light" @click="poiDialog = null">{{ t('routes.cancel') }}</button>
            <button type="button" class="btn btn-sm btn-primary" @click="savePoiFromDialog">{{ t('routes.save_poi') }}</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Dialogue de création d'un repère (mode « poser un repère ») -->
    <div v-if="markerDialog" class="poi-dialog-backdrop" @click.self="markerDialog = null">
      <div class="poi-dialog card shadow">
        <div class="card-body">
          <h6 class="mb-2">{{ t('routes.place_marker') }}</h6>
          <select v-model="markerDialog.kind" class="form-select form-select-sm mb-2">
            <option v-for="m in MARKER_KIND_LIST" :key="m.kind" :value="m.kind">{{ t(m.labelKey) }}</option>
          </select>
          <input v-model="markerDialog.label" class="form-control form-control-sm mb-3"
            :placeholder="t('routes.marker_label')" @keyup.enter="saveMarkerFromDialog" />
          <div class="d-flex gap-2 justify-content-end">
            <button type="button" class="btn btn-sm btn-light" @click="markerDialog = null">{{ t('routes.cancel') }}</button>
            <button type="button" class="btn btn-sm btn-primary" @click="saveMarkerFromDialog">{{ t('routes.save_poi') }}</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Surimpressions du parent (pile d'alertes). Elles vivent DANS .map-wrap et non à
         côté : en plein écran .map-wrap passe en position:fixed + z-index 1020, donc tout
         élément resté dehors se retrouve à la fois mal positionné et derrière la carte.
         En dernier dans le DOM pour passer au-dessus du reste de la carte. -->
    <slot name="overlays"></slot>
  </div>
</template>

<style scoped src="./RouteBuilderMap.css"></style>
<style src="../styles/routeBuilderMarkers.css"></style>
