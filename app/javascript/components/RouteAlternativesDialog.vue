<script setup lang="ts">
// Dialogue de comparaison des variantes d'un tronçon. Rejoue le tronçon actuel (en
// référence, tracé neutre) et les variantes BRouter (colorées) sur une carte MapLibre
// dédiée. Un clic sur une variante (carte ou pastille) la sélectionne : ses stats et le
// bouton « Choisir » apparaissent alors dans la barre du bas — pas en infobulle sur la
// carte, qui masquerait justement les tracés qu'on compare. Le montage/démontage de la
// carte suit le cycle de vie du composant (la modale est montée via v-if côté parent).
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { t } from '../i18n'
import { mapStyleFor } from '../mapStyles'
import RoutingProfileSelect from './RoutingProfileSelect.vue'
import { computeGainLoss, formatDistancePrecise, formatDistanceShort, formatDuration, haversine } from '../routeHelpers'
import type { Coord, LngLat } from '../routeHelpers'
import { speedForSport } from '../userPreferences'
import type { Sport } from '../userPreferences'
import type { EdgeClass } from '../surfaces'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { speedModelFor } from '../stores/speedModelStore'
import { EMPTY_METRICS, localMetrics, networkMetrics } from '../variantMetrics'
import type { MetricKey, MetricsContext, VariantMetrics } from '../variantMetrics'

interface AltView {
  idx: number
  coords: Coord[]
  distanceM: number
  gainM: number
  lossM: number
  classes?: EdgeClass[]
  color: string
  deltaDistanceM: number
  deltaGainM: number
}

const props = defineProps<{
  alternatives: AltView[]
  currentCoords: Coord[]
  // Tracé complet en cours (vide s'il n'y en a pas) et choix des deux points.
  routeCoords: Coord[]
  picking: boolean
  startPoint: LngLat | null
  endPoint: LngLat | null
  initialView: { center: LngLat; zoom: number } | null
  // Revêtement et type de voie du tronçon actuel (surfaceStore), pour le comparer aux variantes.
  currentClasses: EdgeClass[] | null
  mapStyleId: string
  // Sport + profil BRouter utilisés pour chercher les variantes de CE tronçon : le
  // parent les initialise sur ceux de l'itinéraire, la dialogue permet d'en changer
  // (relance de la recherche) sans modifier l'itinéraire.
  sport: Sport
  profile: string
  loading: boolean
  // Passe d'élargissement en cours : les variantes déjà trouvées restent affichées.
  widening: boolean
  // Reste-t-il un palier de rayon à essayer ?
  canWiden: boolean
  // Rayon du prochain palier, et progression dans les paliers praticables sur ce tronçon.
  widenRadiusM: number
  widenStep: number
  widenLevels: number
  // Message court quand un élargissement n'a rien apporté de neuf.
  widenNote: string | null
  error: string | null
}>()

const emit = defineEmits<{
  close: []
  select: [altId: number]
  'update:sport': [sport: Sport]
  'update:profile': [profile: string]
  widen: []
  pick: [which: 'start' | 'end', at: LngLat]
  'clear-points': []
  search: []
  'edit-points': []
}>()

const SPORTS: Sport[] = ['cycling', 'mtb', 'hiking']
function sportIcon(s: Sport) {
  return s === 'skitour' || s === 'nordic' ? 'fa-person-skiing-nordic' : s === 'snowshoe' ? 'fa-shoe-prints' : s === 'hiking' ? 'fa-person-hiking' : s === 'mtb' ? 'fa-mountain' : 'fa-bicycle'
}

const mapEl = ref<HTMLElement | null>(null)
// Survol (carte ou pastille) et tracé choisi. Le choisi l'emporte : tant qu'il est là,
// promener la souris ailleurs ne défait pas la mise en avant. `CURRENT_ID` désigne le
// tracé actuel, manipulé comme une variante de plus (survol, sélection, mise en retrait
// des autres) — le choisir revient à ne rien changer, donc à fermer la modale.
const CURRENT_ID = -1
const hoveredId = ref<number | null>(null)
const selectedId = ref<number | null>(null)
const highlightedId = computed(() => selectedId.value ?? hoveredId.value)

function chooseSelected() {
  if (selectedId.value == null) return
  if (selectedId.value === CURRENT_ID) emit('close')
  else emit('select', selectedId.value)
}

// Instance MapLibre + module (chargés dynamiquement, comme la carte principale).
let mapInstance: any = null
let _maplibregl: any = null
let mapReady = false
// Marqueurs des deux extrémités du tronçon : elles sont communes au tracé actuel et à
// toutes les variantes, ce sont les seuls points fixes de la comparaison.
let endpointMarkers: any[] = []

const CURRENT_COLOR = '#64748b' // gris ardoise : le tronçon actuel, en référence
// Quand un tracé est survolé/choisi, les autres sont carrément masqués : on ne compare
// bien qu'un tracé à la fois. Les pastilles, elles, restent visibles (à 30 %, cf. CSS) —
// ce sont elles qui permettent de revenir sur les tracés cachés.
const DIM_OPACITY = 0

