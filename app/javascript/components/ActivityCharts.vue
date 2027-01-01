<script setup lang="ts">
import { themeChart } from '../chartTheme'
import { drawSelectionGrip } from '../chartSelectionGrip'
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { Tooltip } from 'bootstrap'
import { t } from '../i18n'
import {
  chartIcons,
  chartDefs,
  defByKey,
  STREAM_CHIP_ORDER,
  fmt,
  formatDuration,
  formatHMS,
  formatKm,
  downsampleIndices,
  detectPauses,
  bestEffortWindow,
  detectRecordingGaps,
  computeElevGain,
  elevGainOptions,
  GRADE_BUCKETS,
  bucketGrade,
  gradeForIndex,
  streamIsMeaningful,
  normalizedPower,
  efficiencyFactor,
} from '../activityHelpers'
import { buildTooltipHtml } from '../activityTooltip'
import { csrfToken } from '../csrf'
import { POWER_ZONES, HR_ZONES, zoneKeyForValue, intensityZoneColor } from '../composables/useTrainingPlan'

const props = defineProps({
  // Nécessaires pour interroger /zones (seuil FTP + présence de zones puissance pour
  // CETTE activité) — la pastille de coloration du graphique de puissance en a besoin.
  activityId: { type: [String, Number], default: null },
  source: { type: String, default: 'strava' }, // 'strava' or 'imported'
  streams: { type: Object, default: null },
  activity: { type: Object, default: null },
  streamsLoading: { type: Boolean, default: false },
  streamsError: { type: String, default: null },
  // Cross-component selection (driven by parent — chart click, map drag,
  // climb-marker click, stats-row click). We watch it to repaint the band
  // overlay + flags, and emit `select-segment` / `clear-selection` when the
  // user drags on a chart.
  selection: { type: Object, default: null },
  // Données de capteur écartées ({ channels, ranges: [{ from, to, channels? }] }, from/to en
  // secondes) — les plages sont peintes en bandes hachurées, les streams reçus sont déjà masqués.
  exclusions: { type: Object, default: () => ({}) },
  // Valeurs masquées (même forme que `streams`, nil hors des plages) — tracées en fantôme.
  ignoredStreams: { type: Object, default: () => ({}) },
  // Tours de l'appareil (LapRow[]) — dessinés en traits verticaux numérotés.
  laps: { type: Array, default: () => [] },
  // v-model:x-axis — propagated up so MapCard can pick the right unit in the
  // route-hover tooltip.
  xAxis: { type: String, default: 'distance' },
  // v-model:visible-streams — exposed up so MapCard's tooltip can list the
  // currently-rendered stream rows.
  visibleStreams: { type: Array, default: () => [] },
  // v-model:zoom-range — { xMin, xMax } | null. Alimenté par le bouton
  // « Zoomer sur la sélection » et le pincement tactile.
  zoomRange: { type: Object, default: null },
  // v-model:collapsed — persisted by the parent (localStorage).
  collapsed: { type: Boolean, default: false },
  // Coloration par pente (« couleur des tracés ») — pilotée par le même bouton que la
  // carte (ActivityMapCard). Quand elle est active, le remplissage sous la courbe
  // d'altitude est teinté par bucket de pente, comme le tracé de la carte.
  showGrade: { type: Boolean, default: false },
  // Page sans compte (partage en direct) : pas de préréglages enregistrés, et les flux
  // s'allongent en cours de route, donc on redessine à chaque nouvel arrivage.
  publicView: { type: Boolean, default: false },
})

const emit = defineEmits([
  'select-segment',
  'clear-selection',
  'update:xAxis',
  'update:visibleStreams',
  'update:zoomRange',
  'update:collapsed',
])

// ─── Layout (chart groups, presets, drag/drop state) ─────────────────────
function defaultLayout() {
  return chartDefs.map((def) => ({ id: def.key, streams: [def.key], collapsed: false }))
}

const chartLayout = ref(defaultLayout())
const layoutSaving = ref(false)
const layoutDirty = ref(false)
const savedLayouts = ref([]) // [{ id, name, layout }]
const selectedLayoutId = ref(null)
const lastUsedId = ref(null) // persisted on the server
const dragSourceId = ref(null)
const dragOverGroupId = ref(null)
const dragOverSlotIndex = ref(null)
const isCopyMode = ref(false) // true while the pointer is on the "copy" half
const hiddenDatasets = ref(new Map()) // groupId → Set<datasetIdx>
// Sur mobile, les contrôles du header (zoom/sélection/preset/axe) sont repliés dans un
// menu déroulant ouvert par un bouton « réglages », pour ne pas manger la moitié de l'écran.
const mobileControlsOpen = ref(false)

// ─── Pastilles « colorier par zone » (puissance / fréquence cardiaque) ────────
// Même endpoint /zones que l'onglet Zones (ActivityZones.vue) et la carte
// (ActivityMapCard) — fetché indépendamment ici, avec le même compromis assumé de
// doublon de requête : ce panneau est visible dès l'onglet Analyse, avant que l'onglet
// Zones (chargé paresseusement) n'ait pu le faire.
interface ActivityZonesPayload {
  power: unknown | null
  hr: unknown | null
  ftp: number | null
  lthr: number | null
}
const zonesData = ref<ActivityZonesPayload | null>(null)
const zonesUrl = computed(() => (props.source === 'imported'
  ? `/api/imported_activities/${props.activityId}/zones`
  : `/strava/activities/${props.activityId}/zones`))
const hasPowerZones = computed(() => !!zonesData.value?.power && !!zonesData.value?.ftp)
const hasHrZones = computed(() => !!zonesData.value?.hr && !!zonesData.value?.lthr)

// ─── Meilleures moyennes 10/20/30/60′ (puissance, cardio) ─────────────────────
// Calculées une fois par jeu de streams ; un clic pose la fenêtre comme une sélection
// ordinaire (mêmes stats, même zoom, même carte). Une durée plus longue que le temps
// en mouvement n'a pas de bouton plutôt qu'un bouton mort.
const BEST_EFFORT_MINUTES = [10, 20, 30, 60]
const BEST_EFFORT_STREAMS = ['watts', 'heartrate']
const bestEfforts = computed(() => {
  const time = props.streams?.time?.data
  const moving = props.streams?.moving?.data
  const out: Record<string, { minutes: number; startIdx: number; endIdx: number; mean: number }[]> = {}
  for (const key of BEST_EFFORT_STREAMS) {
    const values = props.streams?.[key]?.data
    out[key] = BEST_EFFORT_MINUTES
      .map((minutes) => {
        const w = bestEffortWindow(time, values, moving, minutes * 60)
        return w ? { minutes, ...w } : null
      })
      .filter((w) => w != null)
  }
  return out
})
function bestEffortsFor(group) {
  return BEST_EFFORT_STREAMS
    .filter((key) => group.streams.includes(key) && bestEfforts.value[key]?.length > 0)
    .map((key) => ({ key, efforts: bestEfforts.value[key] }))
}
function isBestEffortSelected(effort) {
  return props.selection?.startIdx === effort.startIdx && props.selection?.endIdx === effort.endIdx
}
function selectBestEffort(effort) {
  if (isBestEffortSelected(effort)) emit('clear-selection')
  else emit('select-segment', effort.startIdx, effort.endIdx)
}

async function fetchZones() {
  if (props.activityId == null) return
  try {
    const res = await fetch(zonesUrl.value, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) return
    zonesData.value = await res.json()
  } catch {
    // Best-effort — sans ces données, les pastilles restent juste masquées.
  }
}

// Coloration de la courbe elle-même, le long du parcours.
const showPowerZoneColor = ref(true)
const showHrZoneColor = ref(false)
// Coloration du dénivelé (pente) sur le graphique d'altitude : propre au graphique, activée
// par défaut (indépendante du bouton de la carte, dont l'état initial dépend des préférences).
const showGradeColor = ref(true)

// Bornes Y manuelles par flux (unités affichées) ; vide = automatique. Mémorisées par
// navigateur, comme une préférence d'affichage.
const AXIS_RANGES_KEY = 'activityCharts.axisRanges'
function loadAxisRanges() {
  try {
    const raw = JSON.parse(localStorage.getItem(AXIS_RANGES_KEY) || '{}')
    return raw && typeof raw === 'object' ? raw : {}
  } catch { return {} }
}
const axisRanges = ref(loadAxisRanges())
// Sélection libre (rectangle, horizontal + vertical) par graphique : la partie horizontale
// sélectionne le segment comme d'habitude, la verticale fixe les bornes Y des courbes.
const freeSelect = ref({})
function groupHasAxisBounds(group) {
  return uniqueStreams(group).some((k) => axisRanges.value[k])
}
function resetGroupAxes(group) {
  uniqueStreams(group).forEach(resetAxis)
}
function axisBound(streamKey, side) {
  const v = axisRanges.value[streamKey]?.[side]
  return Number.isFinite(v) ? v : null
}
function setAxisBound(streamKey, side, raw) {
  const n = raw === '' || raw == null ? NaN : Number(raw)
  const cur = { ...(axisRanges.value[streamKey] || {}) }
  if (Number.isFinite(n)) cur[side] = n
  else delete cur[side]
  const next = { ...axisRanges.value }
  if (Object.keys(cur).length) next[streamKey] = cur
  else delete next[streamKey]
  axisRanges.value = next
  try { localStorage.setItem(AXIS_RANGES_KEY, JSON.stringify(next)) } catch { /* best-effort */ }
}
function resetAxis(streamKey) {
  setAxisBound(streamKey, 'min', '')
  setAxisBound(streamKey, 'max', '')
}
function uniqueStreams(group): string[] {
  return [...new Set<string>(group.streams)]
}
// Bandes horizontales en fond de graphique (repère fixe sur l'axe Y), indépendantes
// des deux précédentes.
const showPowerZoneBands = ref(false)
const showHrZoneBands = ref(false)

const availableLayout = computed(() => (props.streams ? chartLayout.value : []))

// Deduplicated list of streams currently shown somewhere.
const visibleStreamsLocal = computed(() => {
  const seen = new Set()
  const result = []
  for (const group of availableLayout.value) {
    for (const s of group.streams) {
      if (!seen.has(s)) { seen.add(s); result.push(s) }
    }
  }
  return result
})
// Push the list up via v-model so MapCard's tooltip can mirror what charts show.
watch(visibleStreamsLocal, (v) => emit('update:visibleStreams', v), { immediate: true, deep: true })

// Flux appartenant à au moins un graphique NON replié. Un graphique replié n'affiche plus
// sa courbe : ses stats n'ont donc plus à figurer dans le bandeau du header. On garde
// `visibleStreamsLocal` intact (il alimente le tooltip de la carte, indépendant du repli).
const visibleUncollapsedStreams = computed(() => {
  const seen = new Set()
  const result = []
  for (const group of availableLayout.value) {
    if (group.collapsed) continue
    for (const s of group.streams) {
      if (!seen.has(s)) { seen.add(s); result.push(s) }
    }
  }
  return result
})

// Flux dont la pastille montre les stats avec ET sans les zéros : pour la puissance
// comme pour la cadence, un 0 est une roue libre ou un arrêt, pas une mesure de l'effort.
const ZERO_SPLIT_STREAMS = new Set(['watts', 'cadence'])

// Lignes du tableau de ces pastilles (clés de chartStats et de range_stats).
const wattsStatRows = [
  { key: 'min', icon: 'fa-arrow-down-short-wide' },
  { key: 'mean', icon: 'fa-equals' },
  { key: 'max', icon: 'fa-arrow-up-wide-short' },
] as const

// Stream chips shown in the sticky header — independent of chartDefs order.
const chipStreams = computed(() => {
  const present = new Set(visibleUncollapsedStreams.value)
  return STREAM_CHIP_ORDER.filter((k) => present.has(k))
})

// Drop streams that aren't present on this activity and append any missing
// ones at the end. Returns nothing — mutates chartLayout in place if changed.
function syncLayoutWithStreams() {
  if (!props.streams) return
  const present = new Set(
    chartDefs
      .filter((d) => streamIsMeaningful(d.key, props.streams[d.key] || props.ignoredStreams?.[d.key], props.activity))
      .map((d) => d.key),
  )
  const cleaned = chartLayout.value
    .map((g) => ({ id: g.id, streams: g.streams.filter((k) => present.has(k)), collapsed: !!g.collapsed }))
    .filter((g) => g.streams.length > 0)
  const referenced = new Set(cleaned.flatMap((g) => g.streams))
  const missing = [...present].filter((k) => !referenced.has(k))
  const final = [...cleaned, ...missing.map((k) => ({ id: k, streams: [k], collapsed: false }))]
  if (JSON.stringify(final) === JSON.stringify(chartLayout.value)) return
  chartLayout.value = final
}

// ─── X-axis unit helpers ─────────────────────────────────────────────────
function timeFactor() { return 60 } // seconds per X-axis unit (always minutes)

// Axe réellement tracé. `props.xAxis` est un souhait (les boutons radio) : sans le flux
// correspondant — une activité sans GPS n'a pas de `distance` — on retombe sur le temps.
// Tout ce qui convertit ou indexe DOIT passer par ici : mélanger les deux (échelle en km,
// index cherchés dans `distance` absent) casse silencieusement la sélection au drag.
const xKey = computed(() => {
  const wanted = props.xAxis
  // Le mode « heure » (horloge murale) n'a pas de flux propre : il réutilise `time`
  // (secondes écoulées) comme domaine numérique de l'axe — seul l'affichage des ticks
  // change. On le rabat donc sur `time` pour toute l'indexation/sélection.
  if (wanted === 'clock') return props.streams?.time?.data?.length > 0 ? 'time' : wanted
  if (props.streams?.[wanted]?.data?.length > 0) return wanted
  return props.streams?.time?.data?.length > 0 ? 'time' : wanted
})

// Base horodatée (ms) du départ, « Z » retiré — même convention que activityTooltip.ts
// et ActivityMapCard.vue : Strava expose start_date_local en heure locale mais suffixé
// d'un « Z » trompeur. Retourne null si l'activité n'a pas de départ horodaté.
function clockBaseMs() {
  const iso = props.activity?.start_date_local
  if (!iso) return null
  const ms = new Date(String(iso).replace(/Z$/, '')).getTime()
  return Number.isNaN(ms) ? null : ms
}

// Mode « heure » effectivement rendu : souhaité, flux `time` présent, et départ horodaté.
const isClock = computed(() =>
  props.xAxis === 'clock'
  && props.streams?.time?.data?.length > 0
  && clockBaseMs() != null,
)

function chartXFromRaw(rawX) {
  if (xKey.value === 'distance') return rawX / 1000
  return rawX / timeFactor()
}

function chartXToRaw(x) {
  if (xKey.value === 'distance') return x * 1000
  return x * timeFactor()
}

function xAxisLabel() {
  if (isClock.value) return t('strava.time_label_clock')
  if (xKey.value === 'distance') return t('strava.distance_km')
  return t('strava.time_label_min')
}

// Formate une base ms (horloge murale) en HH:MM pour les ticks du mode « heure ».
function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

// Binary search the x stream (raw units) for the closest index to `target`.
function xValueToIndex(target) {
  const stream = props.streams?.[xKey.value]?.data
  if (!stream || stream.length === 0) return 0
  let lo = 0
  let hi = stream.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (stream[mid] < target) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(stream[lo - 1] - target) < Math.abs(stream[lo] - target)) return lo - 1
  return lo
}

// ─── Selection range stats (debounced display) ───────────────────────────
const selectionDisplay = ref(null)
let displayDebounceTimer = null
const DISPLAY_DEBOUNCE_MS = 60
watch(() => props.selection, (val) => {
  if (displayDebounceTimer) clearTimeout(displayDebounceTimer)
  displayDebounceTimer = setTimeout(() => {
    displayDebounceTimer = null
    selectionDisplay.value = val ? { ...val } : null
  }, DISPLAY_DEBOUNCE_MS)
}, { immediate: true })

function rangeBounds() {
  const refStream = props.streams?.distance?.data || props.streams?.time?.data || props.streams?.latlng?.data
  if (!refStream || refStream.length === 0) return null
  const maxIdx = refStream.length - 1
  const s = Math.max(0, Math.min(selectionDisplay.value?.startIdx ?? 0, maxIdx))
  const e = Math.max(s, Math.min(selectionDisplay.value?.endIdx ?? maxIdx, maxIdx))
  return { startIdx: s, endIdx: e }
}

function rangeDuration() {
  const b = rangeBounds()
  const time = props.streams?.time?.data
  if (!b || !time || time.length === 0) return null
  const t0 = time[Math.min(b.startIdx, time.length - 1)]
  const t1 = time[Math.min(b.endIdx, time.length - 1)]
  return Math.max(0, t1 - t0)
}

function rangeDistance() {
  const b = rangeBounds()
  const dist = props.streams?.distance?.data
  if (!b || !dist || dist.length === 0) return null
  const d0 = dist[Math.min(b.startIdx, dist.length - 1)]
  const d1 = dist[Math.min(b.endIdx, dist.length - 1)]
  return Math.max(0, d1 - d0)
}

// Une activité sans GPS (squash, tapis, muscu…) peut malgré tout porter un stream
// `altitude` barométrique : il ne mesure alors que la dérive de pression, pas un
// déplacement. D+, D- et VAM en tireraient des valeurs inventées — on les masque.
const hasGps = computed(() => {
  const ll = props.streams?.latlng?.data
  if (Array.isArray(ll) && ll.length > 0) return true
  const dist = props.streams?.distance?.data
  return Array.isArray(dist) && dist.length > 0 && dist[dist.length - 1] > 0
})