// Écart d'une variante vs le tronçon actuel, avec signe explicite (± quand nul).
function fmtDelta(m: number, kind: 'dist' | 'elev'): string {
  const sign = m > 0 ? '+' : m < 0 ? '−' : '±'
  const abs = Math.abs(Math.round(m))
  return kind === 'elev' ? `${sign}${abs} m` : `${sign}${formatDistanceShort(abs)}`
}

// Pente moyenne : le D+ rapporté à la longueur (et non le dénivelé net), comme pour les
// montées — c'est ce qui dit à quel point ça grimpe.
function avgGrade(gainM: number, distanceM: number): number {
  return distanceM > 0 ? (gainM / distanceM) * 100 : 0
}

// Stats du tronçon actuel : les variantes arrivent chiffrées du parent, le tracé actuel
// n'est passé qu'en géométrie — on le mesure ici pour pouvoir l'afficher comme les autres.
const currentStats = computed(() => {
  const c = props.currentCoords
  let distanceM = 0
  for (let i = 1; i < c.length; i++) distanceM += haversine(c[i - 1], c[i])
  return { distanceM, gainM: computeGainLoss(c).gain }
})

async function initMap() {
  if (!mapEl.value) return
  const maplibregl = (await import('maplibre-gl')).default
  await import('maplibre-gl/dist/maplibre-gl.css')
  _maplibregl = maplibregl
  mapInstance = new maplibregl.Map({
    container: mapEl.value,
    style: mapStyleFor(props.mapStyleId) as any,
    center: props.initialView?.center ?? [8.23, 46.8],
    zoom: props.initialView?.zoom ?? 7,
    attributionControl: false,
  })
  mapInstance.addControl(new maplibregl.NavigationControl({ visualizePitch: false, showZoom: false }), 'top-right')
  mapInstance.addControl(new maplibregl.AttributionControl({ compact: true }))
  mapInstance.on('styleimagemissing', (e: any) => {
    mapInstance.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) })
  })
  mapInstance.on('load', () => {
    installLayers()
    mapReady = true
    mapInstance.resize()
    renderAlternatives()
  })
}

function installLayers() {
  // Tronçon actuel : trait pointillé neutre, sous les variantes (référence visuelle). Il
  // se survole et se sélectionne comme une variante, d'où le calque de saisie invisible :
  // un pointillé de 4 px est trop fin pour être visé au doigt ou à la souris.
  // Tracé en cours, en fond : il situe le tronçon et porte les points à choisir.
  mapInstance.addSource('alt-route', { type: 'geojson', data: emptyFeature() })
  mapInstance.addLayer({
    id: 'alt-route-line', type: 'line', source: 'alt-route',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#2563eb', 'line-width': 4, 'line-opacity': 0.45 },
  })
  mapInstance.addSource('alt-current', { type: 'geojson', data: emptyFeature() })
  mapInstance.addLayer({
    id: 'alt-current-line', type: 'line', source: 'alt-current',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': CURRENT_COLOR, 'line-width': 4, 'line-dasharray': [1.6, 1.4], 'line-opacity': 0.9 },
  })
  mapInstance.addLayer({
    id: 'alt-current-hit', type: 'line', source: 'alt-current',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': CURRENT_COLOR, 'line-width': 16, 'line-opacity': 0 },
  })
  // Variantes : bordure sombre + trait coloré ; la variante survolée/active est élargie
  // via l'état de feature `active`, et les autres reculent (`dimmed`) pour qu'on suive
  // celle qu'on regarde sans être brouillé par les tracés voisins.
  mapInstance.addSource('alt-variants', { type: 'geojson', data: emptyCollection() })
  mapInstance.addLayer({
    id: 'alt-variants-border', type: 'line', source: 'alt-variants',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': 'rgba(0,0,0,0.45)',
      'line-width': ['case', ['boolean', ['feature-state', 'active'], false], 12, 9],
      'line-opacity': ['case', ['boolean', ['feature-state', 'dimmed'], false], DIM_OPACITY, 1],
    },
  })
  mapInstance.addLayer({
    id: 'alt-variants-line', type: 'line', source: 'alt-variants',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['case', ['boolean', ['feature-state', 'active'], false], 7.5, 5],
      'line-opacity': [
        'case',
        ['boolean', ['feature-state', 'active'], false], 1,
        ['boolean', ['feature-state', 'dimmed'], false], DIM_OPACITY,
        0.85,
      ],
    },
  })
  mapInstance.on('mousemove', 'alt-variants-line', onLineMove)
  mapInstance.on('mouseleave', 'alt-variants-line', onLineLeave)
  mapInstance.on('click', 'alt-variants-line', onLineClick)
  mapInstance.on('mousemove', 'alt-current-hit', onCurrentMove)
  mapInstance.on('mouseleave', 'alt-current-hit', onLineLeave)
  mapInstance.on('click', 'alt-current-hit', onCurrentClick)
  mapInstance.on('click', onMapClick)
}

function emptyFeature() {
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [] } } as any
}
function emptyCollection() {
  return { type: 'FeatureCollection', features: [] } as any
}

// (Re)pose le tronçon actuel + les variantes et recadre la carte sur l'ensemble.
function renderAlternatives() {
  if (!mapReady || !mapInstance) return
  // La liste change (nouvelle passe d'élargissement) : les index ne désignent plus les
  // mêmes tracés, on repart sans sélection.
  selectedId.value = null
  hoveredId.value = null

  const cur = mapInstance.getSource('alt-current')
  if (cur) {
    cur.setData({
      type: 'Feature', properties: {},
      geometry: { type: 'LineString', coordinates: props.currentCoords.map(([lng, lat]) => [lng, lat]) },
    })
  }

  const variants = mapInstance.getSource('alt-variants')
  if (variants) {
    variants.setData({
      type: 'FeatureCollection',
      features: props.alternatives.map((alt, i) => ({
        type: 'Feature', id: i,
        properties: { altId: i, color: alt.color },
        geometry: { type: 'LineString', coordinates: alt.coords.map(([lng, lat]) => [lng, lat]) },
      })),
    })
  }
  // Les états de feature survivent au setData : on les remet à plat sur la nouvelle liste.
  paintHighlight(null)

  mapInstance.getSource('alt-route')?.setData({
    type: 'Feature', properties: {},
    geometry: { type: 'LineString', coordinates: props.routeCoords.map(([lng, lat]) => [lng, lat]) },
  })

  renderEndpoints()
  fitToAll()
}

// Pendant le choix des points, la carte ne se recadre pas sous le doigt.
function renderPoints() {
  if (!mapReady || !mapInstance) return
  mapInstance.getSource('alt-current')?.setData({
    type: 'Feature', properties: {},
    geometry: { type: 'LineString', coordinates: props.currentCoords.map(([lng, lat]) => [lng, lat]) },
  })
  renderEndpoints()
}

// Repose les deux marqueurs d'extrémité. Le sens est celui du tronçon dans l'itinéraire
// (départ = borne basse de la sélection), pour que la lecture des variantes suive le sens
// de parcours.
function renderEndpoints() {
  clearEndpoints()
  if (!mapInstance || !_maplibregl) return

  const ends = [
    { which: 'start' as const, at: props.startPoint, cls: 'raltd-end-marker raltd-end-marker--start', icon: 'fa-flag', label: t('routes.alternatives_start') },
    { which: 'end' as const, at: props.endPoint, cls: 'raltd-end-marker raltd-end-marker--finish', icon: 'fa-flag-checkered', label: t('routes.alternatives_end') },
  ]
  for (const e of ends) {
    if (!e.at) continue
    const el = document.createElement('div')
    el.className = e.cls
    el.title = e.label
    el.setAttribute('aria-label', e.label)
    el.innerHTML = `<i class="fa-solid ${e.icon}" aria-hidden="true"></i>`
    // Un clic sur un repère ne doit pas poser un point sur la carte.
    el.addEventListener('click', (ev) => ev.stopPropagation())
    const marker = new _maplibregl.Marker({ element: el, anchor: 'center', draggable: props.picking })
      .setLngLat(e.at).addTo(mapInstance)
    marker.on('dragend', () => {
      const { lng, lat } = marker.getLngLat()
      emit('pick', e.which, [lng, lat])
    })
    endpointMarkers.push(marker)
  }
}

function clearEndpoints() {
  endpointMarkers.forEach((m) => m.remove())
  endpointMarkers = []
}

function fitToAll() {
  const all: [number, number][] = []
  // Au choix des points : tout le tracé ; sans tracé, on garde la vue de la carte.
  if (props.picking) for (const [lng, lat] of props.routeCoords) all.push([lng, lat])
  for (const [lng, lat] of props.currentCoords) all.push([lng, lat])
  for (const alt of props.alternatives) for (const [lng, lat] of alt.coords) all.push([lng, lat])
  if (all.length < 2) return
  const bounds = new _maplibregl.LngLatBounds(all[0], all[0])
  for (const c of all) bounds.extend(c)
  mapInstance.fitBounds(bounds, { padding: 60, duration: 0 })
}

// Peint la mise en avant : le tracé visé passe en trait large et pleine opacité, tous les
// autres — tracé actuel compris — tombent à `DIM_OPACITY`. `null` remet tout à plat.
function paintHighlight(id: number | null) {
  if (!mapReady || !mapInstance) return
  for (let i = 0; i < props.alternatives.length; i++) {
    mapInstance.setFeatureState(
      { source: 'alt-variants', id: i },
      { active: id === i, dimmed: id != null && id !== i },
    )
  }
  // Le tracé actuel n'a qu'une feature : sa mise en avant passe par le paint du calque.
  const curActive = id === CURRENT_ID
  const curDimmed = id != null && !curActive
  mapInstance.setPaintProperty('alt-current-line', 'line-width', curActive ? 6 : 4)
  mapInstance.setPaintProperty('alt-current-line', 'line-opacity', curActive ? 1 : curDimmed ? DIM_OPACITY : 0.9)
}

watch(highlightedId, (id) => paintHighlight(id))

// Un point de la carte est-il sur une variante ? Les variantes passent devant le tracé
// actuel : quand les deux se superposent, c'est la variante qui répond au survol/clic.
function overVariant(point: any): boolean {
  return mapInstance
    .queryRenderedFeatures(point, { layers: ['alt-variants-line'] })
    .some((f: any) => isInteractive(f.properties?.altId ?? 0))
}