const rangeElevation = computed(() => {
  const b = rangeBounds()
  const alt = props.streams?.altitude?.data
  if (!hasGps.value || !b || !alt || alt.length < 2) return null
  const start = Math.max(b.startIdx, 0)
  const end = Math.min(b.endIdx, alt.length - 1)

  // Without a selection (full activity): use the provider's authoritative
  // total_elevation_gain (D+) and derive D- from the invariant D+ - D- = net
  // altitude change (alt_end - alt_start), which holds regardless of the
  // smoothing algorithm used to compute D+.
  if (!selectionDisplay.value && props.activity?.total_elevation_gain != null) {
    const up = props.activity.total_elevation_gain
    const netAlt = alt[end] - alt[start]
    const down = Math.max(0, up - netAlt)
    return { up, down }
  }

  // With a selection: compute both from the smoothed stream slice.
  const { gain: up, loss: down } = computeElevGain(
    alt.slice(start, end + 1),
    elevGainOptions(props.streams as any, start, end + 1),
  )
  return { up, down }
})

// VAM over the selected range — net altitude / duration. Signed.
function rangeVam() {
  const b = rangeBounds()
  const dur = rangeDuration()
  const alt = props.streams?.altitude?.data
  if (!hasGps.value || !b || !dur || dur <= 0 || !Array.isArray(alt) || alt.length < 2) return null
  const a0 = alt[Math.min(b.startIdx, alt.length - 1)]
  const a1 = alt[Math.min(b.endIdx, alt.length - 1)]
  if (typeof a0 !== 'number' || typeof a1 !== 'number') return null
  return ((a1 - a0) / dur) * 3600
}

// Puissance normalisée du segment sélectionné (ou de l'activité entière sans
// sélection). Complète la puissance MOYENNE déjà donnée par le chip watts : sur
// un col ou un intervalle, la NP reflète mieux le coût réel de l'effort.
function rangeNp() {
  const watts = props.streams?.watts?.data
  if (!Array.isArray(watts) || watts.length < 30) return null
  const b = rangeBounds()
  const start = b ? b.startIdx : 0
  const end = b ? b.endIdx : watts.length - 1
  return normalizedPower(watts, start, end)
}

// Efficience du segment sélectionné (ou de l'activité entière) : rendement
// production ÷ FC. Même mesure que la carte « Efficience » des stats, mais suit la
// sélection du graphique. Calculée une fois par changement de sélection (computed).
const rangeEf = computed(() => {
  const b = rangeBounds()
  return efficiencyFactor(props.streams, b ? b.startIdx : 0, b ? b.endIdx : undefined)
})

function rangeGrade() {
  // Net rise / horizontal distance — matches the col markers on the map.
  // The sample-mean of grade_smooth is intentionally NOT used here.
  const b = rangeBounds()
  if (!b) return null
  const alt = props.streams?.altitude?.data
  const dist = props.streams?.distance?.data
  if (!alt || !dist || alt.length === 0 || dist.length === 0) return null
  const d0 = dist[Math.min(b.startIdx, dist.length - 1)]
  const d1 = dist[Math.min(b.endIdx, dist.length - 1)]
  if (d1 - d0 <= 0) return null
  const a0 = alt[Math.min(b.startIdx, alt.length - 1)]
  const a1 = alt[Math.min(b.endIdx, alt.length - 1)]
  return ((a1 - a0) / (d1 - d0)) * 100
}

// Résout la définition de flux pour l'activité courante (ex. vitesse → allure sur une course).
function vdef(key) {
  return defByKey(key, props.activity)
}

// Libellé traduit du flux, avec le nom propre au sport si la def en fournit un (allure).
function streamLabel(key) {
  const d = vdef(key)
  return t('strava.stream.' + (d?.labelKey || key))
}

// Formate une stat selon la définition : « m:ss » pour l'allure, sinon N décimales + unité.
function fmtStat(def, value) {
  if (!def) return '–'
  return def.format ? def.format(value) : fmt(value, def.digits)
}

// skipZeros : pour la puissance et la cadence (ZERO_SPLIT_STREAMS), résume aussi les seuls moments où l'on pédale
// (hors roue libre et arrêts) — montré à côté des stats complètes dans la pastille.
function chartStats(def, skipZeros = false) {
  const data = props.streams?.[def.key]?.data
  if (!data || data.length === 0) return null
  const s = selectionDisplay.value?.startIdx ?? 0
  const e = selectionDisplay.value?.endIdx ?? data.length - 1
  let count = 0
  let sum = 0
  let mn = Infinity
  let mx = -Infinity
  for (let i = s; i <= e && i < data.length; i++) {
    const v = def.transform(data[i])
    if (v == null || Number.isNaN(v)) continue
    if (skipZeros && v <= 0) continue
    count++
    sum += v
    if (v < mn) mn = v
    if (v > mx) mx = v
  }
  if (count === 0) return null
  let mean = sum / count
  // For grade_smooth, the per-sample mean disagrees with the col-marker
  // grade for the same segment — override with the net rise / horizontal.
  if (def.key === 'grade_smooth') {
    const rg = rangeGrade()
    if (rg != null) mean = rg
  }
  // Allure : la moyenne des allures instantanées (1/v) est biaisée vers le haut
  // (Jensen) et n'est pas l'allure vécue. On la recalcule comme l'allure de la
  // vitesse moyenne — soit distance/temps sur un flux échantillonné à pas de temps
  // constant. min/max restent justes (transform monotone : mn = plus rapide).
  if (def.isPace) {
    let sSum = 0
    let sCnt = 0
    for (let i = s; i <= e && i < data.length; i++) {
      const sp = data[i]
      if (typeof sp === 'number' && Number.isFinite(sp) && sp >= 0.5) { sSum += sp; sCnt++ }
    }
    if (sCnt > 0) mean = def.transform(sSum / sCnt)
  }
  return { count, mean, min: mn, max: mx }
}

// Zone d'intensité (FC/puissance) d'une valeur de stat — seulement pour les flux dont on
// connaît le seuil (FTP / LTHR), même repère que la coloration de la courbe par zone.
function statZone(streamKey, value) {
  if (value == null || !Number.isFinite(value)) return null
  if (streamKey === 'watts' && hasPowerZones.value) {
    return zoneKeyForValue(value, zonesData.value?.ftp, POWER_ZONES)
  }
  if (streamKey === 'heartrate' && hasHrZones.value) {
    return zoneKeyForValue(value, zonesData.value?.lthr, HR_ZONES)
  }
  return null
}

function zoneLabel(zone) {
  return t(`performance.zones.label_${zone}`)
}

// ─── Chart.js plugin: drag-to-select + flag handles + selection highlight
const HANDLE_TOL = 8
// Tolérances tactiles (px) : zone d'accroche d'une poignée et seuil sous lequel un
// geste reste un « tap » (mobile, doigts plus gros que le curseur souris).
const TOUCH_HANDLE_TOL_PX = 16
const TOUCH_TAP_TOL_PX = 8

function drawChartFlag(ctx, area, x, kind) {
  const fw = 12
  const fh = 9
  const headTop = Math.max(0, area.top - fh)
  ctx.save()
  ctx.strokeStyle = '#1f2937'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(x, area.top)
  ctx.lineTo(x, area.bottom)
  ctx.stroke()
  if (kind === 'start') {
    ctx.fillStyle = '#22c55e'
    ctx.fillRect(x, headTop, fw, fh)
    ctx.strokeStyle = '#15803d'
    ctx.lineWidth = 1
    ctx.strokeRect(x + 0.5, headTop + 0.5, fw, fh)
  } else {
    const cell = 3
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#ef4444' : '#ffffff'
        ctx.fillRect(x + c * cell, headTop + r * cell, cell, cell)
      }
    }
    ctx.strokeStyle = '#7f1d1d'
    ctx.lineWidth = 1
    ctx.strokeRect(x + 0.5, headTop + 0.5, fw, fh)
  }
  ctx.fillStyle = '#1f2937'
  ctx.beginPath()
  ctx.arc(x, area.top, 2, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

function detectChartHandle(chart, px) {
  const sel = chart.$selectionRange
  if (!sel || sel.start == null || sel.end == null) return null
  const area = chart.chartArea
  const px1 = Math.max(area.left, Math.min(area.right, chart.scales.x.getPixelForValue(sel.start)))
  const px2 = Math.max(area.left, Math.min(area.right, chart.scales.x.getPixelForValue(sel.end)))
  const startVal = sel.start
  const endVal = sel.end
  const dStart = Math.abs(px - px1)
  const dEnd = Math.abs(px - px2)
  if (dStart <= HANDLE_TOL && dStart <= dEnd) return { fixedValue: endVal }
  if (dEnd <= HANDLE_TOL) return { fixedValue: startVal }
  return null
}

// Remplissage sous la courbe teinté par bucket de pente (altitude) ou par zone
// d'intensité (puissance), quand la coloration correspondante est active. On peint,
// segment par segment, un quadrilatère depuis la ligne jusqu'au bas du graphique, avec
// la couleur pré-calculée à la construction du dataset (`$gradeColors`, aligné sur les
// points sous-échantillonnés). Même rendu que le profil d'altitude du créateur
// d'itinéraire (RouteBuilderChart.gradeFillPlugin).
const gradeFillPlugin = {
  id: 'activityGradeFill',
  beforeDatasetsDraw(chart) {
    const { ctx, chartArea } = chart
    chart.data.datasets.forEach((dataset, di) => {
      const colors = dataset.$gradeColors
      if (!colors || colors.length === 0) return
      if (chart.getDatasetMeta(di).hidden) return
      const data = dataset.data
      if (!data || data.length < 2) return
      const xScale = chart.scales.x
      const yScale = chart.scales[dataset.yAxisID] || chart.scales.y
      if (!yScale) return
      const baseY = chartArea.bottom
      ctx.save()
      ctx.beginPath()
      ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
      ctx.clip()
      for (let i = 1; i < data.length; i++) {
        const c = colors[i - 1]
        if (!c) continue
        // Points de coupure des pauses (y null) : pas de quadrilatère à remplir en
        // travers du trou — leurs pixels seraient NaN.
        if (data[i - 1].y == null || data[i].y == null) continue
        const x0 = xScale.getPixelForValue(data[i - 1].x)
        const x1 = xScale.getPixelForValue(data[i].x)
        if (x1 < chartArea.left || x0 > chartArea.right) continue
        const y0 = yScale.getPixelForValue(data[i - 1].y)
        const y1 = yScale.getPixelForValue(data[i].y)
        ctx.fillStyle = c + '66'
        ctx.beginPath()
        ctx.moveTo(x0, baseY)
        ctx.lineTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.lineTo(x1, baseY)
        ctx.closePath()
        ctx.fill()
      }
      ctx.restore()
    })
  },
}

// ─── Pauses ───────────────────────────────────────────────────────────────
// Deux traitements, pour deux notions distinctes (cf. detectPauses / detectRecordingGaps) :
//
//   • Le TROU d'enregistrement casse la courbe. Sans ça Chart.js relie ses deux bords par
//     une droite interpolée, et un arrêt de dix minutes ressemble à un plateau de vraies
//     mesures. La coupure se fait en insérant un point `y: null` (spanGaps est faux par
//     défaut), placé PAR INDEX : à l'arrêt la distance ne bouge pas, donc une dizaine
//     d'échantillons partagent le même x et un repérage par valeur d'axe dérape.
//   • La PAUSE peint la bande hachurée. Elle englobe le trou et déborde sur les
//     échantillons immobiles alentour, qui eux existent — la couper serait creuser un vide
//     là où la donnée est présente. La coupure seule dirait d'ailleurs « données
//     manquantes » là où il faut lire « tu t'es arrêté ici ».
const PAUSE_LABEL_MIN_PX = 46
const PAUSE_HATCH_STEP_PX = 8
// Sur l'axe distance, une pause n'avance par définition d'aucun mètre : sa bande serait
// large de zéro pixel, donc invisible. On lui garantit une largeur minimale — à cette
// taille c'est un repère plutôt qu'une étendue, mais un arrêt de trois minutes mérite mieux
// que rien. Sur l'axe temps les bandes sont bien plus larges : ce plancher n'y joue jamais.
const PAUSE_MIN_BAND_PX = 3

function pauseSpanPixels(chart, span) {
  const xScale = chart.scales.x
  const area = chart.chartArea
  const p0 = xScale.getPixelForValue(span.x0)
  const p1 = xScale.getPixelForValue(span.x1)
  let lo = Math.min(p0, p1)
  let hi = Math.max(p0, p1)
  if (hi - lo < PAUSE_MIN_BAND_PX) {
    const mid = (lo + hi) / 2
    lo = mid - PAUSE_MIN_BAND_PX / 2
    hi = mid + PAUSE_MIN_BAND_PX / 2
  }
  return { lo: Math.max(area.left, lo), hi: Math.min(area.right, hi) }
}

const pauseBandPlugin = {
  id: 'activityPauseBands',
  // Sous les courbes : la bande est un décor de fond, pas un calque par-dessus la donnée.
  beforeDatasetsDraw(chart) {
    const spans = chart.$pauseSpans
    if (!spans || spans.length === 0 || !chart.scales.x) return
    const { ctx, chartArea } = chart
    const h = chartArea.bottom - chartArea.top
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, h)
    ctx.clip()
    for (const span of spans) {
      const { lo, hi } = pauseSpanPixels(chart, span)
      if (hi <= lo) continue
      ctx.fillStyle = 'rgba(108, 117, 125, 0.10)'
      ctx.fillRect(lo, chartArea.top, hi - lo, h)
      // Hachures : distinguent la pause du bandeau bleu uni de la sélection.
      ctx.save()
      ctx.beginPath()
      ctx.rect(lo, chartArea.top, hi - lo, h)
      ctx.clip()
      ctx.strokeStyle = 'rgba(108, 117, 125, 0.22)'
      ctx.lineWidth = 1
      for (let x = lo - h; x < hi; x += PAUSE_HATCH_STEP_PX) {
        ctx.beginPath()
        ctx.moveTo(x, chartArea.bottom)
        ctx.lineTo(x + h, chartArea.top)
        ctx.stroke()
      }
      ctx.restore()
      ctx.strokeStyle = 'rgba(108, 117, 125, 0.55)'
      ctx.lineWidth = 1
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(lo + 0.5, chartArea.top)
      ctx.lineTo(lo + 0.5, chartArea.bottom)
      ctx.moveTo(hi - 0.5, chartArea.top)
      ctx.lineTo(hi - 0.5, chartArea.bottom)
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.restore()
  },
  // Au-dessus des courbes : l'étiquette doit rester lisible quel que soit le tracé.
  afterDatasetsDraw(chart) {
    const spans = chart.$pauseSpans
    if (!spans || spans.length === 0 || !chart.scales.x) return
    const { ctx, chartArea } = chart
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    ctx.font = '600 10px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    for (const span of spans) {
      const { lo, hi } = pauseSpanPixels(chart, span)
      const width = hi - lo
      if (width < PAUSE_LABEL_MIN_PX) continue
      const label = formatDuration(Math.round(span.durationSec))
      const textW = ctx.measureText(label).width
      const barW = 2
      const barH = 8
      const iconW = barW * 2 + 2
      const padX = 5
      const boxW = padX * 2 + iconW + 4 + textW
      const boxH = 15
      if (boxW > width - 4) continue
      const boxX = (lo + hi) / 2 - boxW / 2
      const boxY = chartArea.top + 3
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
      ctx.strokeStyle = 'rgba(108, 117, 125, 0.55)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.roundRect(boxX, boxY, boxW, boxH, 3)
      ctx.fill()
      ctx.stroke()
      // Glyphe « pause » dessiné à la main : les icônes FontAwesome sont une police
      // web, dont le chargement n'est pas garanti au moment où le canvas se peint.
      ctx.fillStyle = '#495057'
      const iconX = boxX + padX
      const iconY = boxY + boxH / 2 - barH / 2
      ctx.fillRect(iconX, iconY, barW, barH)
      ctx.fillRect(iconX + barW + 2, iconY, barW, barH)
      ctx.fillText(label, iconX + iconW + 4, boxY + boxH / 2 + 0.5)
    }
    ctx.restore()
  },
}

// Plages de données écartées par l'utilisateur : bande orangée hachurée sous les courbes
// (les points masqués y sont des trous), distincte des pauses grises. Le trait de la
// courbe disparaît dans la plage, la bande dit pourquoi.
const EXCLUDED_COLOR = '217, 119, 6'
const excludedBandPlugin = {
  id: 'activityExcludedBands',
  beforeDatasetsDraw(chart) {
    const spans = chart.$excludedSpans
    if (!spans || spans.length === 0 || !chart.scales.x) return
    const { ctx, chartArea } = chart
    const h = chartArea.bottom - chartArea.top
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, h)
    ctx.clip()
    for (const span of spans) {
      const { lo, hi } = pauseSpanPixels(chart, span)
      if (hi <= lo) continue
      ctx.fillStyle = `rgba(${EXCLUDED_COLOR}, 0.12)`
      ctx.fillRect(lo, chartArea.top, hi - lo, h)
      ctx.save()
      ctx.beginPath()
      ctx.rect(lo, chartArea.top, hi - lo, h)
      ctx.clip()
      ctx.strokeStyle = `rgba(${EXCLUDED_COLOR}, 0.35)`
      ctx.lineWidth = 1
      for (let x = lo - h; x < hi; x += PAUSE_HATCH_STEP_PX) {
        ctx.beginPath()
        ctx.moveTo(x, chartArea.bottom)
        ctx.lineTo(x + h, chartArea.top)
        ctx.stroke()
      }
      ctx.restore()
      ctx.strokeStyle = `rgba(${EXCLUDED_COLOR}, 0.8)`
      ctx.beginPath()
      ctx.moveTo(lo + 0.5, chartArea.top)
      ctx.lineTo(lo + 0.5, chartArea.bottom)
      ctx.moveTo(hi - 0.5, chartArea.top)
      ctx.lineTo(hi - 0.5, chartArea.bottom)
      ctx.stroke()
    }
    ctx.restore()
  },
  afterDatasetsDraw(chart) {
    const spans = chart.$excludedSpans
    if (!spans || spans.length === 0 || !chart.scales.x) return
    const { ctx, chartArea } = chart
    const label = t('strava.exclusions.band')
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    ctx.font = '600 10px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const textW = ctx.measureText(label).width
    for (const span of spans) {
      const { lo, hi } = pauseSpanPixels(chart, span)
      if (hi - lo < textW + 14) continue
      const boxW = textW + 10
      const boxX = (lo + hi) / 2 - boxW / 2
      const boxY = chartArea.top + 3
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
      ctx.strokeStyle = `rgba(${EXCLUDED_COLOR}, 0.8)`
      ctx.beginPath()
      ctx.roundRect(boxX, boxY, boxW, 15, 3)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = `rgb(${EXCLUDED_COLOR})`
      ctx.fillText(label, (lo + hi) / 2, boxY + 8)
    }
    ctx.restore()
  },
}