// Tant qu'un tracé est sélectionné, les autres sont masqués : ils ne doivent plus
// répondre à la souris. On ne vise pas ce qu'on ne voit pas, et un clic dans ce qui est
// devenu du vide doit désélectionner, pas attraper un tracé invisible.
function isInteractive(id: number): boolean {
  if (props.picking) return false
  return selectedId.value == null || selectedId.value === id
}

function onLineMove(e: any) {
  const f = e.features?.[0]
  if (!f) return
  const id = f.properties?.altId ?? 0
  if (!isInteractive(id)) return
  mapInstance.getCanvas().style.cursor = 'pointer'
  hoveredId.value = id
}

function onLineLeave() {
  mapInstance.getCanvas().style.cursor = ''
  hoveredId.value = null
}

function onLineClick(e: any) {
  const f = e.features?.[0]
  if (!f) return
  const id = f.properties?.altId ?? 0
  if (isInteractive(id)) selectedId.value = id
}

function onCurrentMove(e: any) {
  if (!isInteractive(CURRENT_ID) || overVariant(e.point)) return
  mapInstance.getCanvas().style.cursor = 'pointer'
  hoveredId.value = CURRENT_ID
}

function onCurrentClick(e: any) {
  if (!isInteractive(CURRENT_ID) || overVariant(e.point)) return
  selectedId.value = CURRENT_ID
}

// Clic à côté de tout tracé visible : on désélectionne (les handlers de calque ci-dessus
// ont déjà traité le cas « sur un tracé »).
function onMapClick(e: any) {
  if (props.picking) {
    // Premier clic : départ ; les suivants : arrivée (le départ se déplace au glisser).
    emit('pick', props.startPoint ? 'end' : 'start', [e.lngLat.lng, e.lngLat.lat])
    return
  }
  const hits = mapInstance.queryRenderedFeatures(e.point, { layers: ['alt-variants-line', 'alt-current-hit'] })
  const onVisible = hits.some((f: any) =>
    isInteractive(f.layer.id === 'alt-current-hit' ? CURRENT_ID : f.properties?.altId ?? 0),
  )
  if (!onVisible) selectedId.value = null
}

// Légende : survol → surligne la variante ; clic → la sélectionne (re-clic = désélection).
function onChipEnter(id: number) { hoveredId.value = id }
function onChipLeave() { hoveredId.value = null }
function onChipClick(id: number) {
  selectedId.value = selectedId.value === id ? null : id
}

// Échap : d'abord abandonner la sélection en cours, et seulement ensuite fermer.
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (selectedId.value != null) selectedId.value = null
  else emit('close')
}

// ─── Tableau comparatif ───────────────────────────────────────────────────────
// Une ligne par tracé (l'actuel d'abord). Durée, revêtement et sérénité sortent des données
// déjà là ; routes nouvelles, vent et soleil demandent le réseau et se remplissent au fil de
// l'eau (« … » en attendant, « — » si indisponible).
const metrics = ref<Record<number, VariantMetrics>>({})
const compareOpen = ref(true)
let metricsAbort: AbortController | null = null

function metricsContext(): MetricsContext {
  return {
    sport: props.sport,
    speedKmh: props.sport === routeStore.sport.value ? routeStore.avgSpeedKmh.value : speedForSport(props.sport),
    model: speedModelFor(props.sport),
    departure: sunStore.departure.value,
  }
}

async function computeMetrics() {
  metricsAbort?.abort()
  if (props.picking) { metrics.value = {}; return }
  const abort = (metricsAbort = new AbortController())
  const ctx = metricsContext()
  const rows: Array<{ id: number; coords: Coord[]; classes: EdgeClass[] | undefined }> = []
  if (props.currentCoords.length >= 2) {
    rows.push({ id: CURRENT_ID, coords: props.currentCoords, classes: props.currentClasses ?? undefined })
  }
  props.alternatives.forEach((a, i) => rows.push({ id: i, coords: a.coords, classes: a.classes }))
  const next: Record<number, VariantMetrics> = {}
  for (const r of rows) next[r.id] = { ...EMPTY_METRICS, ...localMetrics(r.coords, r.classes, ctx) }
  metrics.value = next
  // Un tracé après l'autre : le soleil charge des tuiles de relief, inutile d'en lancer six à la fois.
  for (const r of rows) {
    if (abort.signal.aborted) return
    await networkMetrics(r.coords, ctx, abort.signal, (key: MetricKey, value: number | null) => {
      if (metrics.value[r.id]) metrics.value[r.id][key] = value
    })
  }
}

type Column = {
  key: MetricKey | 'distance' | 'gain'
  label: string
  /** 'min' / 'max' : le meilleur est le plus petit / le plus grand ; absent : pas de meilleur. */
  best?: 'min' | 'max'
  pending: boolean
}
const COLUMNS = computed<Column[]>(() => [
  { key: 'distance', label: t('routes.compare.distance'), best: 'min', pending: false },
  { key: 'gain', label: t('routes.compare.gain'), best: 'min', pending: false },
  { key: 'durationS', label: t('routes.compare.duration'), best: 'min', pending: false },
  { key: 'paved', label: t('routes.compare.paved'), pending: false },
  { key: 'comfort', label: t('routes.compare.comfort'), best: 'max', pending: false },
  { key: 'fresh', label: t('routes.compare.fresh'), pending: true },
  { key: 'head', label: t('routes.compare.head'), best: 'min', pending: true },
  { key: 'sun', label: t('routes.compare.sun'), pending: true },
])