// Repères de tours : un trait vertical à chaque coupure enregistrée par l'appareil,
// numéroté en pied de graphique. Purement décoratif — la sélection d'un tour passe
// par la table de l'onglet « Analyse ». Le numéro n'est peint que s'il reste de la
// place depuis le repère précédent, sinon une série de laps courts empile les
// étiquettes en bouillie.
const LAP_LABEL_MIN_GAP_PX = 26

const lapMarkPlugin = {
  id: 'activityLapMarks',
  afterDatasetsDraw(chart) {
    const marks = chart.$lapMarks
    if (!marks || marks.length === 0 || !chart.scales.x) return
    const { ctx, chartArea, scales } = chart
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    ctx.font = '600 9px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    let lastLabelX = -Infinity
    for (const mark of marks) {
      const x = scales.x.getPixelForValue(mark.x)
      if (!Number.isFinite(x) || x < chartArea.left || x > chartArea.right) continue
      ctx.strokeStyle = 'rgba(13, 110, 253, 0.45)'
      ctx.lineWidth = 1
      ctx.setLineDash([4, 3])
      ctx.beginPath()
      ctx.moveTo(x + 0.5, chartArea.top)
      ctx.lineTo(x + 0.5, chartArea.bottom)
      ctx.stroke()
      ctx.setLineDash([])
      if (x - lastLabelX < LAP_LABEL_MIN_GAP_PX) continue
      lastLabelX = x
      const label = String(mark.index)
      const boxW = ctx.measureText(label).width + 8
      const boxH = 13
      const boxY = chartArea.bottom - boxH - 2
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)'
      ctx.strokeStyle = 'rgba(13, 110, 253, 0.45)'
      ctx.beginPath()
      ctx.roundRect(x - boxW / 2, boxY, boxW, boxH, 3)
      ctx.fill()
      ctx.stroke()
      ctx.fillStyle = '#0d6efd'
      ctx.fillText(label, x, boxY + boxH / 2 + 0.5)
    }
    ctx.restore()
  },
}

// Bandes horizontales des zones (pastille « zones horizontales », puissance ou fréquence
// cardiaque), en fond du graphique — un repère fixe sur l'axe Y (les bornes de zone, en
// watts ou bpm), à la différence de la pastille « zones de … » qui teinte la courbe
// elle-même le long du parcours. Lues sur `chart.$zoneBands` (posé au rendu, cf.
// renderCharts) : un tableau, pas un objet unique, pour qu'un graphique combinant
// puissance ET fréquence cardiaque (l'utilisateur peut fusionner deux courbes dans le
// même groupe) affiche les deux jeux de bandes, chacun sur son propre axe Y.
const ZONE_BAND_LABEL_MIN_PX = 14
const zoneBandsPlugin = {
  id: 'activityZoneBands',
  beforeDatasetsDraw(chart) {
    const bandSets = chart.$zoneBands
    if (!bandSets || bandSets.length === 0) return
    const { ctx, chartArea } = chart
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    for (const bands of bandSets) {
      const yScale = chart.scales[bands.yAxisID]
      if (!yScale || !bands.threshold) continue
      for (let i = 0; i < bands.zones.length; i++) {
        const lo = bands.zones[i].lo * bands.threshold
        const hiFrac = bands.zones[i + 1]?.lo
        const hi = hiFrac != null ? hiFrac * bands.threshold : yScale.max
        const yLo = yScale.getPixelForValue(lo)
        const yHi = yScale.getPixelForValue(hi)
        const top = Math.max(chartArea.top, Math.min(yLo, yHi))
        const bottom = Math.min(chartArea.bottom, Math.max(yLo, yHi))
        if (bottom <= top) continue
        ctx.fillStyle = intensityZoneColor(bands.zones[i].key) + '26'
        ctx.fillRect(chartArea.left, top, chartArea.right - chartArea.left, bottom - top)
        if (bottom - top >= ZONE_BAND_LABEL_MIN_PX) {
          ctx.font = '600 9px system-ui, -apple-system, sans-serif'
          ctx.textAlign = 'left'
          ctx.textBaseline = 'middle'
          ctx.fillStyle = intensityZoneColor(bands.zones[i].key)
          ctx.fillText(bands.zones[i].key.toUpperCase(), chartArea.left + 4, (top + bottom) / 2)
        }
      }
    }
    ctx.restore()
  },
}

const dragSelectPlugin = {
  id: 'dragSelect',
  beforeEvent(chart, args) {
    const e = args.event
    const native = e.native
    if (!native) return
    const st = chart.$drag || (chart.$drag = { mode: null, x0: null, x1: null, fixedValue: null })

    const isStart = (native.type === 'mousedown' && native.button === 0) || native.type === 'touchstart'
    const isMove = native.type === 'mousemove' || native.type === 'touchmove'
    const isEnd = native.type === 'mouseup' || native.type === 'mouseout' || native.type === 'touchend' || native.type === 'touchcancel'

    if (isStart) {
      const area = chart.chartArea
      if (e.x < area.left - HANDLE_TOL || e.x > area.right + HANDLE_TOL) return
      if (e.y < area.top || e.y > area.bottom) return
      const handle = detectChartHandle(chart, e.x)
      if (handle) {
        st.mode = 'handle'
        st.fixedValue = handle.fixedValue
        chart.canvas.style.cursor = 'ew-resize'
      } else {
        st.mode = 'select'
        st.x0 = e.x
        st.x1 = e.x
        st.y0 = e.y
        st.y1 = e.y
        chart.canvas.style.cursor = 'crosshair'
      }
      if (native.type === 'touchstart' && native.cancelable) native.preventDefault()
      chart.draw()
    } else if (isMove && st.mode === 'handle') {
      const v = chart.scales.x.getValueForPixel(e.x)
      if (v != null && !Number.isNaN(v)) {
        chart.$onSelect?.(st.fixedValue, v)
      }
      if (native.type === 'touchmove' && native.cancelable) native.preventDefault()
    } else if (isMove && st.mode === 'select') {
      st.x1 = e.x
      st.y1 = e.y
      if (native.type === 'touchmove' && native.cancelable) native.preventDefault()
      chart.draw()
    } else if (isMove && !st.mode) {
      const handle = detectChartHandle(chart, e.x)
      chart.canvas.style.cursor = handle ? 'ew-resize' : 'crosshair'
    } else if (isEnd && st.mode) {
      if (st.mode === 'select') {
        const area = chart.chartArea
        const x0 = Math.max(area.left, Math.min(area.right, st.x0))
        const x1 = Math.max(area.left, Math.min(area.right, st.x1))
        if (Math.abs(x1 - x0) >= 4) {
          const v0 = chart.scales.x.getValueForPixel(x0)
          const v1 = chart.scales.x.getValueForPixel(x1)
          chart.$onSelect?.(v0, v1)
        }
        if (chart.$freeSelect && st.y0 != null && st.y1 != null && Math.abs(st.y1 - st.y0) >= 4) {
          chart.$onYRange?.(st.y0, st.y1)
        }
      }
      st.mode = null
      st.x0 = null
      st.x1 = null
      st.y0 = null
      st.y1 = null
      st.fixedValue = null
      chart.canvas.style.cursor = 'crosshair'
      chart.draw()
    }
  },
  afterDraw(chart) {
    const { ctx, chartArea } = chart
    const st = chart.$drag
    const sel = chart.$selectionRange
    if (sel && sel.start != null && sel.end != null) {
      const px1 = chart.scales.x.getPixelForValue(sel.start)
      const px2 = chart.scales.x.getPixelForValue(sel.end)
      const lo = Math.min(px1, px2)
      const hi = Math.max(px1, px2)
      if (!chart.$noSelection) {
        const clipLo = Math.max(chartArea.left, lo)
        const clipHi = Math.min(chartArea.right, hi)
        if (clipHi > clipLo) {
          ctx.save()
          ctx.fillStyle = 'rgba(13, 110, 253, 0.15)'
          ctx.fillRect(clipLo, chartArea.top, clipHi - clipLo, chartArea.bottom - chartArea.top)
          ctx.restore()
        }
      }
      const drawLo = Math.max(chartArea.left, Math.min(chartArea.right, lo))
      const drawHi = Math.max(chartArea.left, Math.min(chartArea.right, hi))
      drawChartFlag(ctx, chartArea, drawLo, 'start')
      drawChartFlag(ctx, chartArea, drawHi, 'end')
      // Poignées à mi-hauteur, comme sur la comparaison : la borne s'attrape et se tire.
      drawSelectionGrip(ctx, chartArea, drawLo, '#0d6efd', 'rgba(255,255,255,.9)')
      drawSelectionGrip(ctx, chartArea, drawHi, '#0d6efd', 'rgba(255,255,255,.9)')
    }
    if (st && st.mode === 'select' && st.x0 != null && st.x1 != null) {
      ctx.save()
      ctx.fillStyle = 'rgba(13, 110, 253, 0.25)'
      if (chart.$freeSelect && st.y0 != null && st.y1 != null) {
        const yLo = Math.max(chartArea.top, Math.min(chartArea.bottom, Math.min(st.y0, st.y1)))
        const yHi = Math.max(chartArea.top, Math.min(chartArea.bottom, Math.max(st.y0, st.y1)))
        ctx.fillRect(Math.min(st.x0, st.x1), yLo, Math.abs(st.x1 - st.x0), yHi - yLo)
      } else {
        ctx.fillRect(Math.min(st.x0, st.x1), chartArea.top, Math.abs(st.x1 - st.x0), chartArea.bottom - chartArea.top)
      }
      ctx.restore()
    }
  },
}

// ─── Chart instances + rendering ─────────────────────────────────────────
const chartInstances = new Map()
const touchCleanups = new Map() // groupId → () => void : retire les listeners tactiles
// Geste tactile en cours (un seul à la fois). Chaque objet mémorise le chart concerné.
let touchPinch: any = null  // { idA, idB, vA, vB, chart } — pincement + pan (2 doigts)
let touchSelect: any = null // { id, startPx, startY, moved, chart } — sélection (1 doigt)
let touchHandle: any = null // { id, fixedValue, chart } — déplacement d'une borne min/max
let xMinAll = 0
let xMaxAll = 0