interface CompareRow { id: number; label: string; color: string | null; values: Record<string, number | null | undefined> }
const compareRows = computed<CompareRow[]>(() => {
  const rows: CompareRow[] = []
  if (props.currentCoords.length >= 2) {
    rows.push({
      id: CURRENT_ID, label: t('routes.alternatives_current'), color: null,
      values: { distance: currentStats.value.distanceM, gain: currentStats.value.gainM, ...metrics.value[CURRENT_ID] },
    })
  }
  props.alternatives.forEach((a, i) => rows.push({
    id: i, label: t('routes.alternatives_variant', { n: i + 1 }), color: a.color,
    values: { distance: a.distanceM, gain: a.gainM, ...metrics.value[i] },
  }))
  return rows
})

function isBest(col: Column, row: CompareRow): boolean {
  if (!col.best) return false
  const vals = compareRows.value.map((r) => r.values[col.key]).filter((v): v is number => v != null)
  const v = row.values[col.key]
  if (v == null || vals.length < 2) return false
  const target = col.best === 'min' ? Math.min(...vals) : Math.max(...vals)
  // Égalité à la précision affichée : deux « 12 % » ne désignent pas un gagnant.
  return Math.abs(v - target) <= (col.key === 'distance' ? 50 : col.key === 'gain' ? 5 : col.key === 'durationS' ? 60 : 0.005)
    && vals.some((x) => Math.abs(x - target) > (col.key === 'distance' ? 50 : col.key === 'gain' ? 5 : col.key === 'durationS' ? 60 : 0.005))
}

function cell(col: Column, row: CompareRow): string {
  const v = row.values[col.key]
  if (v == null) return col.pending && !metricsDone.value ? '…' : '—'
  switch (col.key) {
    case 'distance': return formatDistancePrecise(v)
    case 'gain': return `+${Math.round(v)} m`
    case 'durationS': return formatDuration(v)
    default: return `${Math.round(v * 100)} %`
  }
}
const metricsDone = ref(false)

watch(
  () => [props.alternatives, props.currentCoords, props.sport, props.currentClasses, props.picking],
  async () => { metricsDone.value = false; await computeMetrics(); metricsDone.value = true },
  { deep: false, immediate: true },
)

// Recadre / re-pose dès que les variantes arrivent (la modale s'ouvre pendant le
// chargement, la carte est déjà montée).
watch(() => [props.alternatives, props.picking], () => renderAlternatives(), { deep: false })
watch(() => [props.startPoint, props.endPoint], () => renderPoints())

onMounted(() => {
  initMap()
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  metricsAbort?.abort()
  clearEndpoints()
  if (mapInstance) { mapInstance.remove(); mapInstance = null }
})
</script>