async function renderCharts() {
  const groups = availableLayout.value
  if (groups.length === 0) return

  const { Chart, registerables } = await import('chart.js')
  themeChart(Chart)
  Chart.register(...registerables, dragSelectPlugin, gradeFillPlugin, zoneBandsPlugin, pauseBandPlugin, excludedBandPlugin, lapMarkPlugin)

  destroyCharts()

  const xStream = props.streams[xKey.value]?.data || []
  const maxPoints = 600
  const xRaw = xStream
  xMinAll = xRaw.length > 0 ? chartXFromRaw(xRaw[0]) : 0
  xMaxAll = xRaw.length > 0 ? chartXFromRaw(xRaw[xRaw.length - 1]) : 0

  // Pauses et trous sont détectés sur `time`, mais projetés sur l'axe réellement tracé :
  // les flux sont indexés par échantillon, donc `xRaw[idx]` donne la position quel que soit
  // `xKey`. Sur l'axe distance une pause s'écrase sur un seul X (la distance n'avance pas) ;
  // PAUSE_MIN_BAND_PX lui garde alors une largeur minimale à l'écran.
  const gapSegments = detectRecordingGaps(props.streams.time?.data)
    .filter((g) => xRaw[g.startIdx] != null && xRaw[g.endIdx] != null)
  const pauseSpans = detectPauses(props.streams.time?.data, props.streams.moving?.data)
    .filter((p) => xRaw[p.startIdx] != null && xRaw[p.endIdx] != null)
    .map((p) => ({
      x0: chartXFromRaw(xRaw[p.startIdx]),
      x1: chartXFromRaw(xRaw[p.endIdx]),
      durationSec: p.durationSec,
    }))
  // Indice d'échantillon → x du `null` de coupure à insérer juste après lui. Le repérage
  // par index (et non par valeur d'axe) est ce qui garde la coupure collée au trou réel.
  // Coupures de tours, projetées sur l'axe tracé comme les pauses. On marque le
  // *début* de chaque tour sauf le premier (qui est le début de l'activité).
  const lapMarks = (props.laps as { index: number; startIdx: number }[])
    .filter((l, i) => i > 0 && xRaw[l.startIdx] != null)
    .map((l) => ({ index: l.index, x: chartXFromRaw(xRaw[l.startIdx]) }))
  // Plages écartées → bornes sur l'axe tracé, via le stream `time` (les plages sont en
  // secondes, quel que soit l'axe). Premier échantillon ≥ from, dernier ≤ to.
  const timeData = props.streams.time?.data
  const excludedRanges = (props.exclusions?.ranges || []).flatMap((r) => {
    if (!Array.isArray(timeData)) return []
    let i0 = timeData.findIndex((tt) => tt >= r.from)
    let i1 = -1
    for (let i = timeData.length - 1; i >= 0; i--) if (timeData[i] <= r.to) { i1 = i; break }
    if (i0 < 0 || i1 < i0 || xRaw[i0] == null || xRaw[i1] == null) return []
    return [{ x0: chartXFromRaw(xRaw[i0]), x1: chartXFromRaw(xRaw[i1]), channels: r.channels || null }]
  })
  const gapNullAfter = new Map(gapSegments.map((g) => [
    g.startIdx,
    (chartXFromRaw(xRaw[g.startIdx]) + chartXFromRaw(xRaw[g.endIdx])) / 2,
  ]))
  const gapEdges = gapSegments.flatMap((g) => [g.startIdx, g.endIdx])

  groups.forEach((group) => {
    if (group.collapsed) return
    const canvas = document.getElementById(`chart-${group.id}`) as HTMLCanvasElement | null
    if (!canvas) return

    const occurrences = new Map()
    const datasets = group.streams.map((streamKey, idx) => {
      const def = vdef(streamKey)
      if (!def) return null
      const count = (occurrences.get(streamKey) || 0) + 1
      occurrences.set(streamKey, count)
      const totalForKey = group.streams.filter((s) => s === streamKey).length
      const label = totalForKey > 1
        ? `${t('strava.stream.' + (def.labelKey || def.key))} #${count} (${def.unit})`
        : `${t('strava.stream.' + (def.labelKey || def.key))} (${def.unit})`
      const yRaw = props.streams[streamKey]?.data || []
      const len = Math.min(xRaw.length, yRaw.length)

      // Coloration par pente du profil d'altitude, par zone de puissance ou par zone de
      // fréquence cardiaque (« couleur des tracés » / pastilles « zones de … ») — une
      // couleur par échantillon dans les trois cas. Lue par gradeFillPlugin (remplissage)
      // et par `segment.borderColor` (couleur de la ligne), toutes deux indexées sur les
      // points du dataset — d'où un seul jeu de variables (rawColors/gradeColors).
      const gradeAltitude = showGradeColor.value && streamKey === 'altitude'
      const powerZoned = showPowerZoneColor.value && streamKey === 'watts' && hasPowerZones.value
      const hrZoned = showHrZoneColor.value && streamKey === 'heartrate' && hasHrZones.value
      const zoneColored = gradeAltitude || powerZoned || hrZoned
      let rawColors = null
      if (gradeAltitude) {
        const gradeData = props.streams.grade_smooth?.data
        const altData = props.streams.altitude?.data
        const distData = props.streams.distance?.data
        rawColors = new Array(len)
        for (let i = 0; i < len; i++) {
          const g = gradeForIndex(Math.min(i, len - 1), gradeData, altData, distData)
          rawColors[i] = GRADE_BUCKETS[bucketGrade(g)].color
        }
      } else if (powerZoned) {
        const ftp = zonesData.value?.ftp
        rawColors = new Array(len)
        for (let i = 0; i < len; i++) {
          const zone = zoneKeyForValue(yRaw[i], ftp, POWER_ZONES)
          rawColors[i] = zone ? intensityZoneColor(zone) : def.color
        }
      } else if (hrZoned) {
        const lthr = zonesData.value?.lthr
        rawColors = new Array(len)
        for (let i = 0; i < len; i++) {
          const zone = zoneKeyForValue(yRaw[i], lthr, HR_ZONES)
          rawColors[i] = zone ? intensityZoneColor(zone) : def.color
        }
      }

      // Points et couleurs sont construits dans la MÊME passe sur les indices retenus, et
      // reçoivent le `null` de coupure au même rang : c'est ce qui les garde alignés.
      const data = []
      const gradeColors = rawColors ? [] : null
      for (const i of downsampleIndices(len, maxPoints, gapEdges)) {
        data.push({ x: chartXFromRaw(xRaw[i]), y: def.transform(yRaw[i]) })
        gradeColors?.push(rawColors[i])
        const nullX = gapNullAfter.get(i)
        if (nullX !== undefined) {
          data.push({ x: nullX, y: null })
          gradeColors?.push(null)
        }
      }

      return {
        label,
        data,
        borderColor: def.color,
        backgroundColor: def.color + '33',
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.2,
        // En mode pente/zone, le remplissage vient de gradeFillPlugin — on coupe le fill uni.
        fill: !zoneColored,
        ...(zoneColored
          ? { segment: { borderColor: (ctx) => gradeColors[ctx.p0DataIndex] || def.color } }
          : {}),
        yAxisID: `y-${idx}`,
        $streamKey: streamKey,
        $gradeColors: gradeColors,
      }
    }).filter(Boolean)

    // Données ignorées en fantôme : même couleur et même axe que le capteur, mais pâles,
    // en pointillés et sans remplissage — on voit ce qui a été écarté sans qu'il compte.
    // Un dataset par capteur concerné ; aucun n'existe sans exclusion.
    group.streams.forEach((streamKey, idx) => {
      const def = vdef(streamKey)
      const ghostRaw = props.ignoredStreams?.[streamKey]?.data
      if (!def || !Array.isArray(ghostRaw)) return
      const len = Math.min(xRaw.length, ghostRaw.length)
      const data = []
      let inRun = false
      // Les nil hors plage deviennent des coupures : sans elles la ligne relierait deux plages.
      for (const i of downsampleIndices(len, maxPoints, gapEdges)) {
        const v = ghostRaw[i]
        if (v == null) {
          if (inRun) data.push({ x: chartXFromRaw(xRaw[i]), y: null })
          inRun = false
          continue
        }
        data.push({ x: chartXFromRaw(xRaw[i]), y: def.transform(v) })
        inRun = true
      }
      datasets.push({
        label: `${t('strava.stream.' + (def.labelKey || def.key))} (${t('strava.exclusions.band')})`,
        data,
        borderColor: def.color + '80',
        backgroundColor: 'transparent',
        borderWidth: 1.5,
        borderDash: [4, 3],
        pointRadius: 0,
        tension: 0.2,
        fill: false,
        spanGaps: false,
        yAxisID: `y-${idx}`,
        $streamKey: streamKey,
        $ghost: true,
      } as any)
    })

    const yScales = {}
    group.streams.forEach((streamKey, idx) => {
      const def = vdef(streamKey)
      if (!def) return
      // Bornes fixées sur l'étendue complète du flux (hors zoom/pan sur x), sinon Chart.js
      // recalcule le min/max de l'axe y à partir des seuls points visibles dans la fenêtre
      // x à chaque update (DatasetController.getMinMax filtre sur les bornes de l'autre
      // axe) — l'axe y "sautait" à chaque pincement à 2 doigts sur mobile. `grace` restitue
      // le petit espace au-dessus/en dessous que Chart.js ajoute normalement tout seul.
      let yMin = Infinity, yMax = -Infinity
      // Données retenues + fantômes : l'axe doit contenir ce qu'on dessine.
      for (const yRaw of [props.streams[streamKey]?.data, props.ignoredStreams?.[streamKey]?.data]) {
        if (!yRaw) continue
        for (let i = 0; i < yRaw.length; i++) {
          const v = def.transform(yRaw[i])
          if (v == null || Number.isNaN(v)) continue
          if (v < yMin) yMin = v
          if (v > yMax) yMax = v
        }
      }
      const hasRange = Number.isFinite(yMin) && Number.isFinite(yMax)
      yScales[`y-${idx}`] = {
        type: 'linear',
        position: idx % 2 === 0 ? 'left' : 'right',
        // Titre d'axe retiré pour gagner de la place — l'unité est rappelée dans la
        // légende du panneau. Les graduations restent colorées pour repérer l'axe.
        title: { display: false },
        ...(hasRange ? { min: yMin, max: yMax, grace: '5%' } : {}),
        // Bornes manuelles : prioritaires sur l'auto (Chart.js ignore alors `grace`).
        ...(axisBound(streamKey, 'min') != null ? { min: axisBound(streamKey, 'min') } : {}),
        ...(axisBound(streamKey, 'max') != null ? { max: axisBound(streamKey, 'max') } : {}),
        ticks: {
          maxTicksLimit: 6,
          color: def.color,
          // L'allure est un temps décimal (min) : on affiche les graduations en « m:ss ».
          ...(def.format ? { callback: (v) => def.format(v) } : {}),
        },
        grid: { drawOnChartArea: idx === 0 },
      }
    })

    const chart = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        parsing: false,
        interaction: { intersect: false, mode: 'index', axis: 'x' },
        // Tactile géré par nos propres listeners (attachTouchInteraction) : on ne
        // laisse à Chart.js que la souris pour éviter un double traitement des gestes.
        events: ['mousedown', 'mousemove', 'mouseup', 'mouseout', 'click'],
        plugins: {
          legend: { display: false },
          tooltip: {
            enabled: false,
            mode: 'index',
            intersect: false,
            external: externalTooltipHandler,
          },
        },
        scales: {
          x: {
            type: 'linear',
            // Titre d'axe retiré (rappelé dans la légende du panneau, cf. axis-x-hint).
            title: { display: false },
            ticks: isClock.value
              ? {
                  stepSize: 10,
                  maxTicksLimit: 30,
                  callback: ((base, tf) => (val: number) => formatClock(base + val * tf * 1000))(clockBaseMs() ?? 0, timeFactor()),
                }
              : xKey.value === 'time'
                ? {
                    stepSize: 10,
                    maxTicksLimit: 30,
                    callback: ((tf) => (val: number) => formatHMS(val * tf))(timeFactor()),
                  }
                : { maxTicksLimit: 8 },
            // Épingle l'axe sur l'étendue exacte des données (hors zoom) pour que la
            // courbe touche les deux bords. Sans min/max, Chart.js arrondit au tick
            // supérieur et laisse un vide à droite (la courbe n'atteint pas 100 %).
            min: props.zoomRange?.xMin ?? xMinAll,
            max: props.zoomRange?.xMax ?? xMaxAll,
          },
          ...yScales,
        },
      },
    })

    ;(chart as any).$pauseSpans = pauseSpans
    ;(chart as any).$lapMarks = lapMarks
    // Une plage limitée à certains capteurs ne se peint que sur les graphiques qui en tracent un.
    ;(chart as any).$excludedSpans = excludedRanges.filter(
      (r) => !r.channels || r.channels.some((c) => group.streams.includes(c)),
    )

    const zoneBands = []
    const wattsIdx = group.streams.indexOf('watts')
    if (showPowerZoneBands.value && wattsIdx !== -1 && hasPowerZones.value) {
      zoneBands.push({ yAxisID: `y-${wattsIdx}`, threshold: zonesData.value?.ftp, zones: POWER_ZONES })
    }
    const hrIdx = group.streams.indexOf('heartrate')
    if (showHrZoneBands.value && hrIdx !== -1 && hasHrZones.value) {
      zoneBands.push({ yAxisID: `y-${hrIdx}`, threshold: zonesData.value?.lthr, zones: HR_ZONES })
    }
    ;(chart as any).$zoneBands = zoneBands

    ;(chart as any).$freeSelect = !!freeSelect.value[group.id]
    // Rectangle libre : ses bornes verticales (px) deviennent le min/max de l'axe de
    // chaque courbe du graphique (chacune a sa propre échelle).
    ;(chart as any).$onYRange = (yA: number, yB: number) => {
      const area = chart.chartArea
      const top = Math.max(area.top, Math.min(yA, yB))
      const bottom = Math.min(area.bottom, Math.max(yA, yB))
      const next = { ...axisRanges.value }
      const seen = new Set<string>()
      group.streams.forEach((streamKey, idx) => {
        if (seen.has(streamKey)) return
        seen.add(streamKey)
        const scale = chart.scales[`y-${idx}`]
        if (!scale) return
        const hi = scale.getValueForPixel(top)
        const lo = scale.getValueForPixel(bottom)
        if (!Number.isFinite(hi) || !Number.isFinite(lo) || hi <= lo) return
        next[streamKey] = { min: Number(lo.toPrecision(4)), max: Number(hi.toPrecision(4)) }
      })
      axisRanges.value = next
      try { localStorage.setItem(AXIS_RANGES_KEY, JSON.stringify(next)) } catch { /* best-effort */ }
    }

    ;(chart as any).$onSelect = (v0: number, v1: number) => {
      const r0 = chartXToRaw(Math.min(v0, v1))
      const r1 = chartXToRaw(Math.max(v0, v1))
      const sIdx = xValueToIndex(r0)
      const eIdx = xValueToIndex(r1)
      const xs = props.streams?.[xKey.value]?.data
      const maxIdx = (xs?.length || 1) - 1
      if (sIdx <= 0 && eIdx >= maxIdx) emit('clear-selection')
      else emit('select-segment', sIdx, eIdx)
    }

    touchCleanups.set(group.id, attachTouchInteraction(canvas, chart))

    chartInstances.set(group.id, chart)
  })

  applySelectionToCharts()
}

function applySelectionToCharts() {
  const xs = props.streams?.[xKey.value]?.data
  if (!xs || xs.length === 0) return
  const fullStart = chartXFromRaw(xs[0])
  const fullEnd = chartXFromRaw(xs[xs.length - 1])
  chartInstances.forEach((chart) => {
    if (!props.selection) {
      chart.$selectionRange = { start: fullStart, end: fullEnd }
      chart.$noSelection = true
    } else {
      const x0 = chartXFromRaw(xs[props.selection.startIdx])
      const x1 = chartXFromRaw(xs[props.selection.endIdx])
      chart.$selectionRange = { start: x0, end: x1 }
      chart.$noSelection = false
    }
    chart.draw()
  })
}

function destroyCharts() {
  touchCleanups.forEach((detach) => detach())
  touchCleanups.clear()
  touchPinch = touchSelect = touchHandle = null
  // Remove any external tooltip DOM nodes before destroying their charts.
  chartInstances.forEach((c) => {
    c.canvas.parentNode?.querySelector('.chart-tooltip')?.remove()
  })
  chartInstances.forEach((c) => c.destroy())
  chartInstances.clear()
  hiddenDatasets.value = new Map()
}

function externalTooltipHandler(context) {
  const { chart, tooltip } = context
  const canvasId = chart.canvas.id || ''
  const groupId = canvasId.startsWith('chart-') ? canvasId.slice(6) : null
  if (!groupId) return
  const slot = document.querySelector(`.chart-tooltip-slot[data-group-id="${CSS.escape(groupId)}"]`)
  if (!slot) return
  let el = slot.querySelector('.chart-tooltip')
  if (!el) {
    el = document.createElement('div')
    el.className = 'chart-tooltip chart-tooltip-inline'
    slot.appendChild(el)
  }
  if (tooltip.opacity === 0 || chart.$drag?.mode) {
    el.classList.add('chart-tooltip-hidden')
    return
  }
  const xv = tooltip.dataPoints?.[0]?.parsed?.x
  if (xv == null || Number.isNaN(xv)) {
    el.classList.add('chart-tooltip-hidden')
    return
  }
  const idx = xValueToIndex(chartXToRaw(xv))
  const hoveredGroup = chartLayout.value.find((g) => g.id === groupId)
  const priority = hoveredGroup?.streams || []
  el.innerHTML = buildTooltipHtml({
    streams: props.streams,
    activity: props.activity,
    xAxis: props.xAxis,
    idx,
    visibleStreams: visibleStreamsLocal.value,
    priorityStreams: priority,
  })
  el.classList.remove('chart-tooltip-hidden')
  const area = chart.chartArea
  const cursorX = tooltip.caretX
  if (area && cursorX != null) {
    const mid = (area.left + area.right) / 2
    slot.classList.toggle('chart-tooltip-slot-left', cursorX > mid)
  }
}

function isDatasetHidden(groupId, idx) {
  return hiddenDatasets.value.get(groupId)?.has(idx) || false
}

function toggleDataset(groupId, idx) {
  const chart = chartInstances.get(groupId)
  if (!chart) return
  const prev = hiddenDatasets.value.get(groupId) || new Set()
  const next = new Set(prev)
  if (next.has(idx)) { next.delete(idx); chart.show(idx) }
  else { next.add(idx); chart.hide(idx) }
  const newMap = new Map(hiddenDatasets.value)
  newMap.set(groupId, next)
  hiddenDatasets.value = newMap
}

// ─── Layout mutations (merge / copy / split / collapse / move / reset) ───
function mergeGroups(sourceId, targetId) {
  if (sourceId === targetId) return
  const source = chartLayout.value.find((g) => g.id === sourceId)
  const target = chartLayout.value.find((g) => g.id === targetId)
  if (!source || !target) return
  const merged = {
    id: target.id,
    streams: [...target.streams, ...source.streams.filter((s) => !target.streams.includes(s))],
    collapsed: !!target.collapsed,
  }
  chartLayout.value = chartLayout.value
    .filter((g) => g.id !== sourceId)
    .map((g) => (g.id === targetId ? merged : g))
  layoutDirty.value = true
}

// Copy: append source's streams to target without removing source — lets the
// user overlay the same curve multiple times in a single group.
function copyToGroup(sourceId, targetId) {
  if (sourceId === targetId) return
  const source = chartLayout.value.find((g) => g.id === sourceId)
  const target = chartLayout.value.find((g) => g.id === targetId)
  if (!source || !target) return
  const updated = {
    id: target.id,
    streams: [...target.streams, ...source.streams],
    collapsed: !!target.collapsed,
  }
  chartLayout.value = chartLayout.value.map((g) => (g.id === targetId ? updated : g))
  layoutDirty.value = true
}

function toggleCollapsed(group) {
  const next = chartLayout.value.map((g) =>
    g.id === group.id ? { ...g, collapsed: !g.collapsed } : g,
  )
  chartLayout.value = next
  layoutDirty.value = true
}

function splitGroup(group) {
  if (!group || group.streams.length <= 1) return
  const idx = chartLayout.value.findIndex((g) => g.id === group.id)
  if (idx < 0) return
  const otherGroups = chartLayout.value.filter((g) => g.id !== group.id)
  const used = new Set(otherGroups.map((g) => g.id))
  const replacements = []
  for (const s of group.streams) {
    if (otherGroups.some((g) => g.streams.length === 1 && g.streams[0] === s)) continue
    if (replacements.some((r) => r.streams[0] === s)) continue
    let candidate = s
    let suffix = 1
    while (used.has(candidate)) {
      suffix++
      candidate = `${s}-${suffix}`
    }
    used.add(candidate)
    replacements.push({ id: candidate, streams: [s], collapsed: false })
  }
  const newLayout = [...chartLayout.value]
  newLayout.splice(idx, 1, ...replacements)
  chartLayout.value = newLayout
  layoutDirty.value = true
}

function moveGroupToIndex(groupId, targetIndex) {
  const idx = chartLayout.value.findIndex((g) => g.id === groupId)
  if (idx < 0) return
  const arr = [...chartLayout.value]
  const [moved] = arr.splice(idx, 1)
  const clamped = Math.max(0, Math.min(targetIndex > idx ? targetIndex - 1 : targetIndex, arr.length))
  arr.splice(clamped, 0, moved)
  if (arr.every((g, i) => g.id === chartLayout.value[i]?.id)) return
  chartLayout.value = arr
  layoutDirty.value = true
}

function resetLayout() {
  chartLayout.value = defaultLayout()
  selectedLayoutId.value = null
  layoutDirty.value = true
  syncLayoutWithStreams()
  setLastUsed(null)
}

// ─── Preset (server-persisted layout) management ─────────────────────────
async function fetchSavedLayouts() {
  try {
    const res = await fetch('/preferences/chart_layouts', {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) return
    const payload = await res.json()
    if (Array.isArray(payload.chart_layouts)) savedLayouts.value = payload.chart_layouts
    lastUsedId.value = payload.last_used_id ?? null
  } catch { /* ignore */ }
}

// Apply a preset locally without persisting it as the new "last used" — used
// on mount when we restore the previously selected preset from the server.
function applyPresetById(id) {
  if (id == null) return false
  const preset = savedLayouts.value.find((p) => p.id === id)
  if (!preset) return false
  selectedLayoutId.value = id
  chartLayout.value = (preset.layout || []).map((g) => ({
    id: String(g.id),
    streams: Array.isArray(g.streams) ? g.streams.map(String) : [],
    collapsed: !!g.collapsed,
  }))
  layoutDirty.value = false
  return true
}

function loadPreset(rawId) {
  const id = typeof rawId === 'number' ? rawId : parseInt(rawId, 10)
  if (Number.isNaN(id)) {
    selectedLayoutId.value = null
    setLastUsed(null)
    return
  }
  if (!applyPresetById(id)) return
  syncLayoutWithStreams()
  setLastUsed(id)
}

async function setLastUsed(id) {
  if (props.publicView) return
  try {
    await fetch('/preferences/chart_layouts/last_used', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken(),
      },
      credentials: 'same-origin',
      body: JSON.stringify({ id: id == null ? null : id }),
    })
    lastUsedId.value = id
  } catch { /* fire-and-forget */ }
}