<template>
  <div class="raltd-backdrop" @click.self="emit('close')">
    <div class="raltd-dialog shadow-lg">
      <div class="raltd-header">
        <span class="raltd-title">
          <i class="fa-solid fa-code-branch me-1" aria-hidden="true"></i>
          {{ t('routes.alternatives_title') }}
        </span>

        <!-- Sport + profil de routage du tronçon : changer l'un ou l'autre relance la
             recherche de variantes (l'itinéraire, lui, n'est pas modifié). -->
        <div class="raltd-routing">
          <div class="btn-group btn-group-sm" role="group" :aria-label="t('routes.wt_sport')">
            <button
              v-for="s in SPORTS"
              :key="s"
              type="button"
              class="btn"
              :class="sport === s ? 'btn-primary' : 'btn-outline-secondary'"
              :title="t(`routes.wt_sport_${s}`)"
              :aria-label="t(`routes.wt_sport_${s}`)"
              :disabled="loading"
              @click="emit('update:sport', s)"
            >
              <i :class="`fa-solid ${sportIcon(s)}`" aria-hidden="true"></i>
            </button>
          </div>
          <RoutingProfileSelect
            :model-value="profile"
            :sport="sport"
            :disabled="loading"
            :aria-label="t('routes.profile_label')"
            class="raltd-profile-select" select-class="form-select-sm"
            @update:model-value="emit('update:profile', $event)"
          />
        </div>

        <button type="button" class="raltd-close" :aria-label="t('routes.close')" @click="emit('close')">×</button>
      </div>

      <div class="raltd-body">
        <div class="raltd-map-wrap">
          <div ref="mapEl" class="raltd-map"></div>

          <div v-if="picking" class="raltd-pick-hint">
            {{ t(!startPoint ? 'routes.alternatives_pick_start' : !endPoint ? 'routes.alternatives_pick_end' : 'routes.alternatives_pick_ready') }}
            <template v-if="routeCoords.length"> {{ t('routes.alternatives_pick_on_route') }}</template>
          </div>
          <div v-else-if="loading || (widening && !alternatives.length)" class="raltd-overlay">
            <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>
            {{ t('routes.alternatives_loading') }}
          </div>
          <div v-else-if="error" class="raltd-overlay text-danger">
            {{ error }}
          </div>
          <div v-else-if="!alternatives.length" class="raltd-overlay">
            {{ t('routes.alternatives_none') }}
          </div>
        </div>

        <!-- Toujours rendu hors chargement initial : le bouton « chercher plus large »
             doit rester atteignable même quand aucune variante n'a été trouvée, c'est
             justement là qu'il sert. -->
        <div v-if="picking" class="raltd-pick-bar">
          <button type="button" class="btn btn-sm btn-outline-secondary" :disabled="!startPoint && !endPoint" @click="emit('clear-points')">
            {{ t('routes.alternatives_clear_points') }}
          </button>
          <button type="button" class="btn btn-sm btn-primary" :disabled="!startPoint || !endPoint" @click="emit('search')">
            <i class="fa-solid fa-code-branch me-1" aria-hidden="true"></i>{{ t('routes.alternatives_search') }}
          </button>
        </div>
        <div v-else-if="!loading" class="raltd-legend">
          <div class="raltd-legend-main">
            <span v-if="alternatives.length" class="raltd-hint">{{ t('routes.alternatives_hint') }}</span>
            <!-- `div` et non `button` : la pastille sélectionnée contient elle-même le
                 bouton « Choisir », et un bouton dans un bouton est invalide. D'où le
                 rôle + la gestion clavier à la main (`.self` pour ne pas intercepter la
                 touche Entrée destinée au bouton interne). -->
            <div v-if="alternatives.length" class="raltd-chips">
              <div
                v-if="currentCoords.length >= 2"
                class="raltd-chip"
                role="button"
                tabindex="0"
                :aria-pressed="selectedId === CURRENT_ID"
                :class="{
                  'raltd-chip--active': highlightedId === CURRENT_ID,
                  'raltd-chip--selected': selectedId === CURRENT_ID,
                  'raltd-chip--dimmed': highlightedId !== null && highlightedId !== CURRENT_ID,
                }"
                @mouseenter="onChipEnter(CURRENT_ID)"
                @mouseleave="onChipLeave"
                @focus="onChipEnter(CURRENT_ID)"
                @blur="onChipLeave"
                @click="onChipClick(CURRENT_ID)"
                @keydown.enter.self.prevent="onChipClick(CURRENT_ID)"
                @keydown.space.self.prevent="onChipClick(CURRENT_ID)"
              >
                <span class="raltd-swatch raltd-swatch--dashed"></span>
                {{ t('routes.alternatives_current') }}
                <span class="raltd-chip-grade" :title="t('routes.alternatives_avg_grade')">
                  {{ avgGrade(currentStats.gainM, currentStats.distanceM).toFixed(1) }}%
                </span>
                <!-- Choisir le tracé actuel = ne rien changer : on referme, c'est tout. -->
                <button
                  v-if="selectedId === CURRENT_ID"
                  type="button"
                  class="raltd-choose"
                  @click.stop="chooseSelected"
                >
                  {{ t('routes.alternatives_keep_current') }}
                </button>
              </div>
              <div
                v-for="(alt, i) in alternatives"
                :key="i"
                class="raltd-chip"
                role="button"
                tabindex="0"
                :aria-pressed="selectedId === i"
                :class="{
                  'raltd-chip--active': highlightedId === i,
                  'raltd-chip--selected': selectedId === i,
                  'raltd-chip--dimmed': highlightedId !== null && highlightedId !== i,
                }"
                @mouseenter="onChipEnter(i)"
                @mouseleave="onChipLeave"
                @focus="onChipEnter(i)"
                @blur="onChipLeave"
                @click="onChipClick(i)"
                @keydown.enter.self.prevent="onChipClick(i)"
                @keydown.space.self.prevent="onChipClick(i)"
              >
                <span class="raltd-swatch" :style="{ background: alt.color }"></span>
                {{ t('routes.alternatives_variant', { n: i + 1 }) }}
                <span
                  v-if="currentCoords.length >= 2"
                  class="raltd-chip-delta"
                  :class="alt.deltaDistanceM <= 0 ? 'raltd-pos' : 'raltd-neg'"
                  :title="`${t('routes.alternatives_delta_distance')} — ${formatDistancePrecise(alt.distanceM)}`"
                >
                  {{ fmtDelta(alt.deltaDistanceM, 'dist') }}
                </span>
                <span
                  v-if="currentCoords.length >= 2"
                  class="raltd-chip-delta"
                  :class="alt.deltaGainM <= 0 ? 'raltd-pos' : 'raltd-neg'"
                  :title="`${t('routes.alternatives_delta_gain')} — +${Math.round(alt.gainM)} m`"
                >
                  {{ fmtDelta(alt.deltaGainM, 'elev') }}
                </span>
                <span class="raltd-chip-grade" :title="t('routes.alternatives_avg_grade')">
                  {{ avgGrade(alt.gainM, alt.distanceM).toFixed(1) }}%
                </span>
                <button
                  v-if="selectedId === i"
                  type="button"
                  class="raltd-choose"
                  @click.stop="chooseSelected"
                >
                  {{ t('routes.apply_alternative') }}
                </button>
              </div>
            </div>
            <div v-if="alternatives.length" class="raltd-compare">
              <button type="button" class="raltd-compare-toggle" :aria-expanded="compareOpen" @click="compareOpen = !compareOpen">
                <i class="fa-solid" :class="compareOpen ? 'fa-chevron-down' : 'fa-chevron-right'" aria-hidden="true"></i>
                {{ t('routes.compare.title') }}
              </button>
              <div v-if="compareOpen" class="raltd-compare-scroll">
                <table class="raltd-compare-table">
                  <thead>
                    <tr>
                      <th></th>
                      <th v-for="c in COLUMNS" :key="c.key">{{ c.label }}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="r in compareRows" :key="r.id"
                      :class="{ 'is-selected': selectedId === r.id, 'is-dimmed': highlightedId !== null && highlightedId !== r.id }"
                      @mouseenter="onChipEnter(r.id)" @mouseleave="onChipLeave" @click="onChipClick(r.id)">
                      <th scope="row">
                        <span class="raltd-swatch" :class="{ 'raltd-swatch--dashed': r.color == null }" :style="r.color ? { background: r.color } : undefined"></span>
                        {{ r.label }}
                      </th>
                      <td v-for="c in COLUMNS" :key="c.key" :class="{ 'is-best': isBest(c, r) }">{{ cell(c, r) }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-if="compareOpen" class="raltd-compare-hint">{{ t('routes.compare.hint') }}</div>
            </div>
          </div>

          <button type="button" class="btn btn-sm btn-outline-secondary" @click="emit('edit-points')">
            <i class="fa-solid fa-location-dot me-1" aria-hidden="true"></i>{{ t('routes.alternatives_edit_points') }}
          </button>
          <span v-if="widenNote" class="raltd-widen-note">{{ widenNote }}</span>
          <button
            v-if="canWiden"
            type="button"
            class="btn btn-sm btn-outline-secondary raltd-widen"
            :title="t('routes.alternatives_widen_title', { radius: formatDistancePrecise(widenRadiusM) })"
            :disabled="widening"
            @click="emit('widen')"
          >
            <span v-if="widening" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
            <i v-else class="fa-solid fa-arrows-left-right-to-line me-1" aria-hidden="true"></i>
            {{ t('routes.alternatives_widen') }}
            <span class="raltd-widen-radius">{{ formatDistancePrecise(widenRadiusM) }}</span>
            <span v-if="widenLevels > 1" class="raltd-widen-level">{{ widenStep + 1 }}/{{ widenLevels }}</span>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.raltd-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}
.raltd-dialog {
  background: var(--bs-body-bg);
  border-radius: 0.75rem;
  width: min(1280px, 96vw);
  height: min(860px, 92vh);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.raltd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.85rem 1.1rem;
  border-bottom: 1px solid var(--bs-border-color);
  flex: none;
}
.raltd-title { font-weight: 600; }
/* Sélecteur sport + profil : collé à droite, juste avant la croix de fermeture. */
.raltd-routing {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-left: auto;
  margin-right: 0.5rem;
  min-width: 0;
}
.raltd-profile-select { width: auto; max-width: 14rem; }
.raltd-close {
  border: none;
  background: transparent;
  font-size: 1.5rem;
  line-height: 1;
  color: var(--bs-secondary-color);
  cursor: pointer;
  padding: 0 0.25rem;
}
.raltd-close:hover { color: var(--bs-body-color); }
.raltd-body {
  display: flex;
  flex-direction: column;
  min-height: 0;
  flex: 1;
}
.raltd-map-wrap {
  position: relative;
  flex: 1;
  min-height: 260px;
}
.raltd-map { position: absolute; inset: 0; }
.raltd-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(var(--bs-body-bg-rgb), 0.82);
  font-size: 0.95rem;
  color: var(--bs-body-color);
  z-index: 1;
}
.raltd-pick-hint {
  position: absolute;
  top: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
  width: max-content;
  max-width: calc(100% - 5rem);
  padding: 0.35rem 0.75rem;
  border-radius: var(--bs-border-radius);
  background: rgba(var(--bs-body-bg-rgb), 0.92);
  font-size: 0.85rem;
  pointer-events: none;
}
.raltd-pick-bar {
  flex: none;
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.7rem 1rem 0.9rem;
}
.raltd-legend {
  flex: none;
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 0.75rem;
  padding: 0.7rem 1rem 0.9rem;
  border-top: 1px solid var(--bs-border-color);
  background: var(--bs-tertiary-bg);
}
.raltd-legend-main { flex: 1; min-width: 0; }
.raltd-widen { flex: none; white-space: nowrap; }
.raltd-widen-radius { font-weight: 600; margin-left: 0.35rem; }
.raltd-widen-level {
  margin-left: 0.4rem;
  font-size: 0.75rem;
  opacity: 0.7;
  font-variant-numeric: tabular-nums;
}
.raltd-widen-note {
  flex: none;
  font-size: 0.8rem;
  color: var(--bs-secondary-color);
  padding-bottom: 0.35rem;
}
.raltd-hint {
  display: block;
  font-size: 0.8rem;
  color: var(--bs-secondary-color);
  margin-bottom: 0.5rem;
}
.raltd-chips { display: flex; flex-wrap: wrap; gap: 0.5rem; }
.raltd-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  border: 1px solid var(--bs-border-color);
  background: var(--bs-body-bg);
  border-radius: 999px;
  padding: 0.3rem 0.7rem;
  font-size: 0.85rem;
  color: var(--bs-body-color);
  cursor: pointer;
  transition: border-color 0.12s, box-shadow 0.12s, opacity 0.12s;
}
.raltd-chip:hover, .raltd-chip--active {
  border-color: #0096c7;
  box-shadow: 0 0 0 1px #0096c7;
}
.raltd-chip--selected {
  border-color: #0096c7;
  box-shadow: 0 0 0 2px #0096c7;
}
/* Même mise en retrait que les tracés correspondants sur la carte. */
.raltd-chip--dimmed { opacity: 0.3; }
.raltd-chip-delta { font-weight: 600; font-variant-numeric: tabular-nums; }
/* Pente moyenne : valeur absolue (pas un écart) — en retrait pour ne pas la confondre
   avec les deux écarts qui la précèdent. */