async function savePresetAs() {
  const current = selectedLayoutId.value
    ? savedLayouts.value.find((p) => p.id === selectedLayoutId.value)
    : null
  const proposed = current?.name || ''
  const name = window.prompt(t('strava.layout.save_as_prompt'), proposed)
  if (name == null) return
  const trimmed = name.trim()
  if (!trimmed) return
  layoutSaving.value = true
  try {
    const res = await fetch('/preferences/chart_layouts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken(),
      },
      credentials: 'same-origin',
      body: JSON.stringify({ name: trimmed, layout: chartLayout.value }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    const saved = payload.chart_layout
    if (saved) {
      const existing = savedLayouts.value.findIndex((p) => p.id === saved.id)
      if (existing >= 0) savedLayouts.value.splice(existing, 1, saved)
      else savedLayouts.value.push(saved)
      savedLayouts.value = [...savedLayouts.value].sort((a, b) => a.name.localeCompare(b.name))
      selectedLayoutId.value = saved.id
      layoutDirty.value = false
      setLastUsed(saved.id)
    }
  } catch {
    // best-effort UI feedback would go here; for now we just stop the spinner
  } finally {
    layoutSaving.value = false
  }
}

async function deletePreset() {
  const id = selectedLayoutId.value
  if (!id) return
  const preset = savedLayouts.value.find((p) => p.id === id)
  if (!preset) return
  const confirmed = window.confirm(`${t('strava.layout.delete_confirm')} « ${preset.name} » ?`)
  if (!confirmed) return
  try {
    const res = await fetch(`/preferences/chart_layouts/${id}`, {
      method: 'DELETE',
      headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
    })
    if (!res.ok && res.status !== 204) throw new Error(`HTTP ${res.status}`)
    savedLayouts.value = savedLayouts.value.filter((p) => p.id !== id)
    resetLayout()
  } catch { /* ignore */ }
}

function onPresetChange(ev) {
  const v = ev.target.value
  if (v === '') resetLayout()
  else loadPreset(v)
}

// ─── Drag-reorder via pointer events ─────────────────────────────────────
// Pointer-events instead of HTML5 drag — gives full control and avoids
// browser quirks around draggable attributes + document-level listeners.
const DRAG_THRESHOLD_PX = 6
let pdStartX = 0
let pdStartY = 0
let pdInitialized = false
let pdMoveListener = null
let pdUpListener = null

// Auto-défilement en bord d'écran pendant un drag-reorder : la capture du pointeur
// (+ touch-action: none sur la poignée) désactive le scroll natif, donc on le pilote
// nous-mêmes quand le doigt approche du haut/bas du viewport, pour pouvoir déposer un
// graphique hors de la zone visible.
const EDGE_SCROLL_ZONE_PX = 90
const EDGE_SCROLL_MAX_SPEED = 20
let autoScrollVel = 0
let autoScrollRaf = 0
let lastPointerX = 0
let lastPointerY = 0

function updateAutoScroll(clientY) {
  const h = window.innerHeight
  if (clientY < EDGE_SCROLL_ZONE_PX) {
    autoScrollVel = -EDGE_SCROLL_MAX_SPEED * (1 - clientY / EDGE_SCROLL_ZONE_PX)
  } else if (clientY > h - EDGE_SCROLL_ZONE_PX) {
    autoScrollVel = EDGE_SCROLL_MAX_SPEED * (1 - (h - clientY) / EDGE_SCROLL_ZONE_PX)
  } else {
    autoScrollVel = 0
  }
  if (autoScrollVel !== 0 && !autoScrollRaf) autoScrollRaf = requestAnimationFrame(autoScrollStep)
}

function autoScrollStep() {
  autoScrollRaf = 0
  if (!pdInitialized || autoScrollVel === 0) return
  window.scrollBy(0, autoScrollVel)
  // La page a bougé sous le doigt : on refait le hit-test à la dernière position connue.
  pointerHitTest(lastPointerX, lastPointerY)
  autoScrollRaf = requestAnimationFrame(autoScrollStep)
}

function stopAutoScroll() {
  autoScrollVel = 0
  if (autoScrollRaf) { cancelAnimationFrame(autoScrollRaf); autoScrollRaf = 0 }
}

function onChartPointerDown(group, e) {
  // Pointer Events : couvre souris ET tactile (le drag-reorder marche donc sur mobile).
  if (e.button !== undefined && e.button > 0) return
  if (e.target.closest && e.target.closest('button')) return
  // Au doigt, on passe par la sélection puis la pose (cf. « Sélectionner puis poser »)
  // plutôt que par le glisser : l'en-tête laisse alors défiler la page.
  if (e.pointerType === 'touch' && touchPicking.value) return
  pdStartX = e.clientX
  pdStartY = e.clientY
  pdInitialized = false
  dragSourceId.value = group.id
  // Capture le pointeur sur le header : au doigt, les pointermove/up continuent d'arriver
  // ici même si le doigt survole d'autres éléments, et la page ne défile pas pendant le drag.
  if (e.pointerId != null) (e.currentTarget as HTMLElement)?.setPointerCapture?.(e.pointerId)
  pdMoveListener = (ev) => onPointerMove(ev)
  pdUpListener = () => onPointerUp()
  window.addEventListener('pointermove', pdMoveListener)
  window.addEventListener('pointerup', pdUpListener)
  window.addEventListener('pointercancel', pdUpListener)
}

function onPointerMove(e) {
  if (!pdInitialized) {
    const dx = e.clientX - pdStartX
    const dy = e.clientY - pdStartY
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return
    pdInitialized = true
  }
  lastPointerX = e.clientX
  lastPointerY = e.clientY
  pointerHitTest(e.clientX, e.clientY)
  updateAutoScroll(e.clientY)
  document.body.style.cursor = dragOverGroupId.value
    ? (isCopyMode.value ? 'copy' : 'alias')
    : 'grabbing'
}

function pointerHitTest(clientX, clientY) {
  const elem = document.elementFromPoint(clientX, clientY)
  if (!elem) {
    dragOverGroupId.value = null
    dragOverSlotIndex.value = null
    isCopyMode.value = false
    return
  }
  let node = elem
  while (node && node !== document.body) {
    if (node.classList?.contains('chart-drop-slot')) {
      const idx = parseInt((node as HTMLElement).dataset?.slotIdx ?? '', 10)
      if (!Number.isNaN(idx)) {
        dragOverSlotIndex.value = idx
        dragOverGroupId.value = null
        isCopyMode.value = false
      }
      return
    }
    if (node.classList?.contains('chart-group')) {
      const id = (node as HTMLElement).dataset?.groupId
      if (id && id !== dragSourceId.value) {
        const rect = node.getBoundingClientRect()
        const midX = rect.left + rect.width / 2
        isCopyMode.value = clientX > midX
        dragOverGroupId.value = id
        dragOverSlotIndex.value = null
      } else {
        dragOverGroupId.value = null
        dragOverSlotIndex.value = null
        isCopyMode.value = false
      }
      return
    }
    node = node.parentElement
  }
  dragOverGroupId.value = null
  dragOverSlotIndex.value = null
  isCopyMode.value = false
}

function onPointerUp() {
  if (pdMoveListener) {
    window.removeEventListener('pointermove', pdMoveListener)
    pdMoveListener = null
  }
  if (pdUpListener) {
    window.removeEventListener('pointerup', pdUpListener)
    window.removeEventListener('pointercancel', pdUpListener)
    pdUpListener = null
  }
  stopAutoScroll()
  document.body.style.cursor = ''

  if (pdInitialized && dragSourceId.value) {
    if (dragOverGroupId.value && dragOverGroupId.value !== dragSourceId.value) {
      if (isCopyMode.value) copyToGroup(dragSourceId.value, dragOverGroupId.value)
      else mergeGroups(dragSourceId.value, dragOverGroupId.value)
    } else if (dragOverSlotIndex.value != null) {
      moveGroupToIndex(dragSourceId.value, dragOverSlotIndex.value)
    }
  }

  dragSourceId.value = null
  dragOverGroupId.value = null
  dragOverSlotIndex.value = null
  isCopyMode.value = false
  pdInitialized = false
}

// ─── Sélectionner puis poser (écrans tactiles) ───────────────────────────
// Le glisser au doigt est pénible sur téléphone : il faut tenir le graphique tout en
// faisant défiler la page vers une cible souvent hors écran, et la moitié gauche/droite
// (fusionner/copier) se vise mal. Sur un appareil tactile, un bouton de l'en-tête
// sélectionne le graphique ; chaque destination devient alors un bouton à toucher —
// « Déplacer ici » entre deux graphiques, « Fusionner » / « Copier » sur les autres.
// La souris garde le glisser, y compris sur un portable à écran tactile.
const coarsePointerQuery = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(any-pointer: coarse)')
  : null
const touchPicking = ref(!!coarsePointerQuery?.matches)
const pickedId = ref(null)

function onCoarsePointerChange(e) {
  touchPicking.value = e.matches
  if (!e.matches) pickedId.value = null
}
coarsePointerQuery?.addEventListener?.('change', onCoarsePointerChange)
onBeforeUnmount(() => coarsePointerQuery?.removeEventListener?.('change', onCoarsePointerChange))

const pickedIndex = computed(() => availableLayout.value.findIndex((g) => g.id === pickedId.value))
const pickedGroup = computed(() => availableLayout.value[pickedIndex.value] || null)

// Le graphique sélectionné peut disparaître sous nos pieds (préférence chargée,
// disposition réinitialisée) : on sort alors du mode.
watch(availableLayout, (layout) => {
  if (pickedId.value && !layout.some((g) => g.id === pickedId.value)) pickedId.value = null
})

function groupLabel(group) {
  return group.streams.map((s) => streamLabel(s)).join(' + ')
}

function togglePick(group) {
  pickedId.value = pickedId.value === group.id ? null : group.id
}

// Les deux emplacements qui encadrent le graphique sélectionné le laisseraient où il est.
function isUsefulSlot(slotIdx) {
  const p = pickedIndex.value
  return p >= 0 && slotIdx !== p && slotIdx !== p + 1
}

function pickMoveTo(slotIdx) {
  const source = pickedId.value
  pickedId.value = null
  if (source) moveGroupToIndex(source, slotIdx)
}

function pickDropOn(targetId, copy) {
  const source = pickedId.value
  pickedId.value = null
  if (!source) return
  if (copy) copyToGroup(source, targetId)
  else mergeGroups(source, targetId)
}

// ─── Zoom (drag-selection on a chart) ────────────────────────────
function setZoom(min, max) {
  const natural = xMaxAll - xMinAll
  if (natural <= 0) return
  const minSpan = natural * 0.005
  let lo = Math.max(min, xMinAll)
  let hi = Math.min(max, xMaxAll)
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2
    lo = Math.max(xMinAll, mid - minSpan / 2)
    hi = Math.min(xMaxAll, mid + minSpan / 2)
  }
  if (lo <= xMinAll && hi >= xMaxAll) emit('update:zoomRange', null)
  else emit('update:zoomRange', { xMin: lo, xMax: hi })
}

function resetZoom() { emit('update:zoomRange', null) }

// ─── Curseur de déplacement (pan) sous le graphique quand zoomé ───────────
// Contrairement à setZoom (qui peut réduire la fenêtre en butant sur un bord — pensé
// pour le pincement/redimensionnement), ici la largeur de la fenêtre ne doit jamais
// changer : on ne fait que la faire glisser, butée contre les bords si besoin.
function panZoomTo(newMin: number) {
  if (!props.zoomRange) return
  const span = props.zoomRange.xMax - props.zoomRange.xMin
  const lo = Math.min(Math.max(newMin, xMinAll), xMaxAll - span)
  emit('update:zoomRange', { xMin: lo, xMax: lo + span })
}

const zoomThumbStyle = computed(() => {
  if (!props.zoomRange) return {}
  const total = xMaxAll - xMinAll
  if (total <= 0) return {}
  const left = ((props.zoomRange.xMin - xMinAll) / total) * 100
  const width = Math.max(6, ((props.zoomRange.xMax - props.zoomRange.xMin) / total) * 100)
  return { left: `${Math.min(left, 100 - width)}%`, width: `${width}%` }
})

let panDrag: { startClientX: number, startMin: number, span: number } | null = null

function panSliderPointerDown(ev: PointerEvent) {
  if (!props.zoomRange) return
  const track = ev.currentTarget as HTMLElement
  const total = xMaxAll - xMinAll
  const span = props.zoomRange.xMax - props.zoomRange.xMin
  if (total <= 0 || span <= 0) return
  track.setPointerCapture(ev.pointerId)
  const rect = track.getBoundingClientRect()
  const thumb = track.querySelector('.zoom-pan-thumb') as HTMLElement | null
  const thumbRect = thumb?.getBoundingClientRect()
  const withinThumb = thumbRect && ev.clientX >= thumbRect.left && ev.clientX <= thumbRect.right
  if (!withinThumb) {
    // Tap ailleurs sur la piste : centre directement la fenêtre sur le point touché.
    const frac = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width))
    panZoomTo(xMinAll + frac * total - span / 2)
  }
  panDrag = { startClientX: ev.clientX, startMin: props.zoomRange.xMin, span }
}

function panSliderPointerMove(ev: PointerEvent) {
  if (!panDrag) return
  const track = ev.currentTarget as HTMLElement
  const total = xMaxAll - xMinAll
  if (total <= 0) return
  const rect = track.getBoundingClientRect()
  const deltaValue = ((ev.clientX - panDrag.startClientX) / rect.width) * total
  panZoomTo(panDrag.startMin + deltaValue)
}

function panSliderPointerUp(ev: PointerEvent) {
  panDrag = null
  const track = ev.currentTarget as HTMLElement
  if (track.hasPointerCapture?.(ev.pointerId)) track.releasePointerCapture(ev.pointerId)
}

function zoomToSelection() {
  if (!props.selection) return
  const xs = props.streams?.[xKey.value]?.data
  if (!xs || xs.length === 0) return
  const a = xs[props.selection.startIdx]
  const b = xs[props.selection.endIdx]
  if (a == null || b == null) return
  const x0 = chartXFromRaw(a)
  const x1 = chartXFromRaw(b)
  if (Number.isNaN(x0) || Number.isNaN(x1) || x0 === x1) return
  setZoom(Math.min(x0, x1), Math.max(x0, x1))
}

function applyZoomToCharts() {
  chartInstances.forEach((chart) => {
    chart.options.scales.x.min = props.zoomRange?.xMin
    chart.options.scales.x.max = props.zoomRange?.xMax
    chart.update('none')
  })
}

// ─── Touch interactions (mobile) ──────────────────────────────────────────
// 1 doigt : glisser horizontalement = sélectionner une plage ; saisir un drapeau de
//   bord = déplacer la limite min/max (les drapeaux affichés aux bords sont les bornes).
//   Un glissement majoritairement vertical rend la main au scroll de la page.
// 2 doigts : pincer pour zoomer + déplacer la fenêtre (pan) quand on est zoomé.
function findTouchById(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
  return null
}
function touchPxIn(canvas: HTMLCanvasElement, clientX: number): number {
  return clientX - canvas.getBoundingClientRect().left
}
function touchFractionIn(chart: any, canvas: HTMLCanvasElement, clientX: number): number {
  const area = chart.chartArea
  return (touchPxIn(canvas, clientX) - area.left) / (area.right - area.left)
}
// Valeur d'axe (chart-x) → index d'échantillon dans les streams.
function chartValueToIndex(chartXVal: number): number {
  return xValueToIndex(chartXToRaw(chartXVal))
}

function attachTouchInteraction(canvas: HTMLCanvasElement, chart: any) {
  const onStart = (ev: TouchEvent) => {
    // 2 doigts → pincement/pan : on annule tout geste à un doigt en cours.
    if (ev.touches.length >= 2) {
      ev.preventDefault()
      touchSelect = null
      touchHandle = null
      if (chart.$drag) { chart.$drag = null; chart.update('none') }
      const a = ev.touches[0], b = ev.touches[1]
      const curMin = props.zoomRange?.xMin ?? xMinAll
      const curMax = props.zoomRange?.xMax ?? xMaxAll
      const fA = touchFractionIn(chart, canvas, a.clientX)
      const fB = touchFractionIn(chart, canvas, b.clientX)
      touchPinch = {
        idA: a.identifier, idB: b.identifier, chart,
        vA: curMin + fA * (curMax - curMin),
        vB: curMin + fB * (curMax - curMin),
      }
      return
    }
    const touch = ev.touches[0]
    const x = touchPxIn(canvas, touch.clientX)
    const area = chart.chartArea
    if (x < area.left - TOUCH_HANDLE_TOL_PX || x > area.right + TOUCH_HANDLE_TOL_PX) return
    // Drapeau de bord (limite min/max) sous le doigt → redimensionnement : on capture.
    const handle = detectChartHandle(chart, x)
    if (handle) {
      ev.preventDefault()
      touchHandle = { id: touch.identifier, fixedValue: handle.fixedValue, chart }
      return
    }
    if (x < area.left || x > area.right) return
    // Sélection : on ne capture pas encore (pas de preventDefault) — le scroll vertical
    // de la page reste possible tant que le doigt n'a pas tranché en faveur de l'horizontale.
    touchSelect = { id: touch.identifier, startPx: x, startY: touch.clientY, moved: false, chart }
    // Sélection libre : le doigt est capturé d'emblée (pas de scroll de page sur ce graphique).
    if (chart.$freeSelect) ev.preventDefault()
  }

  const onMove = (ev: TouchEvent) => {
    if (touchPinch && touchPinch.chart === chart) {
      const a = findTouchById(ev.touches, touchPinch.idA)
      const b = findTouchById(ev.touches, touchPinch.idB)
      if (!a || !b) return
      ev.preventDefault()
      const fA = touchFractionIn(chart, canvas, a.clientX)
      const fB = touchFractionIn(chart, canvas, b.clientX)
      if (Math.abs(fA - fB) < 1e-4) return
      const newRange = (touchPinch.vA - touchPinch.vB) / (fA - fB)
      const newMin = touchPinch.vA - fA * newRange
      setZoom(newMin, newMin + newRange)
      return
    }

    if (touchHandle && touchHandle.chart === chart) {
      const tt = findTouchById(ev.touches, touchHandle.id)
      if (!tt) return
      ev.preventDefault()
      const area = chart.chartArea
      const xx = Math.max(area.left, Math.min(area.right, touchPxIn(canvas, tt.clientX)))
      const val = chart.scales.x.getValueForPixel(xx)
      if (val == null || Number.isNaN(val)) return
      const lo = Math.min(chartValueToIndex(val), chartValueToIndex(touchHandle.fixedValue))
      const hi = Math.max(chartValueToIndex(val), chartValueToIndex(touchHandle.fixedValue))
      if (hi > lo) emit('select-segment', lo, hi)
      return
    }

    if (touchSelect && touchSelect.chart === chart) {
      const tt = findTouchById(ev.touches, touchSelect.id)
      if (!tt) return
      const area = chart.chartArea
      const x = Math.max(area.left, Math.min(area.right, touchPxIn(canvas, tt.clientX)))
      if (!touchSelect.moved) {
        const dx = Math.abs(x - touchSelect.startPx)
        const dy = Math.abs(tt.clientY - touchSelect.startY)
        // On ne démarre une sélection que si le geste est franchement horizontal.
        // Tant que ce n'est pas le cas (vertical ou diagonal), on ne fait pas de
        // preventDefault : le scroll vertical de la page reste possible. Dès que le
        // geste penche vers la verticale, on abandonne définitivement la sélection.
        if (chart.$freeSelect) {
          if (dx <= TOUCH_TAP_TOL_PX && dy <= TOUCH_TAP_TOL_PX) return
        } else if (dx <= TOUCH_TAP_TOL_PX || dx <= dy) {
          if (dy > TOUCH_TAP_TOL_PX && dy >= dx) touchSelect = null
          return
        }
        touchSelect.moved = true
        const rectTop = canvas.getBoundingClientRect().top
        chart.$drag = { mode: 'select', x0: touchSelect.startPx, x1: x, y0: touchSelect.startY - rectTop, y1: touchSelect.startY - rectTop }
      }
      ev.preventDefault()
      chart.$drag.x1 = x
      chart.$drag.y1 = tt.clientY - canvas.getBoundingClientRect().top
      chart.update('none')
    }
  }

  const onEnd = (ev: TouchEvent) => {
    if (touchPinch && touchPinch.chart === chart) {
      if (ev.touches.length < 2) touchPinch = null
      return
    }
    if (touchHandle && touchHandle.chart === chart) {
      if (findTouchById(ev.touches, touchHandle.id)) return
      touchHandle = null
      return
    }
    if (touchSelect && touchSelect.chart === chart) {
      if (findTouchById(ev.touches, touchSelect.id)) return
      const moved = touchSelect.moved
      const drag = chart.$drag
      touchSelect = null
      chart.$drag = null
      if (moved && drag) {
        const xScale = chart.scales.x
        const v0 = xScale.getValueForPixel(Math.min(drag.x0, drag.x1))
        const v1 = xScale.getValueForPixel(Math.max(drag.x0, drag.x1))
        if (v0 != null && v1 != null) {
          const sIdx = chartValueToIndex(v0)
          const eIdx = chartValueToIndex(v1)
          const xs = props.streams?.[xKey.value]?.data
          const maxIdx = (xs?.length || 1) - 1
          if (sIdx <= 0 && eIdx >= maxIdx) emit('clear-selection')
          else if (eIdx > sIdx) emit('select-segment', sIdx, eIdx)
        }
        if (chart.$freeSelect && drag.y0 != null && drag.y1 != null && Math.abs(drag.y1 - drag.y0) >= 4) {
          chart.$onYRange?.(drag.y0, drag.y1)
        }
      } else {
        // Simple tap sans glissement : sans preventDefault ici, le navigateur le
        // rejoue en clic souris (émulation tactile), que `events` (mousedown/mousemove/
        // …) laisse passer jusqu'à Chart.js — qui affiche alors sa tooltip au point le
        // plus proche. Sur téléphone ça entre en conflit avec la sélection au doigt :
        // on annule ce rejeu, un tap seul ne doit rien afficher.
        ev.preventDefault()
      }
      chart.update('none')
    }
  }

  const onCancel = () => {
    touchPinch = touchSelect = touchHandle = null
    if (chart.$drag) { chart.$drag = null; chart.update('none') }
  }

  canvas.addEventListener('touchstart', onStart, { passive: false })
  canvas.addEventListener('touchmove', onMove, { passive: false })
  canvas.addEventListener('touchend', onEnd, { passive: false })
  canvas.addEventListener('touchcancel', onCancel, { passive: false })
  return () => {
    canvas.removeEventListener('touchstart', onStart)
    canvas.removeEventListener('touchmove', onMove)
    canvas.removeEventListener('touchend', onEnd)
    canvas.removeEventListener('touchcancel', onCancel)
  }
}