.raltd-chip-grade {
  color: var(--bs-secondary-color);
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  padding-left: 0.35rem;
  border-left: 1px solid var(--bs-border-color);
}
.raltd-swatch {
  width: 14px;
  height: 4px;
  border-radius: 2px;
  display: inline-block;
}
.raltd-swatch--dashed {
  background: repeating-linear-gradient(90deg, #64748b 0 4px, transparent 4px 7px);
}
.raltd-pos { color: #16a34a; }
.raltd-neg { color: var(--bs-secondary-color); }

/* Bouton d'action, à l'intérieur de la pastille sélectionnée : il déborde du padding de
   la pastille pour en occuper le bord droit sans la faire grossir en hauteur. */
.raltd-choose {
  margin: -0.3rem -0.6rem -0.3rem 0.1rem;
  border: none;
  border-radius: 999px;
  background: #0096c7;
  color: #fff;
  font-weight: 600;
  font-size: 0.82rem;
  padding: 0.3rem 0.8rem;
  cursor: pointer;
}
.raltd-choose:hover { background: #007ea7; }

/* Sur téléphone : plein écran pour laisser la carte respirer et faciliter le clic. */
@media (max-width: 640px) {
  .raltd-backdrop { padding: 0; }
  .raltd-dialog {
    width: 100%;
    height: 100%;
    max-height: 100%;
    border-radius: 0;
  }
  /* Le sélecteur de routage passe sous le titre : la barre serait sinon illisible. */
  .raltd-header { flex-wrap: wrap; padding: 0.6rem 0.8rem; }
  .raltd-routing {
    order: 3;
    width: 100%;
    margin: 0.5rem 0 0;
  }
  .raltd-profile-select { flex: 1; max-width: none; }
  /* Toute la zone (indice, pastilles, bouton « chercher plus large ») défile
     ensemble plutôt que de grandir librement avec le nombre d'alternatives :
     ça écraserait la carte. Le bouton est déjà le dernier enfant du DOM, il
     se retrouve donc naturellement en bas de la zone défilante. */
  .raltd-legend {
    padding: 0.6rem 0.8rem 0.75rem;
    flex-direction: column;
    flex-wrap: nowrap;
    align-items: stretch;
    max-height: 20vh;
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .raltd-hint { margin-bottom: 0.4rem; }
  /* Une alternative par ligne, pleine largeur : plus lisible qu'une grille de
     pastilles compactes une fois la zone réduite à 20vh. */
  .raltd-chips { flex-direction: column; flex-wrap: nowrap; }
  .raltd-chip { width: 100%; }
  .raltd-widen-note,
  .raltd-widen { width: 100%; }
  .raltd-widen { white-space: normal; }
}

.raltd-compare { margin-top: 0.5rem; font-size: 0.8rem; }
.raltd-compare-toggle { border: 0; background: transparent; color: var(--bs-secondary-color); padding: 0; font-weight: 600; }
.raltd-compare-scroll { overflow-x: auto; margin-top: 0.25rem; }
.raltd-compare-table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
.raltd-compare-table th, .raltd-compare-table td { padding: 0.2rem 0.5rem; text-align: end; white-space: nowrap; border-bottom: 1px solid var(--bs-border-color-translucent); }
.raltd-compare-table thead th { color: var(--bs-secondary-color); font-weight: 500; }
.raltd-compare-table tbody th { text-align: start; font-weight: 600; }
.raltd-compare-table tbody tr { cursor: pointer; }
.raltd-compare-table tbody tr:hover, .raltd-compare-table tbody tr.is-selected { background: var(--bs-tertiary-bg); }
.raltd-compare-table tbody tr.is-dimmed { opacity: 0.45; }
.raltd-compare-table td.is-best { color: var(--bs-success-text-emphasis); font-weight: 700; }
.raltd-compare-hint { color: var(--bs-secondary-color); font-size: 0.72rem; margin-top: 0.25rem; }
</style>

<!-- Styles des marqueurs d'extrémité : non-scoped car leur DOM est créé dynamiquement et
     n'hérite donc pas de l'attribut de scope du composant. -->
<style>
.raltd-end-marker {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 2px solid #fff;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-size: 0.72rem;
  cursor: default;
}
.raltd-end-marker--start { background: #16a34a; }
.raltd-end-marker--finish { background: #111827; }
</style>