// ─── Toggle wrappers (v-model) ───────────────────────────────────────────
function setXAxis(v) { emit('update:xAxis', v) }
function toggleCardCollapsed() { emit('update:collapsed', !props.collapsed) }
function clearSelection() { emit('clear-selection') }

// ─── Watchers ────────────────────────────────────────────────────────────
watch(() => props.xAxis, () => {
  emit('update:zoomRange', null)
  if (props.streams) renderCharts()
})

// La « couleur des tracés » (re)colore le remplissage du profil d'altitude : on reconstruit
// les datasets pour (dés)activer $gradeColors et le fill uni.
watch(showGradeColor, () => {
  if (props.streams) renderCharts()
})
watch(freeSelect, (v) => {
  chartInstances.forEach((chart, id) => { chart.$freeSelect = !!v[id] })
})
watch(axisRanges, () => {
  if (props.streams) renderCharts()
})

// Pastilles « zones de … » : même reconstruction de datasets que showGrade.
watch([showPowerZoneColor, showHrZoneColor, hasPowerZones, hasHrZones], () => {
  if (props.streams) renderCharts()
})

// Pastilles « zones horizontales » : re-posent juste $zoneBands sur chaque chart, pas
// besoin de reconstruire les datasets (aucune couleur de courbe n'en dépend).
watch([showPowerZoneBands, showHrZoneBands], () => {
  if (props.streams) renderCharts()
})

watch(chartLayout, async () => {
  if (!props.streams) return
  await nextTick()
  renderCharts()
}, { deep: true })

watch(() => props.zoomRange, applyZoomToCharts)

watch(() => props.selection, applySelectionToCharts)

// Les tours viennent du détail de l'activité, les courbes des flux : les deux fetches
// sont indépendants, le détail peut donc arriver après un premier rendu. On repeint
// alors les repères de tours (seulement s'il y en a — pas de rendu inutile).
watch(() => props.laps, (val) => {
  if (props.streams && Array.isArray(val) && val.length > 0) renderCharts()
})

// First mount: pull the saved presets, restore the user's last-used one,
// reconcile the layout against the streams actually available, and render.
onMounted(async () => {
  fetchZones() // best-effort, indépendant du reste — pilote juste les pastilles
  if (!props.publicView) await fetchSavedLayouts()
  if (lastUsedId.value != null) applyPresetById(lastUsedId.value)
  syncLayoutWithStreams()
  if (props.streams && availableLayout.value.length > 0) {
    await new Promise((r) => requestAnimationFrame(r))
    await renderCharts()
  }
  initChipTooltips()
})

// When the parent fetches `streams` asynchronously, we may mount with
// `streams=null`. Watch for the first non-null assignment and render.
watch(() => props.streams, async (val, old) => {
  if (val && (!old || props.publicView)) {
    syncLayoutWithStreams()
    await nextTick()
    await renderCharts()
    if (props.publicView) {
      applyZoomToCharts()
      applySelectionToCharts()
    }
  }
})

// Exclusions modifiées : le parent a remplacé les streams (masqués), mais le watcher
// ci-dessus ne réagit qu'au premier chargement. On réaligne la disposition (un canal
// écarté disparaît, un canal réintégré revient) puis on repeint.
watch(() => [props.exclusions, props.ignoredStreams], async () => {
  if (!props.streams) return
  syncLayoutWithStreams()
  await nextTick()
  await renderCharts()
})

// ─── Tooltips Bootstrap des pastilles (VAM / NP / efficience) ─────────────────
// Mêmes infobulles riches (HTML) que les cartes de stats. On (ré)instancie quand
// l'ensemble des pastilles change (données chargées, carte repliée, base de l'EF).
// La classe .stat-tooltip vient d'ActivityStats (style non scoped, injecté dès que
// ce composant frère est importé par ActivityDetail).
const chartsRoot = ref<HTMLElement | null>(null)
let chipTips: Tooltip[] = []

function disposeChipTooltips() {
  chipTips.forEach((tip) => tip.dispose())
  chipTips = []
}

function initChipTooltips() {
  disposeChipTooltips()
  const el = chartsRoot.value
  if (!el) return
  el.querySelectorAll('[data-bs-toggle="tooltip"]').forEach((node) => {
    chipTips.push(new Tooltip(node, { container: 'body' }))
  })
}

watch(
  () => [props.streams, props.collapsed, chipStreams.value.length, rangeEf.value?.basis],
  () => nextTick(initChipTooltips),
)

onBeforeUnmount(() => {
  disposeChipTooltips()
  destroyCharts()
})
</script>

<template>
  <div ref="chartsRoot" class="card shadow-sm border-0 mt-3">
    <div class="card-header activity-card-header charts-sticky-header">
      <div class="d-flex flex-wrap gap-2 justify-content-between align-items-center">
        <h3 class="h6 mb-0 d-flex align-items-center gap-2">
          <i class="fa-solid fa-chart-line text-warning" aria-hidden="true"></i>
          <span>{{ t('strava.charts') }}</span>
        </h3>
        <div class="d-flex flex-wrap gap-3 align-items-center chart-controls-wrap">
          <!-- Bouton « réglages » : visible uniquement sur mobile, ouvre/ferme le menu
               déroulant des contrôles ci-dessous. -->
          <button
            v-if="!collapsed"
            type="button"
            class="btn btn-sm btn-outline-secondary chart-controls-toggle"
            :aria-pressed="mobileControlsOpen"
            :title="t('strava.charts')"
            @click="mobileControlsOpen = !mobileControlsOpen"
          >
            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
          </button>
          <!-- Controls only render when the charts card is expanded. The
               toggle button stays visible in both states. -->
          <div
            v-if="!collapsed"
            class="chart-controls"
            :class="{ 'chart-controls-open': mobileControlsOpen }"
          >
            <!-- GROUPE 1 : Actions ponctuelles (visibles si applicables) -->
            <div class="control-group" v-if="selection || zoomRange">
              <button
                v-if="selection"
                type="button"
                class="btn btn-sm btn-outline-primary d-flex align-items-center gap-1"
                :title="t('strava.zoom_to_selection')"
                @click="zoomToSelection(); mobileControlsOpen = false"
              >
                <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
                <span>{{ t('strava.zoom_to_selection') }}</span>
              </button>
              <button
                v-if="selection"
                type="button"
                class="btn btn-sm btn-outline-primary d-flex align-items-center gap-1"
                :title="t('strava.clear_selection')"
                @click="clearSelection(); mobileControlsOpen = false"
              >
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                <span>{{ t('strava.clear_selection') }}</span>
              </button>
              <button
                v-if="zoomRange"
                type="button"
                class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
                :title="t('strava.reset_zoom')"
                @click="resetZoom(); mobileControlsOpen = false"
              >
                <i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true"></i>
                <span>{{ t('strava.reset_zoom') }}</span>
              </button>
            </div>

            <!-- GROUPE 2 : Préférence (preset nommé) -->
            <div v-if="!publicView" class="control-group" :title="t('strava.layout.title')">
              <span class="control-group-label">{{ t('strava.layout.preset_label') }}</span>
              <select
                class="form-select form-select-sm preset-select"
                :value="selectedLayoutId ?? ''"
                :title="t('strava.layout.select_preset')"
                @change="onPresetChange"
              >
                <option value="">— {{ t('strava.layout.no_preset') }} —</option>
                <option v-for="p in savedLayouts" :key="p.id" :value="p.id">{{ p.name }}</option>
              </select>
              <div class="btn-group btn-group-sm">
                <button
                  type="button"
                  class="btn btn-outline-primary"
                  :disabled="layoutSaving"
                  :title="t('strava.layout.save_as')"
                  @click="savePresetAs"
                >
                  <span v-if="layoutSaving" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
                  <i v-else class="fa-solid fa-floppy-disk" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  class="btn btn-outline-danger"
                  :disabled="!selectedLayoutId || layoutSaving"
                  :title="t('strava.layout.delete')"
                  @click="deletePreset"
                >
                  <i class="fa-solid fa-trash" aria-hidden="true"></i>
                </button>
                <button
                  type="button"
                  class="btn btn-outline-secondary"
                  :title="t('strava.layout.reset')"
                  @click="resetLayout"
                >
                  <i class="fa-solid fa-arrow-rotate-left" aria-hidden="true"></i>
                </button>
              </div>
            </div>

            <!-- GROUPE 3 : Axe X -->
            <div class="control-group" v-if="availableLayout.length > 0">
              <span class="control-group-label">{{ t('strava.x_axis_label') }}</span>
              <div class="btn-group btn-group-sm" role="group">
                <input type="radio" class="btn-check" name="xAxis" id="xAxis-distance" autocomplete="off" value="distance" :checked="xAxis === 'distance'" :disabled="!streams || !streams.distance" @change="setXAxis('distance')" />
                <label class="btn btn-outline-secondary" for="xAxis-distance">{{ t('strava.x_distance') }}</label>
                <input type="radio" class="btn-check" name="xAxis" id="xAxis-time" autocomplete="off" value="time" :checked="xAxis === 'time'" :disabled="!streams || !streams.time" @change="setXAxis('time')" />
                <label class="btn btn-outline-secondary" for="xAxis-time">{{ t('strava.x_time') }}</label>
                <input type="radio" class="btn-check" name="xAxis" id="xAxis-clock" autocomplete="off" value="clock" :checked="xAxis === 'clock'" :disabled="!streams || !streams.time || !activity?.start_date_local" @change="setXAxis('clock')" />
                <label class="btn btn-outline-secondary" for="xAxis-clock">{{ t('strava.x_clock') }}</label>
              </div>
            </div>
          </div>

          <button
            type="button"
            class="btn btn-sm btn-outline-secondary"
            :title="collapsed ? t('strava.layout.show_stats') : t('strava.layout.hide_stats')"
            :aria-pressed="collapsed"
            @click="toggleCardCollapsed"
          >
            <i :class="collapsed ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash'" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <div v-if="!collapsed && availableLayout.length > 0" class="range-chips d-flex flex-wrap gap-2 align-items-center mt-2">
        <span v-if="rangeDuration() != null" class="range-chip">
          <i class="fa-regular fa-clock" aria-hidden="true"></i>
          <strong>{{ formatHMS(rangeDuration()) }}</strong>
        </span>
        <span v-if="rangeDistance() != null" class="range-chip">
          <i class="fa-solid fa-route" aria-hidden="true"></i>
          <strong>{{ formatKm(rangeDistance()) }}</strong>
        </span>
        <span v-if="rangeElevation" class="range-chip range-chip-success">
          <i class="fa-solid fa-arrow-trend-up" aria-hidden="true"></i>
          <strong>{{ Math.round(rangeElevation.up) }} m</strong>
        </span>
        <span v-if="rangeElevation" class="range-chip range-chip-danger">
          <i class="fa-solid fa-arrow-trend-down" aria-hidden="true"></i>
          <strong>{{ Math.round(rangeElevation.down) }} m</strong>
        </span>
        <span v-if="rangeGrade() != null && !visibleUncollapsedStreams.includes('grade_smooth')" class="range-chip">
          <i class="fa-solid fa-percent" aria-hidden="true"></i>
          <strong>{{ rangeGrade().toFixed(1) }} %</strong>
        </span>
        <div
          v-if="rangeVam() != null || rangeNp() != null || rangeEf != null || chipStreams.length > 0"
          class="control-group range-chip-group"
        >
          <span
            v-if="rangeVam() != null"
            class="range-chip"
            :class="rangeVam() >= 0 ? 'range-chip-success' : 'range-chip-danger'"
            data-bs-toggle="tooltip"
            data-bs-html="true"
            data-bs-custom-class="stat-tooltip"
            :data-bs-title="t('strava.stats.vam_hint')"
          >
            <i class="fa-solid fa-mountain" aria-hidden="true"></i>
            <strong>{{ Math.round(rangeVam()) }} m/h</strong>
            <i class="fa-solid fa-circle-info chip-info-hint" aria-hidden="true"></i>
          </span>
          <span
            v-if="rangeNp() != null && !chipStreams.includes('watts')"
            class="range-chip range-chip-stream"
            :style="{ background: '#fd7e141f', color: '#fd7e14' }"
            data-bs-toggle="tooltip"
            data-bs-html="true"
            data-bs-custom-class="stat-tooltip"
            :data-bs-title="t('strava.stats.np_hint')"
          >
            <i class="fa-solid fa-bolt" aria-hidden="true"></i>
            <span class="range-chip-tag">{{ t('strava.np_label') }}</span>
            <strong>{{ Math.round(rangeNp()) }} W</strong>
          </span>
          <span
            v-if="rangeEf != null"
            class="range-chip range-chip-stream"
            :style="{ background: '#1987541f', color: '#198754' }"
            data-bs-toggle="tooltip"
            data-bs-html="true"
            data-bs-custom-class="stat-tooltip"
            :data-bs-title="t(`strava.stats.ef_hint_${rangeEf.basis}`)"
          >
            <i class="fa-solid fa-gauge" aria-hidden="true"></i>
            <span class="range-chip-tag">{{ t('strava.stats.ef') }}</span>
            <strong>{{ rangeEf.value.toFixed(2) }}</strong>
          </span>
          <span
            v-for="streamKey in chipStreams"
            :key="`mean-${streamKey}`"
            class="range-chip range-chip-stream"
            :style="{ background: vdef(streamKey)?.color + '1f', color: vdef(streamKey)?.color }"
          >
            <i :class="`fa-solid ${chartIcons[streamKey] || 'fa-chart-line'}`" aria-hidden="true"></i>
            <strong v-if="chartStats(vdef(streamKey))">{{ fmtStat(vdef(streamKey), chartStats(vdef(streamKey)).mean) }} {{ vdef(streamKey).unit }}</strong>
            <strong v-else>–</strong>
            <template v-if="streamKey === 'watts' && rangeNp() != null">
              <span class="range-chip-tag">{{ t('strava.np_label') }}</span>
              <strong>{{ Math.round(rangeNp()) }} W</strong>
            </template>
            <i v-if="chartStats(vdef(streamKey))" class="fa-solid fa-circle-info chip-info-hint" aria-hidden="true"></i>
            <span v-if="chartStats(vdef(streamKey))" class="chip-popover">
              <div class="chart-tooltip-title">
                <div class="chart-tooltip-title-main">
                  <i :class="`fa-solid ${chartIcons[streamKey] || 'fa-chart-line'}`" aria-hidden="true"></i>
                  {{ streamLabel(streamKey) }}
                </div>
              </div>
              <div v-if="ZERO_SPLIT_STREAMS.has(streamKey)" class="chart-tooltip-section watts-stats-grid">
                <span></span>
                <span></span>
                <span class="watts-stats-head">{{ t('strava.range_stats.all_samples') }}</span>
                <span class="watts-stats-head">{{ t('strava.range_stats.nonzero') }}</span>
                <template v-for="row in wattsStatRows" :key="row.key">
                  <i :class="`fa-solid ${row.icon} chart-tooltip-icon`" aria-hidden="true"></i>
                  <span class="chart-tooltip-name">{{ t(`strava.range_stats.${row.key}`) }}</span>
                  <span v-for="(st, i) in [chartStats(vdef(streamKey)), chartStats(vdef(streamKey), true)]" :key="i" class="watts-stats-value">
                    <template v-if="st">
                      {{ fmtStat(vdef(streamKey), st[row.key]) }} {{ vdef(streamKey).unit }}
                      <span
                        v-if="statZone(streamKey, st[row.key])"
                        class="chart-tooltip-zone"
                        :style="{ background: intensityZoneColor(statZone(streamKey, st[row.key])) }"
                        :title="zoneLabel(statZone(streamKey, st[row.key]))"
                      >{{ statZone(streamKey, st[row.key]).toUpperCase() }}</span>
                    </template>
                    <template v-else>–</template>
                  </span>
                </template>
                <template v-if="streamKey === 'watts' && rangeNp() != null">
                  <i class="fa-solid fa-bolt chart-tooltip-icon" aria-hidden="true"></i>
                  <span class="chart-tooltip-name">{{ t('strava.range_stats.normalized') }}</span>
                  <span class="watts-stats-value">{{ Math.round(rangeNp()) }} W</span>
                  <span></span>
                </template>
              </div>
              <div v-else class="chart-tooltip-section">
                <div class="chart-tooltip-row">
                  <i class="fa-solid fa-arrow-down-short-wide chart-tooltip-icon" aria-hidden="true"></i>
                  <span class="chart-tooltip-name">{{ t('strava.range_stats.min') }}</span>
                  <span class="chart-tooltip-value">{{ fmtStat(vdef(streamKey), chartStats(vdef(streamKey)).min) }} {{ vdef(streamKey).unit }}</span>
                  <span
                    v-if="statZone(streamKey, chartStats(vdef(streamKey)).min)"
                    class="chart-tooltip-zone"
                    :style="{ background: intensityZoneColor(statZone(streamKey, chartStats(vdef(streamKey)).min)) }"
                    :title="zoneLabel(statZone(streamKey, chartStats(vdef(streamKey)).min))"
                  >{{ statZone(streamKey, chartStats(vdef(streamKey)).min).toUpperCase() }}</span>
                </div>
                <div class="chart-tooltip-row">
                  <i class="fa-solid fa-equals chart-tooltip-icon" aria-hidden="true"></i>
                  <span class="chart-tooltip-name">{{ t('strava.range_stats.mean') }}</span>
                  <span class="chart-tooltip-value">{{ fmtStat(vdef(streamKey), chartStats(vdef(streamKey)).mean) }} {{ vdef(streamKey).unit }}</span>
                  <span
                    v-if="statZone(streamKey, chartStats(vdef(streamKey)).mean)"
                    class="chart-tooltip-zone"
                    :style="{ background: intensityZoneColor(statZone(streamKey, chartStats(vdef(streamKey)).mean)) }"
                    :title="zoneLabel(statZone(streamKey, chartStats(vdef(streamKey)).mean))"
                  >{{ statZone(streamKey, chartStats(vdef(streamKey)).mean).toUpperCase() }}</span>
                </div>
                <div class="chart-tooltip-row">
                  <i class="fa-solid fa-arrow-up-wide-short chart-tooltip-icon" aria-hidden="true"></i>
                  <span class="chart-tooltip-name">{{ t('strava.range_stats.max') }}</span>
                  <span class="chart-tooltip-value">{{ fmtStat(vdef(streamKey), chartStats(vdef(streamKey)).max) }} {{ vdef(streamKey).unit }}</span>
                  <span
                    v-if="statZone(streamKey, chartStats(vdef(streamKey)).max)"
                    class="chart-tooltip-zone"
                    :style="{ background: intensityZoneColor(statZone(streamKey, chartStats(vdef(streamKey)).max)) }"
                    :title="zoneLabel(statZone(streamKey, chartStats(vdef(streamKey)).max))"
                  >{{ statZone(streamKey, chartStats(vdef(streamKey)).max).toUpperCase() }}</span>
                </div>
              </div>
            </span>
          </span>
        </div>
      </div>
      <!-- Mode « sélectionner puis poser » (tactile) : rappel de ce qui est en main,
           dans l'en-tête collant pour rester visible pendant qu'on cherche la cible. -->
      <div v-if="pickedGroup" class="chart-pick-banner mt-2" role="status">
        <i class="fa-solid fa-hand-pointer" aria-hidden="true"></i>
        <span class="flex-grow-1">{{ t('strava.layout.pick_banner', { name: groupLabel(pickedGroup) }) }}</span>
        <button type="button" class="btn btn-sm btn-light" @click="pickedId = null">
          {{ t('strava.layout.pick_cancel') }}
        </button>
      </div>
    </div>
    <div class="card-body">
      <div v-if="streamsLoading" class="text-muted d-flex align-items-center gap-2">
        <span class="spinner-border spinner-border-sm text-warning" aria-hidden="true"></span>
        <span>{{ t('strava.loading_streams') }}</span>
      </div>
      <div v-else-if="streamsError" class="alert alert-danger mb-0 d-flex align-items-center gap-2">
        <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
        <span>{{ streamsError }}</span>
      </div>
      <div v-else-if="availableLayout.length === 0" class="text-muted d-flex align-items-center gap-2">
        <i class="fa-regular fa-folder-open" aria-hidden="true"></i>
        <span>{{ t('strava.no_stream_data') }}</span>
      </div>
      <div v-else class="chart-layout" :class="{ 'touch-picking': touchPicking }">
        <template v-for="(group, gIdx) in availableLayout" :key="group.id">
          <button
            v-if="pickedId && isUsefulSlot(gIdx)"
            type="button"
            class="chart-pick-slot"
            @click="pickMoveTo(gIdx)"
          >
            <i class="fa-solid fa-arrows-up-down" aria-hidden="true"></i>
            <span>{{ t('strava.layout.move_here') }}</span>
          </button>
          <div
            v-else
            class="chart-drop-slot"
            :class="{ active: dragOverSlotIndex === gIdx, hinting: dragSourceId }"
            :data-slot-idx="gIdx"
          ></div>
          <div
            class="chart-group"
            :class="{
              'merge-target': dragOverGroupId === group.id && dragSourceId !== group.id,
              dragging: dragSourceId === group.id,
              picked: pickedId === group.id,
            }"
            :data-group-id="group.id"
          >
            <div
              v-if="pickedId && pickedId !== group.id"
              class="chart-group-zones chart-group-zones-pick"
            >
              <button type="button" class="chart-zone chart-zone-merge" @click="pickDropOn(group.id, false)">
                <span>{{ t('strava.layout.merge_here') }}</span>
              </button>
              <button type="button" class="chart-zone chart-zone-copy" @click="pickDropOn(group.id, true)">
                <span>{{ t('strava.layout.copy_here') }}</span>
              </button>
            </div>
            <div
              v-if="dragOverGroupId === group.id && dragSourceId !== group.id"
              class="chart-group-zones"
            >
              <div class="chart-zone chart-zone-merge" :class="{ active: !isCopyMode }">
                <span>{{ t('strava.layout.merge_here') }}</span>
              </div>
              <div class="chart-zone chart-zone-copy" :class="{ active: isCopyMode }">
                <span>{{ t('strava.layout.copy_here') }}</span>
              </div>
            </div>
            <div
              class="chart-group-header"
              :title="t('strava.layout.drag_hint')"
              @pointerdown="onChartPointerDown(group, $event)"
            >
              <div class="d-flex justify-content-between align-items-center flex-wrap gap-2">
                <div class="d-flex align-items-center gap-2 flex-wrap">
                  <button
                    v-if="touchPicking"
                    type="button"
                    class="btn btn-sm pick-handle"
                    :class="pickedId === group.id ? 'btn-warning' : 'btn-outline-secondary'"
                    :title="pickedId === group.id ? t('strava.layout.pick_cancel') : t('strava.layout.pick')"
                    :aria-label="pickedId === group.id ? t('strava.layout.pick_cancel') : t('strava.layout.pick')"
                    :aria-pressed="pickedId === group.id"
                    @click="togglePick(group)"
                    @pointerdown.stop
                  >
                    <i :class="pickedId === group.id ? 'fa-solid fa-xmark' : 'fa-solid fa-up-down-left-right'" aria-hidden="true"></i>
                  </button>
                  <span v-else class="drag-handle">
                    <i class="fa-solid fa-grip-vertical" aria-hidden="true"></i>
                  </span>
                  <template v-if="!group.collapsed">
                    <button
                      v-for="(streamKey, sIdx) in group.streams"
                      :key="`legend-${group.id}-${sIdx}`"
                      type="button"
                      class="legend-pill"
                      :class="{ hidden: isDatasetHidden(group.id, sIdx) }"
                      :title="isDatasetHidden(group.id, sIdx) ? t('strava.layout.show_curve') : t('strava.layout.hide_curve')"
                      @click="toggleDataset(group.id, sIdx)"
                      @pointerdown.stop
                    >
                      <i
                        :class="`fa-solid ${chartIcons[streamKey] || 'fa-chart-line'} legend-icon`"
                        :style="{ color: vdef(streamKey)?.color }"
                        aria-hidden="true"
                      ></i>
                      <span>{{ streamLabel(streamKey) }} <span class="legend-unit">[{{ vdef(streamKey)?.unit }}]</span></span>
                    </button>
                  </template>
                  <template v-else>
                    <span
                      v-for="streamKey in group.streams"
                      :key="streamKey"
                      class="legend-pill legend-pill-static"
                    >
                      <i
                        :class="`fa-solid ${chartIcons[streamKey] || 'fa-chart-line'} legend-icon`"
                        :style="{ color: vdef(streamKey)?.color }"
                        aria-hidden="true"
                      ></i>
                      <span>{{ streamLabel(streamKey) }} <span class="legend-unit">[{{ vdef(streamKey)?.unit }}]</span></span>
                    </span>
                  </template>
                  <!-- Axe X (commun au panneau) rappelé ici, les titres d'axes ayant été
                       retirés du graphique pour gagner de la place. -->
                  <span class="axis-x-hint" :title="t('strava.x_axis_label')">
                    <i class="fa-solid fa-arrows-left-right" aria-hidden="true"></i>
                    <span>{{ xAxisLabel() }}</span>
                  </span>
                </div>
                <div class="d-flex gap-1">
                  <button
                    v-if="!group.collapsed && groupHasAxisBounds(group)"
                    type="button"
                    class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
                    :title="t('strava.axis_reset')"
                    @click="resetGroupAxes(group)"
                    @pointerdown.stop
                  >
                    <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
                  </button>
                  <button
                    v-if="!group.collapsed"
                    type="button"
                    class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
                    :class="{ active: freeSelect[group.id] }"
                    :title="freeSelect[group.id] ? t('strava.free_select_off') : t('strava.free_select_on')"
                    @click="freeSelect = { ...freeSelect, [group.id]: !freeSelect[group.id] }"
                    @pointerdown.stop
                  >
                    <i class="fa-solid fa-ruler-vertical" aria-hidden="true"></i>
                  </button>
                  <button
                    v-if="group.streams.length > 1 && !group.collapsed"
                    type="button"
                    class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
                    :title="t('strava.layout.split')"
                    @click="splitGroup(group)"
                    @pointerdown.stop
                  >
                    <i class="fa-solid fa-object-ungroup" aria-hidden="true"></i>
                    <span>{{ t('strava.layout.split') }}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-sm btn-outline-secondary d-flex align-items-center gap-1"
                    :title="group.collapsed ? t('strava.layout.show_chart') : t('strava.layout.hide_chart')"
                    @click="toggleCollapsed(group)"
                    @pointerdown.stop
                  >
                    <i :class="group.collapsed ? 'fa-solid fa-eye' : 'fa-solid fa-eye-slash'" aria-hidden="true"></i>
                  </button>
                </div>
              </div>
            </div>
            <div v-if="!group.collapsed">
              <div class="chart-canvas-wrap">
                <canvas :id="`chart-${group.id}`"></canvas>
                <div class="chart-tooltip-slot" :data-group-id="group.id"></div>
              </div>
              <!-- Zoomé : piste tactile pour déplacer la fenêtre sans repincer — le
                   pincement à 2 doigts reste possible, ceci n'est qu'une alternative
                   plus précise pour le pan seul. -->
              <div
                v-if="zoomRange"
                class="zoom-pan-track"
                :title="t('strava.pan_zoom_hint')"
                @pointerdown="panSliderPointerDown"
                @pointermove="panSliderPointerMove"
                @pointerup="panSliderPointerUp"
                @pointercancel="panSliderPointerUp"
              >
                <div class="zoom-pan-thumb" :style="zoomThumbStyle"></div>
              </div>
              <div v-if="group.streams.includes('altitude')" class="zone-toggle-row">
                <button
                  type="button"
                  class="zone-toggle-pill"
                  :class="{ active: showGradeColor }"
                  :title="showGradeColor ? t('strava.hide_grade_colors') : t('strava.show_grade_colors')"
                  @click="showGradeColor = !showGradeColor"
                >
                  <i class="fa-solid fa-mountain" aria-hidden="true"></i>
                  <span>{{ t('strava.grade_color_label') }}</span>
                </button>
              </div>
              <div v-if="group.streams.includes('watts') && hasPowerZones" class="zone-toggle-row">
                <button
                  type="button"
                  class="zone-toggle-pill"
                  :class="{ active: showPowerZoneColor }"
                  :title="showPowerZoneColor ? t('strava.hide_power_zone_colors') : t('strava.show_power_zone_colors')"
                  @click="showPowerZoneColor = !showPowerZoneColor"
                >
                  <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                  <span class="zone-pill-label-full">{{ t('strava.power_zone_color_label') }}</span>
                  <span class="zone-pill-label-short">{{ t('strava.zone_short_label') }}</span>
                </button>
                <button
                  type="button"
                  class="zone-toggle-pill"
                  :class="{ active: showPowerZoneBands }"
                  :title="showPowerZoneBands ? t('strava.hide_power_zone_bands') : t('strava.show_power_zone_bands')"
                  @click="showPowerZoneBands = !showPowerZoneBands"
                >
                  <i class="fa-solid fa-grip-lines" aria-hidden="true"></i>
                  <span class="zone-pill-label-full">{{ t('strava.power_zone_bands_label') }}</span>
                  <span class="zone-pill-label-short">{{ t('strava.zone_short_label') }}</span>
                </button>
              </div>
              <div v-if="group.streams.includes('heartrate') && hasHrZones" class="zone-toggle-row">
                <button
                  type="button"
                  class="zone-toggle-pill zone-toggle-pill-hr"
                  :class="{ active: showHrZoneColor }"
                  :title="showHrZoneColor ? t('strava.hide_hr_zone_colors') : t('strava.show_hr_zone_colors')"
                  @click="showHrZoneColor = !showHrZoneColor"
                >
                  <i class="fa-solid fa-heart-pulse" aria-hidden="true"></i>
                  <span class="zone-pill-label-full">{{ t('strava.hr_zone_color_label') }}</span>
                  <span class="zone-pill-label-short">{{ t('strava.zone_short_label') }}</span>
                </button>
                <button
                  type="button"
                  class="zone-toggle-pill zone-toggle-pill-hr"
                  :class="{ active: showHrZoneBands }"
                  :title="showHrZoneBands ? t('strava.hide_hr_zone_bands') : t('strava.show_hr_zone_bands')"
                  @click="showHrZoneBands = !showHrZoneBands"
                >
                  <i class="fa-solid fa-grip-lines" aria-hidden="true"></i>
                  <span class="zone-pill-label-full">{{ t('strava.hr_zone_bands_label') }}</span>
                  <span class="zone-pill-label-short">{{ t('strava.zone_short_label') }}</span>
                </button>
              </div>
              <div
                v-for="row in bestEffortsFor(group)"
                :key="`best-${group.id}-${row.key}`"
                class="zone-toggle-row best-effort-row"
              >
                <span class="best-effort-label" :title="t('strava.best_effort.hint')">
                  <i :class="`fa-solid ${chartIcons[row.key]}`" :style="{ color: vdef(row.key)?.color }" aria-hidden="true"></i>
                  <span class="zone-pill-label-full">{{ t('strava.best_effort.label') }}</span>
                </span>
                <button
                  v-for="effort in row.efforts"
                  :key="effort.minutes"
                  type="button"
                  class="zone-toggle-pill"
                  :class="{ active: isBestEffortSelected(effort), 'zone-toggle-pill-hr': row.key === 'heartrate' }"
                  :title="t('strava.best_effort.select', { minutes: effort.minutes })"
                  @click="selectBestEffort(effort)"
                >
                  <strong>{{ effort.minutes }}′</strong>
                  <span>{{ Math.round(effort.mean) }} {{ vdef(row.key)?.unit }}</span>
                </button>
              </div>
            </div>
          </div>
        </template>
        <button
          v-if="pickedId && isUsefulSlot(availableLayout.length)"
          type="button"
          class="chart-pick-slot"
          @click="pickMoveTo(availableLayout.length)"
        >
          <i class="fa-solid fa-arrows-up-down" aria-hidden="true"></i>
          <span>{{ t('strava.layout.move_here') }}</span>
        </button>
        <div
          v-else
          class="chart-drop-slot"
          :class="{ active: dragOverSlotIndex === availableLayout.length, hinting: dragSourceId }"
          :data-slot-idx="availableLayout.length"
        ></div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.charts-sticky-header {
  position: sticky;
  /* Offset = hauteur réelle de la navbar `fixed-top` (mesurée par trackNavbar,
     application.ts) : elle wrappe sur deux lignes avec beaucoup de menus, un offset
     fixe passerait dessous. Fallback 3.5rem avant la première mesure. */
  top: var(--navbar-h, 3.5rem);
  z-index: 5;
  background: var(--bs-body-bg);
  backdrop-filter: saturate(140%);
  border-bottom: 1px solid rgba(252, 76, 2, 0.22);
  box-shadow: 0 6px 14px -10px rgba(0, 0, 0, 0.18);
}

/* ── Contrôles du header : responsive ──────────────────────────────────────
   Desktop : les groupes de contrôles s'insèrent inline dans la barre (display:
   contents → ils héritent du flex/gap du parent), le bouton « réglages » est masqué.
   Mobile  : la barre ne garde que titre + réglages + cacher ; les contrôles passent
   dans un menu déroulant flottant (overlay) ouvert par le bouton réglages, pour ne
   plus occuper la moitié de l'écran. */
.chart-controls-wrap { position: relative; }
.chart-controls { display: contents; }
.chart-controls-toggle { display: none; }

/* Bouton réglages / menu contrôles : basé sur (max-height + coarse pointer) en plus
   du (max-width) pour rester replié en paysage sur téléphone — la largeur y dépasse
   767px, mais la hauteur reste celle, réduite, d'un téléphone (contrairement à une
   tablette, qui garde un pointer coarse mais une hauteur bien supérieure même en
   paysage). */
@media (max-width: 767px), (max-height: 500px) and (orientation: landscape) and (pointer: coarse) {
  .chart-controls-toggle { display: inline-flex; }
  .chart-controls { display: none; }
  .chart-controls.chart-controls-open {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.6rem;
    position: absolute;
    top: calc(100% + 0.4rem);
    right: 0;
    z-index: 30;
    width: min(20rem, 88vw);
    max-height: 70vh;
    overflow-y: auto;
    padding: 0.75rem;
    background: var(--bs-body-bg);
    border: 1px solid var(--bs-border-color-translucent);
    border-radius: 0.6rem;
    box-shadow: 0 12px 30px -10px rgba(0, 0, 0, 0.4);
  }
  /* Dans le menu, chaque groupe occupe toute la largeur et reste lisible. */
  .chart-controls.chart-controls-open .control-group {
    width: 100%;
    flex-wrap: wrap;
  }
  .chart-controls.chart-controls-open .preset-select { max-width: none; flex: 1; }
}

@media (max-width: 767px) {
  /* Le header (donc les statistiques) reste sticky pendant le défilement des
     graphiques ; les contrôles étant repliés dans le menu, sa hauteur reste contenue. */
  /* Graphiques plus courts sur téléphone pour en voir davantage à l'écran. */
  .chart-canvas-wrap { height: 170px; }
}

.range-chips { font-size: 0.85rem; }
.range-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  background: rgba(108, 117, 125, 0.1);
  color: #495057;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.range-chip strong {
  font-weight: 600;
  color: var(--bs-body-color);
}
.range-chip-success {
  background: rgba(25, 135, 84, 0.12);
  color: #198754;
}
.range-chip-success strong { color: #146c43; }
.range-chip-danger {
  background: rgba(220, 53, 69, 0.12);
  color: #b02a37;
}
.range-chip-danger strong { color: var(--bs-danger-text-emphasis); }

.preset-select {
  width: auto;
  max-width: 220px;
  min-width: 140px;
}

.control-group {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.25rem 0.55rem 0.25rem 0.6rem;
  background: rgba(0, 0, 0, 0.02);
  border: 1px solid var(--bs-border-color-translucent);
  border-radius: 0.5rem;
  position: relative;
}
.range-chip-group {
  flex-wrap: wrap;
  padding: 0.2rem 0.35rem;
}
.control-group-label {
  font-size: 0.65rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--bs-secondary-color);
  user-select: none;
  padding-right: 0.15rem;
  border-right: 1px solid var(--bs-border-color-translucent);
  margin-right: 0.25rem;
  line-height: 1.6;
}

.range-chip-stream {
  position: relative;
  font-weight: 500;
  cursor: help;
}
.range-chip-stream strong { color: inherit; }
.range-chip-tag {
  font-size: 0.7em;
  font-weight: 600;
  letter-spacing: 0.03em;
  opacity: 0.7;
}
.chip-info-hint {
  font-size: 0.65em;
  opacity: 0.55;
  margin-left: 0.1rem;
  transition: opacity 0.15s ease;
}
.range-chip-stream:hover .chip-info-hint,
.range-chip-stream:focus-within .chip-info-hint {
  opacity: 1;
}

/* Hover popover anchored under each stream-mean chip. Reuses chart-tooltip's
   children (title/row/name/value) so the look matches the chart hover panel. */
.chip-popover {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 50;
  display: none;
  background: rgba(33, 37, 41, 0.94);
  color: #fff;
  padding: 0.5rem 0.7rem;
  border-radius: 0.5rem;
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  box-shadow: 0 8px 24px -8px rgba(0, 0, 0, 0.45);
  pointer-events: none;
}
.range-chip-stream:hover .chip-popover,
.range-chip-stream:focus-within .chip-popover {
  display: block;
}
.chart-tooltip-icon {
  width: 14px;
  text-align: center;
  flex-shrink: 0;
  opacity: 0.85;
}

/* Legend pills above each chart group. */
.legend-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.05rem 0.45rem;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.03);
  border: 1px solid var(--bs-border-color-translucent);
  color: #495057;
  font-size: 0.72rem;
  cursor: pointer;
  transition: background 0.12s, opacity 0.12s, color 0.12s;
  user-select: none;
  line-height: 1.5;
}
.legend-pill:hover { background: rgba(0, 0, 0, 0.07); }
.legend-pill.hidden {
  opacity: 0.45;
  text-decoration: line-through;
}
.legend-icon {
  font-size: 0.85rem;
  line-height: 1;
  flex-shrink: 0;
}
.legend-pill.hidden .legend-icon { color: var(--bs-secondary-color) !important; }
.legend-pill-static {
  cursor: default;
  background: rgba(0, 0, 0, 0.02);
  border-style: dashed;
}
.legend-pill-static:hover { background: rgba(0, 0, 0, 0.02); }
/* Pastille « colorier par zone de puissance », sous le graphique de puissance. */
.zone-toggle-row {
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-top: 0.4rem;
}
.zone-toggle-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  padding: 0.15rem 0.65rem;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.03);
  border: 1px solid var(--bs-border-color-translucent);
  color: #495057;
  font-size: 0.72rem;
  cursor: pointer;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
  user-select: none;
  line-height: 1.5;
  white-space: nowrap;
}
.zone-toggle-pill:hover { background: rgba(0, 0, 0, 0.07); }
.zone-toggle-pill.active {
  background: rgba(253, 126, 20, 0.15);
  border-color: rgba(253, 126, 20, 0.45);
  color: #b85c00;
}
.zone-toggle-pill.active i { color: #fd7e14; }
/* Variante fréquence cardiaque (mêmes pastilles, teinte rouge de la courbe FC plutôt
   que l'orange de la puissance). */
.zone-toggle-pill-hr.active {
  background: rgba(220, 53, 69, 0.12);
  border-color: rgba(220, 53, 69, 0.4);
  color: #a3202c;
}
.zone-toggle-pill-hr.active i { color: #dc3545; }
.best-effort-label {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.72rem;
  color: var(--bs-secondary-color);
}
/* Libellé complet sur grand écran ; réduit à « Zone » sur téléphone (icône + zone
   côte à côte, cf. .chart-canvas-wrap { height: 170px } juste en dessous) pour que
   les deux pastilles tiennent côte à côte sans passer à la ligne. */
.zone-pill-label-short { display: none; }
@media (max-width: 767px) {
  .zone-pill-label-full { display: none; }
  .zone-pill-label-short { display: inline; }
  .zone-toggle-pill { padding: 0.15rem 0.5rem; }
}
/* Unité rappelée dans la pastille de légende, à la place du titre d'axe Y. */
.legend-unit {
  font-weight: 400;
  opacity: 0.6;
}
/* Rappel de l'axe X (à la place du titre d'axe X), discret et non interactif. */
.axis-x-hint {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.72rem;
  color: var(--bs-secondary-color);
  user-select: none;
  padding-left: 0.15rem;
}

/* Layout / drag-reorder. */
.chart-layout { position: relative; }
.chart-group {
  border-radius: 0.5rem;
  padding: 0.5rem;
  border: 1px solid transparent;
  position: relative;
  transition: outline 0.12s, background-color 0.12s, opacity 0.12s, box-shadow 0.12s;
}
.chart-group.dragging { opacity: 0.45; }
.chart-group.merge-target {
  outline: 3px solid rgba(13, 110, 253, 0.45);
  outline-offset: -3px;
  box-shadow: 0 0 0 4px rgba(13, 110, 253, 0.08);
}
.chart-group-zones {
  position: absolute;
  inset: 0;
  display: flex;
  pointer-events: none;
  z-index: 4;
  border-radius: 0.5rem;
  overflow: hidden;
}
.chart-zone {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 0.95rem;
  letter-spacing: 0.02em;
  transition: background 0.12s, color 0.12s;
  text-shadow: 0 1px 2px rgba(255, 255, 255, 0.8);
}
.chart-zone-merge {
  background: linear-gradient(to right, rgba(13, 110, 253, 0.22), rgba(13, 110, 253, 0.06));
  color: #0a58ca;
  border-right: 2px dashed var(--bs-border-color-translucent);
}
.chart-zone-copy {
  background: linear-gradient(to left, rgba(25, 135, 84, 0.22), rgba(25, 135, 84, 0.06));
  color: #146c43;
}
.chart-zone.active {
  color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
}
.chart-zone-merge.active {
  background: linear-gradient(to right, rgba(13, 110, 253, 0.65), rgba(13, 110, 253, 0.35));
}
.chart-zone-copy.active {
  background: linear-gradient(to left, rgba(25, 135, 84, 0.65), rgba(25, 135, 84, 0.35));
}
.chart-zone span {
  background: rgba(var(--bs-body-bg-rgb), 0.85);
  padding: 0.4rem 0.9rem;
  border-radius: 999px;
  box-shadow: 0 4px 12px -4px rgba(0, 0, 0, 0.3);
  white-space: nowrap;
}
.chart-zone.active span {
  background: rgba(0, 0, 0, 0.25);
  color: #fff;
}
.chart-group-header {
  cursor: grab;
  padding: 0.35rem 0.5rem;
  margin-bottom: 0.4rem;
  border-radius: 0.4rem;
  background: rgba(108, 117, 125, 0.04);
  border: 1px solid var(--bs-border-color-translucent);
  transition: background-color 0.12s, border-color 0.12s;
  user-select: none;
  /* Le header est une poignée de drag (réordonnancement) : on neutralise le
     défilement/zoom tactile dessus pour que le drag fonctionne au doigt. */
  touch-action: none;
}
.chart-group-header:hover {
  background: rgba(252, 76, 2, 0.06);
  border-color: rgba(252, 76, 2, 0.25);
}
.chart-group.dragging .chart-group-header { cursor: grabbing; }
.drag-handle {
  color: var(--bs-secondary-color);
  font-size: 0.95rem;
  pointer-events: none;
}
.chart-group-header:hover .drag-handle { color: #fc4c02; }
.chart-drop-slot {
  height: 6px;
  margin: 0;
  border-radius: 4px;
  background: transparent;
  transition: background-color 0.12s, height 0.12s, margin 0.12s, box-shadow 0.12s;
  position: relative;
}
.chart-drop-slot.hinting {
  height: 24px;
  margin: 6px 0;
  background: repeating-linear-gradient(
    45deg,
    rgba(108, 117, 125, 0.14),
    rgba(108, 117, 125, 0.14) 6px,
    rgba(108, 117, 125, 0.05) 6px,
    rgba(108, 117, 125, 0.05) 12px
  );
  border: 1px dashed rgba(108, 117, 125, 0.4);
}
.chart-drop-slot.hinting::before {
  content: "↕";
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: rgba(108, 117, 125, 0.6);
  font-size: 0.95rem;
  pointer-events: none;
}
.chart-drop-slot.active {
  background: rgba(13, 110, 253, 0.35);
  border-color: #0d6efd;
  box-shadow: 0 0 0 2px rgba(13, 110, 253, 0.25);
  height: 28px;
  margin: 6px 0;
}
.chart-drop-slot.active::before {
  color: #0d6efd;
  font-weight: bold;
}

.chart-group.picked {
  outline: 3px solid rgba(252, 76, 2, 0.6);
  outline-offset: -3px;
  background: rgba(252, 76, 2, 0.04);
}
/* En mode tactile l'en-tête n'est plus une poignée de glisser : il rend la main au
   défilement natif (sinon poser le doigt dessus bloquerait le scroll de la page). */
.chart-layout.touch-picking .chart-group-header { touch-action: auto; }
.pick-handle {
  padding: 0.15rem 0.45rem;
  line-height: 1.2;
}
.chart-pick-banner {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.4rem 0.6rem;
  border-radius: 0.4rem;
  background: #fc4c02;
  color: #fff;
  font-size: 0.875rem;
}
.chart-pick-slot {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  width: 100%;
  min-height: 44px;
  margin: 6px 0;
  border-radius: 0.4rem;
  border: 2px dashed rgba(13, 110, 253, 0.55);
  background: rgba(13, 110, 253, 0.08);
  color: #0a58ca;
  font-weight: 600;
  font-size: 0.9rem;
}
.chart-pick-slot:active { background: rgba(13, 110, 253, 0.25); }
/* Les zones fusionner/copier deviennent des boutons à toucher, et non plus un simple
   retour visuel sous un doigt qui glisse. */
.chart-group-zones-pick { pointer-events: auto; }
.chart-group-zones-pick .chart-zone {
  border: 0;
  padding: 0;
  cursor: pointer;
}
.chart-group-zones-pick .chart-zone-merge { border-right: 2px dashed var(--bs-border-color-translucent); }
.chart-group-zones-pick .chart-zone:active span {
  background: rgba(0, 0, 0, 0.25);
  color: #fff;
}

.chart-canvas-wrap {
  position: relative;
  height: 240px;
  width: 100%;
}
.chart-canvas-wrap canvas {
  cursor: crosshair;
  touch-action: pan-y;
}
.zoom-pan-track {
  position: relative;
  height: 18px;
  margin: 4px 0 2px;
  border-radius: 999px;
  background: rgba(108, 117, 125, 0.12);
  cursor: grab;
  /* Le geste doit rester dans la piste (déplacer la fenêtre), pas déclencher le
     défilement natif de la page. */
  touch-action: none;
}
.zoom-pan-track:active { cursor: grabbing; }
.zoom-pan-thumb {
  position: absolute;
  top: 2px;
  bottom: 2px;
  border-radius: 999px;
  background: rgba(252, 76, 2, 0.55);
  pointer-events: none;
}
</style>

<style>
/* The Chart.js external-tooltip DOM is created via document.createElement
   (and Map's hover tooltip too), so these classes must be global. */
.chart-tooltip {
  position: absolute;
  pointer-events: none;
  background: rgba(33, 37, 41, 0.94);
  color: #fff;
  padding: 0.5rem 0.7rem;
  border-radius: 0.5rem;
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
  z-index: 30;
  white-space: nowrap;
  transition: opacity 0.1s ease;
  opacity: 0;
  box-shadow: 0 8px 24px -8px rgba(0, 0, 0, 0.45);
  max-width: 360px;
  left: 0;
  top: 0;
}
.chart-tooltip-title {
  margin-bottom: 0.35rem;
  padding-bottom: 0.3rem;
  border-bottom: 1px solid rgba(255, 255, 255, 0.18);
}
.chart-tooltip-title-main {
  font-weight: 600;
  font-size: 0.85rem;
}
.chart-tooltip-title-sub {
  font-weight: 400;
  font-size: 0.72rem;
  color: rgba(255, 255, 255, 0.7);
  margin-top: 0.1rem;
}
.chart-tooltip-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  line-height: 1.65;
}
.watts-stats-grid {
  display: grid;
  grid-template-columns: auto auto auto auto;
  align-items: center;
  column-gap: 0.45rem;
  line-height: 1.65;
}
.watts-stats-head {
  font-size: 0.68rem;
  color: rgba(255, 255, 255, 0.6);
  text-align: right;
}
.watts-stats-value {
  font-weight: 600;
  text-align: right;
  padding-left: 0.55rem;
  white-space: nowrap;
}
.chart-tooltip-swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex-shrink: 0;
}
.chart-tooltip-name {
  color: rgba(255, 255, 255, 0.78);
  margin-right: 0.4rem;
}
.chart-tooltip-value {
  margin-left: auto;
  font-weight: 600;
  padding-left: 0.55rem;
}
.chart-tooltip-zone {
  margin-left: 0.4rem;
  padding: 0.05rem 0.35rem;
  border-radius: 3px;
  font-size: 0.65rem;
  font-weight: 700;
  color: #fff;
  flex-shrink: 0;
}
.chart-tooltip-divider {
  margin: 0.35rem 0;
  border-top: 1px dashed rgba(255, 255, 255, 0.22);
}
.chart-tooltip-section-secondary {
  opacity: 0.78;
  font-size: 0.95em;
}

/* Inline variant: anchored as an overlay in the top-right corner of the
   canvas wrap. Sits above the chart without stealing pointer events. */
.chart-tooltip-slot {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 5;
  pointer-events: none;
  max-width: 60%;
}
.chart-tooltip-slot.chart-tooltip-slot-left {
  right: auto;
  left: 6px;
}
.chart-tooltip-inline {
  position: static;
  transform: none;
  opacity: 1;
  white-space: normal;
  font-size: 0.72rem;
}
.chart-tooltip-hidden {
  display: none;
}
</style>
