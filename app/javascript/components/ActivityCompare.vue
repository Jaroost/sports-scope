<script setup lang="ts">
import { themeChart } from '../chartTheme'
import { drawSelectionGrip } from '../chartSelectionGrip'
// Comparaison de deux sorties qui suivent le même chemin. Le serveur
// (`ActivityComparison`) aligne les tracés sur leur portion commune et renvoie les séries
// déjà rééchantillonnées sur la distance de A : ce composant ne fait que les dessiner.
//
// A est la référence. L'écart de temps vaut « temps de B − temps de A » au même point du
// chemin : au-dessus de zéro, B est en retard.
import { ref, reactive, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { t } from '../i18n'
import { formatChrono, formatPace, paceMinPerKm, isRun, formatKm, formatHMS, chartDefs } from '../activityHelpers'
import { mapStyleFor } from '../mapStyles'
import { ActivityMapState } from '../pageState'
import { weatherLabel, windCardinal, type Weather } from '../weatherHelpers'
import MapStyleDropdown from './MapStyleDropdown.vue'

interface Side {
  source: string; id: string; name: string; type: string | null; started_at: string | null
  distance_m: number | null; moving_time_s: number | null; elapsed_time_s: number | null
  elevation_gain_m: number | null; average_speed: number | null; average_heartrate: number | null
  average_watts: number | null; average_cadence: number | null; normalized_power: number | null; ftp: number | null; weight_kg: number | null
  device: string | null; gear: string | null; start_latlng: [number, number] | null
  max_heartrate: number | null; max_watts: number | null; max_cadence: number | null
}
interface Stats {
  duration_s: number; average_speed: number | null; elevation_gain_m: number | null
  average_heartrate: number | null; average_watts: number | null; average_cadence: number | null
  max_heartrate: number | null; max_watts: number | null; max_cadence: number | null
}
interface CommonSide {
  time_s: number[]
  altitude: (number | null)[] | null; speed: (number | null)[] | null
  heartrate: (number | null)[] | null; power: (number | null)[] | null
  cadence: (number | null)[] | null; stats: Stats
  // [lng, lat] à chaque point de `x` : même point du chemin que les graphiques.
  pos?: ([number, number] | null)[] | null
}
interface Stretch { index: number; distance_m: number; a_time_s: number | null; b_time_s: number | null }
interface Comparison {
  stretches: Stretch[]; stretch: number
  a: Side; b: Side; a_full_track: [number, number][]; b_full_track: [number, number][]
  common: null | {
    distance_m: number; distance_b_m: number; x: number[]; delta_s: (number | null)[]
    a: CommonSide; b: CommonSide; a_track: [number, number][]; b_track: [number, number][]
  }
}

const props = defineProps({
  a: { type: String, required: true }, // "strava:123" | "imported:45"
  b: { type: String, required: true },
})

// A et B gardent deux teintes fixes ; chaque courbe reprend en plus la couleur de son canal
// (celle de l'analyse de base) sur ses graduations, pour qu'on lise les deux pages pareil.
const COLOR_A = '#0d6efd'
const COLOR_B = '#fc4c02'
const CHANNEL_DEF: Record<string, (typeof chartDefs)[number] | undefined> = {
  altitude: chartDefs.find((d) => d.key === 'altitude'),
  speed: chartDefs.find((d) => d.key === 'velocity_smooth'),
  heartrate: chartDefs.find((d) => d.key === 'heartrate'),
  power: chartDefs.find((d) => d.key === 'watts'),
  power_wkg: chartDefs.find((d) => d.key === 'watts'),
  cadence: chartDefs.find((d) => d.key === 'cadence'),
}
const CHANNEL_ICON: Record<string, string> = {
  altitude: 'fa-mountain', speed: 'fa-gauge-high', heartrate: 'fa-heart-pulse', power: 'fa-bolt', power_wkg: 'fa-weight-scale', cadence: 'fa-rotate',
}

// Fond de carte : même réglage mémorisé que la carte d'une activité.
const mapState = reactive(new ActivityMapState())
mapState.load()
function setMapStyle(id: string) {
  if (id === mapState.mapStyleId) return
  mapState.mapStyleId = id
  mapState.save()
  if (!mapInstance) return
  // `diff: false` : repart d'un style vierge, les couches sont reposées ensuite.
  mapInstance.setStyle(mapStyleFor(id), { diff: false })
  if (data.value) mapInstance.once('style.load', () => { addTrackLayers(data.value!); applyMapScope(false) })
}

// Axe X des graphiques : distance du tronçon commun, ou temps écoulé depuis son début.
// En mode temps, chaque sortie suit SON propre chrono — c'est ce qui montre qui est où à
// la minute N (les deux courbes se décalent là où l'une est plus lente).
type XAxis = 'distance' | 'time'
const XAXIS_KEY = 'sportsScope.compareXAxis'
function loadXAxis(): XAxis {
  try { return localStorage.getItem(XAXIS_KEY) === 'time' ? 'time' : 'distance' } catch { return 'distance' }
}
const xAxis = ref<XAxis>(loadXAxis())
function setXAxis(v: XAxis) {
  if (xAxis.value === v) return
  xAxis.value = v
  try { localStorage.setItem(XAXIS_KEY, v) } catch { /* stockage indisponible : sans conséquence */ }
  destroyCharts()
  renderCharts()
}

// Affichage des courbes par canal : A et B superposées, ou l'écart B − A au même point
// du chemin (comme la courbe d'écart de temps). Réglage d'appareil, comme l'axe X.
type ChartView = 'overlay' | 'diff'
const VIEW_KEY = 'sportsScope.compareChartView'
function loadChartView(): ChartView {
  try { return localStorage.getItem(VIEW_KEY) === 'diff' ? 'diff' : 'overlay' } catch { return 'overlay' }
}
const chartView = ref<ChartView>(loadChartView())
function setChartView(v: ChartView) {
  if (chartView.value === v) return
  chartView.value = v
  try { localStorage.setItem(VIEW_KEY, v) } catch { /* stockage indisponible : sans conséquence */ }
  destroyCharts()
  renderCharts()
}

// Étendue de la carte : le tronçon commun (aligné avec les graphiques) ou les deux sorties
// en entier. Sans tronçon commun, il n'y a que les sorties entières à montrer.
type MapScope = 'common' | 'full'
const mapScope = ref<MapScope>('common')
function setMapScope(v: MapScope) {
  if (mapScope.value === v) return
  mapScope.value = v
  applyMapScope(true)
}

// Carte épinglée : collée sous la navbar pendant qu'on fait défiler les graphiques, pour
// suivre les repères A / B au survol. Réglage d'appareil, comme l'axe X.
const PIN_KEY = 'sportsScope.compareMapPinned'
function loadPinned(): boolean {
  try { return localStorage.getItem(PIN_KEY) === '1' } catch { return false }
}
const mapPinned = ref(loadPinned())
function togglePinned() {
  mapPinned.value = !mapPinned.value
  try { localStorage.setItem(PIN_KEY, mapPinned.value ? '1' : '0') } catch { /* stockage indisponible */ }
}
// Carte épinglée : l'en-tête des courbes (réglages, zoom) se colle juste dessous, à une
// hauteur qui suit celle de la carte (variable selon l'écran, et l'en-tête peut passer
// sur deux lignes).
const mapCardEl = ref<HTMLElement | null>(null)
const mapCardH = ref(0)
let mapCardObserver: ResizeObserver | null = null
watch(mapCardEl, (el) => {
  mapCardObserver?.disconnect()
  mapCardObserver = null
  if (!el || typeof ResizeObserver === 'undefined') return
  mapCardObserver = new ResizeObserver(() => { mapCardH.value = el.getBoundingClientRect().height })
  mapCardObserver.observe(el)
})
onBeforeUnmount(() => mapCardObserver?.disconnect())
const chartsHeaderStyle = computed(() => (mapPinned.value ? { top: `calc(var(--navbar-h, 4rem) + ${mapCardH.value}px)` } : undefined))

// Tronçon commun comparé : 0 = le plus long. Quand les deux sorties partagent plusieurs
// chemins (pas au même moment de la sortie), on choisit lequel regarder.
const stretch = ref(0)
function pickStretch(i: number) {
  if (i === stretch.value) return
  stretch.value = i
  load(true)
}
function kmText(m: number): string { return `${(m / 1000).toFixed(1)} km` }
// Sortie la plus rapide sur un tronçon : mêmes couleurs que l'écart de temps (vert si B
// est devant, rouge si B est en retard), bleu à égalité.
function stretchResult(st: Stretch): { variant: string; label: string } {
  if (st.a_time_s == null || st.b_time_s == null) return { variant: 'secondary', label: '' }
  const gap = st.b_time_s - st.a_time_s
  if (Math.abs(gap) < 1) return { variant: 'primary', label: t('compare.stretch_equal') }
  return gap < 0
    ? { variant: 'success', label: t('compare.stretch_faster', { side: labelB }) }
    : { variant: 'danger', label: t('compare.stretch_faster', { side: labelA }) }
}

const refA = ref(props.a)
const refB = ref(props.b)
const loading = ref(true)
const error = ref(false)
const data = ref<Comparison | null>(null)

const run = computed(() => !!data.value && isRun({ type: data.value.a.type, sport_type: data.value.a.type }))
const lang = (typeof document !== 'undefined' && document.documentElement.lang) || undefined

function dateOf(s: Side): string {
  return s.started_at ? new Date(s.started_at).toLocaleDateString(lang, { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
// Infobulle d'un repère A / B : nom de la sortie et date.
function sideTitle(s: Side | undefined): string {
  return s ? [s.name, dateOf(s)].filter(Boolean).join(' — ') : ''
}
// Libellé court d'une sortie dans les phrases (« A », « B ») — le nom complet est dans l'en-tête.
const labelA = 'A'
const labelB = 'B'

// Rechargement en cours : le zoom remis à zéro ne doit pas redessiner les anciens graphiques.
let reloading = false
async function load(keepPage = false) {
  reloading = true
  if (!keepPage) loading.value = true
  error.value = false
  destroyAll()
  selection.value = null
  zoom.value = null
  try {
    const res = await fetch(`/api/activity_comparison?a=${encodeURIComponent(refA.value)}&b=${encodeURIComponent(refB.value)}&stretch=${stretch.value}`,
      { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(String(res.status))
    data.value = await res.json()
  } catch {
    error.value = true
    data.value = null
  } finally {
    loading.value = false
  }
  await nextTick()
  reloading = false
  if (data.value) {
    mapScope.value = data.value.common ? 'common' : 'full'
    loadWeather()
    await nextTick()
    if (data.value.common) renderCharts()
    renderMap()
  }
}

function swap() {
  [refA.value, refB.value] = [refB.value, refA.value]
  stretch.value = 0
  const url = new URL(window.location.href)
  url.searchParams.set('a', refA.value)
  url.searchParams.set('b', refB.value)
  window.history.replaceState(null, '', url)
  // Recharge sans démonter la page (`keepPage`) : le spinner pleine page ferait tomber la
  // hauteur du document et renverrait en haut. On restitue aussi le défilement par sécurité,
  // la hauteur pouvant varier un instant (graphiques recréés).
  const y = window.scrollY
  load(true).then(() => nextTick(() => window.scrollTo({ top: y })))
}

// ── Écart final ────────────────────────────────────────────────────────────
const finalGap = computed(() => {
  const d = view.value?.delta_s
  if (!d) return null
  const sel = selection.value
  if (sel) {
    // Sur une sélection : écart gagné ou perdu entre ses deux bornes.
    const lo = d[sel.from], hi = d[sel.to]
    return lo != null && hi != null ? hi - lo : null
  }
  // Zoomé : écart cumulé depuis le début de la portion (recalé à zéro comme la courbe).
  const lo = zoom.value?.from ?? 0
  const hi = zoom.value?.to ?? d.length - 1
  const base = zoom.value ? deltaBase(d, lo) : 0
  if (base == null) return null
  for (let i = hi; i >= lo; i--) if (d[i] != null) return (d[i] as number) - base
  return null
})
const finalGapText = computed(() => {
  const g = finalGap.value
  if (g == null) return ''
  if (Math.abs(g) < 1) return t('compare.final_gap_equal')
  const key = g > 0 ? 'compare.final_gap_slower' : 'compare.final_gap_faster'
  return t(key, { a: labelA, b: labelB, time: formatChrono(Math.abs(g)) })
})

const finalGapStyle = computed(() => {
  const g = finalGap.value
  if (g == null || Math.abs(g) < 1) return undefined
  const c = g > 0 ? BAD : GOOD
  return { background: `${c}1f`, color: c }
})

// ── Tableau de chiffres ────────────────────────────────────────────────────
// `better` : sens dans lequel B fait mieux que A (null = écart neutre, ni bon ni mauvais :
// distance, dénivelé, puissance, cadence — plus n'est pas mieux).
interface Row { label: string; a: string; b: string; diff: string; better?: 'lower' | 'higher' | null; delta?: number | null }
const GOOD = '#198754'
const BAD = '#dc3545'
function diffColor(r: Row): string | undefined {
  if (!r.diff || !r.better || r.delta == null || r.delta === 0) return undefined
  return (r.better === 'lower') === (r.delta < 0) ? GOOD : BAD
}

function speedText(mps: number | null | undefined): string {
  if (!mps) return '–'
  return run.value ? `${formatPace(paceMinPerKm(mps))} /km` : `${(mps * 3.6).toFixed(1)} km/h`
}
function diffNum(a: number | null | undefined, b: number | null | undefined, digits = 0, unit = ''): string {
  if (a == null || b == null) return ''
  const d = b - a
  if (Math.abs(d) < 0.5 * 10 ** -digits) return ''
  return `${d > 0 ? '+' : '−'}${Math.abs(d).toFixed(digits)}${unit}`
}
function diffTime(a: number | null | undefined, b: number | null | undefined): string {
  if (a == null || b == null) return ''
  const d = b - a
  if (Math.abs(d) < 1) return ''
  return `${d > 0 ? '+' : '−'}${formatChrono(Math.abs(d))}`
}
function diffSpeed(a: number | null | undefined, b: number | null | undefined): string {
  if (!a || !b) return ''
  if (run.value) {
    const d = paceMinPerKm(b) - paceMinPerKm(a)
    return Math.abs(d) < 1 / 120 ? '' : `${d > 0 ? '+' : '−'}${formatPace(Math.abs(d))}`
  }
  return diffNum(a * 3.6, b * 3.6, 1)
}
function num(v: number | null | undefined, digits = 0, unit = ''): string {
  return v == null ? '–' : `${v.toFixed(digits)}${unit}`
}

// Watts par kilo, avec le poids connu à la date de chaque sortie (pesées des préférences athlète).
function wkg(watts: number | null | undefined, weight: number | null | undefined): number | null {
  return watts != null && weight && weight > 0 ? watts / weight : null
}
function wkgRow(label: string, wa: number | null | undefined, wb: number | null | undefined, weightA: number | null | undefined, weightB: number | null | undefined): Row {
  const x = wkg(wa, weightA), y = wkg(wb, weightB)
  return { label, a: num(x, 2, ' W/kg'), b: num(y, 2, ' W/kg'), diff: diffNum(x, y, 2, ' W/kg'), better: 'higher', delta: (y ?? 0) - (x ?? 0) }
}

// ── Météo au départ de chaque sortie (best-effort, même proxy que le détail d'activité).
const weatherA = ref<Weather | null>(null)
const weatherB = ref<Weather | null>(null)
async function fetchWeatherFor(side: Side): Promise<Weather | null> {
  const ll = side.start_latlng
  if (!Array.isArray(ll) || ll.length !== 2 || !side.started_at) return null
  const [lat, lng] = ll
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null
  try {
    const res = await fetch(`/api/weather?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}&at=${encodeURIComponent(side.started_at)}`,
      { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    if (res.status === 204 || !res.ok) return null
    return (await res.json()).weather || null
  } catch {
    return null
  }
}
function loadWeather() {
  weatherA.value = weatherB.value = null
  const d = data.value
  if (!d) return
  fetchWeatherFor(d.a).then((w) => { if (data.value === d) weatherA.value = w })
  fetchWeatherFor(d.b).then((w) => { if (data.value === d) weatherB.value = w })
}
function windText(w: Weather | null): string {
  if (!w || w.wind_speed == null) return '–'
  const dir = windCardinal(w.wind_direction)
  return `${Math.round(w.wind_speed)} km/h${dir ? ` ${dir}` : ''}`
}
const weatherRows = computed(() => {
  const a = weatherA.value, b = weatherB.value
  if (!a && !b) return []
  const temp = (w: Weather | null) => (w?.temperature != null ? `${w.temperature.toFixed(1)} °C` : '–')
  return [
    { label: t('compare.weather'), a: a ? weatherLabel(a.weather_code) || '–' : '–', b: b ? weatherLabel(b.weather_code) || '–' : '–', diff: '' },
    { label: t('compare.temperature'), a: temp(a), b: temp(b), diff: diffNum(a?.temperature, b?.temperature, 1, ' °C') },
    { label: t('compare.wind'), a: windText(a), b: windText(b), diff: diffNum(a?.wind_speed, b?.wind_speed, 0, ' km/h') },
  ].filter((r) => r.a !== '–' || r.b !== '–')
})

// ── Dates : les deux sorties et l'écart entre elles, dit à la main (« 3 semaines plus tard »).
function fullDate(side: Side): string {
  return side.started_at
    ? new Date(side.started_at).toLocaleString(lang, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '–'
}
function humanSpan(days: number): string {
  const fmt = (n: number, unit: string) =>
    new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'long' }).format(n)
  if (days < 14) return fmt(Math.max(1, Math.round(days)), 'day')
  if (days < 60) return fmt(Math.round(days / 7), 'week')
  if (days < 730) return fmt(Math.round(days / 30.44), 'month')
  return fmt(Math.round(days / 365.25), 'year')
}
const dateRow = computed(() => {
  const d = data.value
  if (!d) return null
  const ta = d.a.started_at ? Date.parse(d.a.started_at) : NaN
  const tb = d.b.started_at ? Date.parse(d.b.started_at) : NaN
  let gap = ''
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    const days = Math.abs(tb - ta) / 86_400_000
    if (days < 1) gap = t('compare.date_same_day')
    else gap = t(tb > ta ? 'compare.date_later' : 'compare.date_earlier', { span: humanSpan(days) })
  }
  return { label: t('compare.date'), a: fullDate(d.a), b: fullDate(d.b), gap }
})

// Maxima (FC, puissance, cadence) : mêmes champs sur la portion commune et la sortie
// entière. Écart neutre — un pic plus haut n'est ni mieux ni moins bien.
function maxRows(a: { max_heartrate: number | null; max_watts: number | null; max_cadence: number | null },
                 b: { max_heartrate: number | null; max_watts: number | null; max_cadence: number | null }): Row[] {
  return [
    { label: t('compare.stat.max_power'), a: num(a.max_watts, 0, ' W'), b: num(b.max_watts, 0, ' W'), diff: diffNum(a.max_watts, b.max_watts, 0, ' W'), better: 'higher', delta: (b.max_watts ?? 0) - (a.max_watts ?? 0) },
    { label: t('compare.stat.max_heartrate'), a: num(a.max_heartrate, 0, ' bpm'), b: num(b.max_heartrate, 0, ' bpm'), diff: diffNum(a.max_heartrate, b.max_heartrate, 0), better: 'lower', delta: (b.max_heartrate ?? 0) - (a.max_heartrate ?? 0) },
    { label: t('compare.stat.max_cadence'), a: num(a.max_cadence, 0), b: num(b.max_cadence, 0), diff: diffNum(a.max_cadence, b.max_cadence, 0), better: 'higher', delta: (b.max_cadence ?? 0) - (a.max_cadence ?? 0) },
  ]
}

// ── Sélection d'une portion du tronçon (glisser sur un graphique) ──────────
// Bornes = indices dans les séries rééchantillonnées (`common.x`). Les chiffres de la
// portion sont recalculés ici à partir de ces mêmes séries.
const selection = ref<{ from: number; to: number } | null>(null)

// Zoom : les graphiques ne montrent plus que cette portion (mêmes indices que la sélection),
// recalée à zéro — distance, chrono de chaque sortie et écart cumulé repartent de son début.
// Les indices restent ceux des séries complètes : survol, sélection et repères de carte
// fonctionnent sans conversion.
const zoom = ref<{ from: number; to: number } | null>(null)
function zoomToSelection() {
  if (!selection.value) return
  zoom.value = { ...selection.value }
  selection.value = null
}
function resetZoom() { zoom.value = null }
watch(zoom, () => {
  if (reloading) return
  destroyCharts()
  renderCharts()
  updateSelectionMap()
  fitMapToZoom()
})
// Premier écart connu à partir de `from` : la référence du recalage à zéro.
function deltaBase(d: (number | null)[], from: number): number | null {
  for (let i = from; i < d.length; i++) if (d[i] != null) return d[i] as number
  return null
}

// ── Recalage de B sur la portion zoomée ───────────────────────────────────
// Le serveur place B sur A proportionnellement à la longueur de TOUT le tronçon commun :
// juste aux deux bouts, dérivant au milieu (GPS, bornes de cellules). Zoomé, on recale
// B géographiquement : le point de B le plus proche de A au début de la portion, idem à la
// fin, puis proportionnel entre les deux. Les séries de B sont réinterpolées à ces indices
// fractionnaires — graphiques, écart, chiffres et repères de carte en profitent tous.
const RECALAGE_MAX_M = 150
function nearestOnTrack(pos: ([number, number] | null)[], p: [number, number], guess: number, radius: number): { f: number; d: number } | null {
  const kx = Math.cos((p[1] * Math.PI) / 180) * 111320, ky = 110540
  let best: { f: number; d: number } | null = null
  const lo = Math.max(0, Math.floor(guess - radius)), hi = Math.min(pos.length - 2, Math.ceil(guess + radius))
  for (let k = lo; k <= hi; k++) {
    const p0 = pos[k], p1 = pos[k + 1]
    if (!p0 || !p1) continue
    const ax = (p0[0] - p[0]) * kx, ay = (p0[1] - p[1]) * ky
    const bx = (p1[0] - p[0]) * kx, by = (p1[1] - p[1]) * ky
    const sx = bx - ax, sy = by - ay
    const len2 = sx * sx + sy * sy
    const u = len2 > 0 ? Math.min(1, Math.max(0, -(ax * sx + ay * sy) / len2)) : 0
    const d = Math.hypot(ax + u * sx, ay + u * sy)
    if (!best || d < best.d) best = { f: k + u, d }
  }
  return best
}
function sampleAt<T extends number | null>(vals: T[], f: number): T | null {
  const k = Math.floor(f), u = f - k
  const v0 = vals[k] ?? null, v1 = vals[k + 1] ?? null
  if (v0 == null || u === 0) return u < 0.5 || v1 == null ? v0 : v1
  if (v1 == null) return u < 0.5 ? v0 : null
  return ((v0 as number) + ((v1 as number) - (v0 as number)) * u) as T
}
type CommonData = NonNullable<Comparison['common']> & { b_idx: number[] | null }
const view = computed<CommonData | null>(() => {
  const c = data.value?.common
  if (!c) return null
  const z = zoom.value
  const pa = c.a.pos, pb = c.b.pos
  if (!z || !pa?.length || !pb?.length) return { ...c, b_idx: null }
  const n = c.x.length
  const radius = Math.max(8, n * 0.15)
  const anchor = (i: number): number => {
    const p = pa[i]
    const hit = p ? nearestOnTrack(pb, p, i, radius) : null
    return hit && hit.d <= RECALAGE_MAX_M ? hit.f : i
  }
  const fb = anchor(z.from)
  let fe = anchor(z.to)
  if (fe <= fb) fe = fb + (z.to - z.from) // fin introuvable : on garde l'étendue d'origine
  fe = Math.min(fe, n - 1)
  const span = Math.max(1, z.to - z.from)
  const idx = c.x.map((_, i) => (i < z.from || i > z.to ? i : fb + ((i - z.from) / span) * (fe - fb)))
  const remap = <T extends number | null>(vals: T[] | null | undefined) => (vals ? idx.map((f) => sampleAt(vals, f)) : vals ?? null)
  const b: CommonSide = {
    ...c.b,
    time_s: remap(c.b.time_s) as number[],
    altitude: remap(c.b.altitude), speed: remap(c.b.speed), heartrate: remap(c.b.heartrate),
    power: remap(c.b.power), cadence: remap(c.b.cadence),
    pos: idx.map((f) => {
      const k = Math.floor(f), u = f - k, p0 = pb[k], p1 = pb[k + 1] ?? p0
      if (!p0 || !p1) return p0 ?? p1 ?? null
      return [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u] as [number, number]
    }),
  }
  const delta = c.x.map((_, i) => {
    const tb = b.time_s[i], ta = c.a.time_s[i]
    return tb != null && ta != null ? Math.round((tb - ta) * 10) / 10 : null
  })
  return { ...c, b, delta_s: delta, b_idx: idx }
})

// ── Course fantôme ─────────────────────────────────────────────────────────
// Les deux sorties partent ensemble au début de la portion (zoom, sinon tronçon) ; au
// survol d'un chrono, A et B sont posées là où chacune était à ce chrono : l'écart se lit
// en mètres sur la carte, au lieu d'en secondes sur la courbe d'écart.
function valueAt(vals: (number | null)[], f: number): number | null {
  const k = Math.floor(f), u = f - k
  const v0 = vals[k], v1 = vals[k + 1]
  if (v0 == null) return null
  return v1 == null || u === 0 ? v0 : v0 + (v1 - v0) * u
}
function posAt(pos: ([number, number] | null)[], f: number): [number, number] | null {
  const k = Math.floor(f), u = f - k
  const p0 = pos[k], p1 = pos[k + 1]
  if (!p0 || !p1 || u === 0) return p0 ?? null
  return [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u]
}
// Indice fractionnaire de `ts` où `elapsed` secondes se sont écoulées depuis `lo`.
// Au-delà de la fin de la portion, la sortie attend à l'arrivée (`hi`). null : chrono inconnu.
function timeIndex(ts: (number | null)[], lo: number, hi: number, elapsed: number): number | null {
  const t0 = ts[lo]
  if (t0 == null) return null
  if (elapsed <= 0) return lo
  const target = t0 + elapsed
  for (let k = lo; k < hi; k++) {
    const a = ts[k], b = ts[k + 1]
    if (a == null || b == null) continue
    if (target >= a && target <= b) return b > a ? k + (target - a) / (b - a) : k
  }
  return hi
}
// Course fantôme : A et B au même chrono depuis le départ commun de la portion, quel que
// soit l'axe. Axe en distance, le chrono est celui de A au point survolé ; axe en temps,
// c'est l'abscisse du curseur (qui peut dépasser l'arrivée de A si B est plus lent).
function ghostIndices(c: CommonData, i: number, raceT: number | null): { ia: number; ib: number | null } {
  const lo = zoom.value?.from ?? 0, hi = zoom.value?.to ?? c.x.length - 1
  const ta = c.a.time_s
  let elapsed = raceT
  if (elapsed == null) elapsed = ta[i] != null && ta[lo] != null ? (ta[i] as number) - (ta[lo] as number) : null
  if (elapsed == null) return { ia: i, ib: null }
  const ia = raceT != null ? timeIndex(ta, lo, hi, elapsed) ?? i : i
  return { ia, ib: timeIndex(c.b.time_s, lo, hi, elapsed) }
}
const raceGapM = ref<number | null>(null)
const raceGapText = computed(() => {
  const g = raceGapM.value
  if (g == null) return ''
  if (Math.abs(g) < 5) return t('compare.race_level', { a: labelA, b: labelB })
  const dist = Math.abs(g) >= 1000 ? `${(Math.abs(g) / 1000).toFixed(2)} km` : `${Math.round(Math.abs(g))} m`
  return t(g > 0 ? 'compare.race_ahead' : 'compare.race_behind', { a: labelA, b: labelB, dist })
})
// Portion dont le tableau donne les chiffres : la sélection, sinon la portion zoomée.
const statsRange = computed(() => selection.value ?? zoom.value)

function sliceStats(side: CommonSide, from: number, to: number, distance: number): Stats {
  const nums = (v: (number | null)[] | null) => (v ?? []).slice(from, to + 1).filter((x): x is number => typeof x === 'number')
  const mean = (v: number[]) => (v.length ? Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10 : null)
  const peak = (v: number[]) => (v.length ? Math.round(Math.max(...v)) : null)
  const duration = (side.time_s[to] ?? 0) - (side.time_s[from] ?? 0)
  let gain: number | null = null
  const alts = nums(side.altitude)
  if (alts.length) {
    gain = 0
    let ref: number | null = null
    for (const v of alts) {
      if (ref == null) { ref = v; continue }
      if (v - ref >= 1) { gain += v - ref; ref = v } else if (v - ref <= -1) ref = v
    }
    gain = Math.round(gain)
  }
  const hr = nums(side.heartrate), pw = nums(side.power), cd = nums(side.cadence)
  return {
    duration_s: Math.round(duration), average_speed: duration > 0 ? distance / duration : null, elevation_gain_m: gain,
    average_heartrate: mean(hr), average_watts: mean(pw), average_cadence: mean(cd),
    max_heartrate: peak(hr), max_watts: peak(pw), max_cadence: peak(cd),
  }
}

const commonView = computed(() => {
  const c = view.value!
  const sel = statsRange.value
  if (!sel) return { a: c.a.stats, b: c.b.stats, distA: c.distance_m, distB: c.distance_b_m }
  const distA = c.x[sel.to] - c.x[sel.from]
  // Les points de B sont équidistants sur sa longueur ; recalé, un indice de A tombe sur
  // un indice fractionnaire de B (`b_idx`).
  const n = c.x.length
  const distB = c.b_idx && n > 1
    ? ((c.b_idx[sel.to] - c.b_idx[sel.from]) / (n - 1)) * c.distance_b_m
    : c.distance_m > 0 ? (distA / c.distance_m) * c.distance_b_m : 0
  return { a: sliceStats(c.a, sel.from, sel.to, distA), b: sliceStats(c.b, sel.from, sel.to, distB), distA, distB }
})
const commonTitle = computed(() => {
  const km = (commonView.value.distA / 1000).toFixed(2)
  if (selection.value) return t('compare.stats_selection', { km })
  return zoom.value ? t('compare.stats_zoom', { km }) : t('compare.stats_common')
})

const commonRows = computed<Row[]>(() => {
  const c = data.value?.common
  if (!c) return []
  const a = commonView.value.a, b = commonView.value.b
  const distA = commonView.value.distA, distB = commonView.value.distB
  const sa = data.value!.a, sb = data.value!.b
  return [
    { label: t('compare.stat.distance'), a: formatKm(distA), b: formatKm(distB), diff: diffNum(distA / 1000, distB / 1000, 2, ' km'), better: 'higher' as const, delta: (distB ?? 0) - (distA ?? 0) },
    { label: t('compare.stat.duration'), a: formatChrono(a.duration_s), b: formatChrono(b.duration_s), diff: diffTime(a.duration_s, b.duration_s), better: 'lower' as const, delta: b.duration_s - a.duration_s },
    { label: t(run.value ? 'compare.stat.pace' : 'compare.stat.speed'), a: speedText(a.average_speed), b: speedText(b.average_speed), diff: diffSpeed(a.average_speed, b.average_speed), better: 'higher' as const, delta: (b.average_speed ?? 0) - (a.average_speed ?? 0) },
    { label: t('compare.stat.elevation'), a: num(a.elevation_gain_m, 0, ' m'), b: num(b.elevation_gain_m, 0, ' m'), diff: diffNum(a.elevation_gain_m, b.elevation_gain_m, 0, ' m'), better: 'higher' as const, delta: (b.elevation_gain_m ?? 0) - (a.elevation_gain_m ?? 0) },
    { label: t('compare.stat.heartrate'), a: num(a.average_heartrate, 0, ' bpm'), b: num(b.average_heartrate, 0, ' bpm'), diff: diffNum(a.average_heartrate, b.average_heartrate, 0), better: 'lower' as const, delta: (b.average_heartrate ?? 0) - (a.average_heartrate ?? 0) },
    { label: t('compare.stat.power'), a: num(a.average_watts, 0, ' W'), b: num(b.average_watts, 0, ' W'), diff: diffNum(a.average_watts, b.average_watts, 0, ' W'), better: 'higher' as const, delta: (b.average_watts ?? 0) - (a.average_watts ?? 0) },
    wkgRow(t('compare.stat.power_wkg'), a.average_watts, b.average_watts, sa.weight_kg, sb.weight_kg),
    { label: t('compare.stat.ftp'), a: num(sa.ftp, 0, ' W'), b: num(sb.ftp, 0, ' W'), diff: diffNum(sa.ftp, sb.ftp, 0, ' W'), better: 'higher' as const, delta: (sb.ftp ?? 0) - (sa.ftp ?? 0) },
    wkgRow(t('compare.stat.ftp_wkg'), sa.ftp, sb.ftp, sa.weight_kg, sb.weight_kg),
    { label: t('compare.stat.cadence'), a: num(a.average_cadence, 0), b: num(b.average_cadence, 0), diff: diffNum(a.average_cadence, b.average_cadence, 0), better: 'higher' as const, delta: (b.average_cadence ?? 0) - (a.average_cadence ?? 0) },
    ...maxRows(a, b),
  ].filter((r) => r.a !== '–' || r.b !== '–')
})

const wholeRows = computed<Row[]>(() => {
  if (!data.value) return []
  const a = data.value.a, b = data.value.b
  return [
    { label: t('compare.stat.distance'), a: formatKm(a.distance_m), b: formatKm(b.distance_m), diff: diffNum((a.distance_m ?? 0) / 1000, (b.distance_m ?? 0) / 1000, 2, ' km'), better: 'higher' as const, delta: (b.distance_m ?? 0) - (a.distance_m ?? 0) },
    { label: t('compare.stat.moving_time'), a: formatChrono(a.moving_time_s), b: formatChrono(b.moving_time_s), diff: diffTime(a.moving_time_s, b.moving_time_s), better: 'lower' as const, delta: (b.moving_time_s ?? 0) - (a.moving_time_s ?? 0) },
    { label: t(run.value ? 'compare.stat.pace' : 'compare.stat.speed'), a: speedText(a.average_speed), b: speedText(b.average_speed), diff: diffSpeed(a.average_speed, b.average_speed), better: 'higher' as const, delta: (b.average_speed ?? 0) - (a.average_speed ?? 0) },
    { label: t('compare.stat.elevation'), a: num(a.elevation_gain_m, 0, ' m'), b: num(b.elevation_gain_m, 0, ' m'), diff: diffNum(a.elevation_gain_m, b.elevation_gain_m, 0, ' m'), better: 'higher' as const, delta: (b.elevation_gain_m ?? 0) - (a.elevation_gain_m ?? 0) },
    { label: t('compare.stat.heartrate'), a: num(a.average_heartrate, 0, ' bpm'), b: num(b.average_heartrate, 0, ' bpm'), diff: diffNum(a.average_heartrate, b.average_heartrate, 0), better: 'lower' as const, delta: (b.average_heartrate ?? 0) - (a.average_heartrate ?? 0) },
    { label: t('compare.stat.power'), a: num(a.average_watts, 0, ' W'), b: num(b.average_watts, 0, ' W'), diff: diffNum(a.average_watts, b.average_watts, 0, ' W'), better: 'higher' as const, delta: (b.average_watts ?? 0) - (a.average_watts ?? 0) },
    { label: t('compare.stat.normalized_power'), a: num(a.normalized_power, 0, ' W'), b: num(b.normalized_power, 0, ' W'), diff: diffNum(a.normalized_power, b.normalized_power, 0, ' W'), better: 'higher' as const, delta: (b.normalized_power ?? 0) - (a.normalized_power ?? 0) },
    { label: t('compare.stat.ftp'), a: num(a.ftp, 0, ' W'), b: num(b.ftp, 0, ' W'), diff: diffNum(a.ftp, b.ftp, 0, ' W'), better: 'higher' as const, delta: (b.ftp ?? 0) - (a.ftp ?? 0) },
    wkgRow(t('compare.stat.ftp_wkg'), a.ftp, b.ftp, a.weight_kg, b.weight_kg),
    wkgRow(t('compare.stat.power_wkg'), a.average_watts, b.average_watts, a.weight_kg, b.weight_kg),
    ...maxRows(a, b),
  ].filter((r) => r.a !== '–' || r.b !== '–')
})

// ── Graphiques ─────────────────────────────────────────────────────────────
type ChannelKey = 'altitude' | 'speed' | 'heartrate' | 'power' | 'power_wkg' | 'cadence'
const gapCanvas = ref<HTMLCanvasElement | null>(null)
const canvases: Record<string, HTMLCanvasElement | null> = {}
function setCanvas(key: string, el: unknown) { canvases[key] = el as HTMLCanvasElement | null }

const channels = computed(() => {
  const c = data.value?.common
  if (!c) return [] as { key: ChannelKey; label: string }[]
  const keys: ChannelKey[] = ['altitude', 'speed', 'heartrate', 'power', 'power_wkg', 'cadence']
  return keys
    .filter((k) => {
      const src = k === 'power_wkg' ? 'power' : k
      const wa = k !== 'power_wkg' || !!data.value?.a.weight_kg, wb = k !== 'power_wkg' || !!data.value?.b.weight_kg
      return (wa && c.a[src]?.some((v) => v != null)) || (wb && c.b[src]?.some((v) => v != null))
    })
    .map((key) => ({ key, label: t(`compare.channel.${key === 'speed' && run.value ? 'pace' : key}`) }))
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let charts: any[] = []
let mapInstance: any = null
let markerA: any = null
let markerB: any = null
const hoverIndex = ref<number | null>(null)
// Axe en temps : chrono (s depuis le début de la portion) sous le curseur — c'est lui qui
// pilote la course fantôme, `hoverIndex` (indice de A) étant borné à l'arrivée de A.
const hoverRaceT = ref<number | null>(null)

function destroyCharts() {
  charts.forEach((c) => c.destroy())
  charts = []
}

function destroyAll() {
  destroyCharts()
  markerA?.remove(); markerB?.remove()
  markerA = markerB = null
  mapInstance?.remove()
  mapInstance = null
}

function channelValues(side: CommonSide, key: ChannelKey, weight: number | null = null): (number | null)[] {
  if (key === 'power_wkg') {
    return weight && weight > 0 ? (side.power ?? []).map((v) => (v == null ? null : +(v / weight).toFixed(2))) : []
  }
  const raw = side[key] ?? []
  if (key === 'speed' && run.value) {
    return raw.map((v) => (v == null ? null : (() => { const p = paceMinPerKm(v); return Number.isFinite(p) ? p : null })()))
  }
  if (key === 'speed') return raw.map((v) => (v == null ? null : v * 3.6))
  return raw
}

// Mode écart : sens dans lequel B fait mieux (mêmes conventions que le tableau ; null =
// écart neutre, en gris) et unité des graduations.
function channelBetter(key: ChannelKey): 'higher' | 'lower' | null {
  if (key === 'altitude') return null
  if (key === 'speed') return run.value ? 'lower' : 'higher' // allure : moins de min/km = mieux
  if (key === 'heartrate') return 'lower'
  return 'higher'
}
const CHANNEL_UNIT: Record<ChannelKey, string> = {
  altitude: ' m', speed: ' km/h', heartrate: ' bpm', power: ' W', power_wkg: ' W/kg', cadence: '',
}
// Écart B − A point à point. Les séries rééchantillonnées (≥ 25 m entre deux points) restent
// bruitées pour la puissance ou la FC : moyenne glissante centrée sur 5 points, sauf pour
// l'altitude qui est déjà lisse.
function diffValues(c: NonNullable<Comparison['common']>, key: ChannelKey): (number | null)[] {
  const a = channelValues(c.a, key, data.value?.a.weight_kg ?? null)
  const b = channelValues(c.b, key, data.value?.b.weight_kg ?? null)
  const raw = c.x.map((_, i) => (a[i] != null && b[i] != null ? (b[i] as number) - (a[i] as number) : null))
  const half = key === 'altitude' ? 0 : 2
  const digits = key === 'power_wkg' || (key === 'speed' && run.value) ? 3 : 1
  return raw.map((v, i) => {
    if (v == null) return null
    let sum = 0, n = 0
    for (let k = Math.max(0, i - half); k <= Math.min(raw.length - 1, i + half); k++) {
      if (raw[k] != null) { sum += raw[k] as number; n++ }
    }
    return +(sum / n).toFixed(digits)
  })
}
function signed(v: number, body: string): string { return `${v > 0 ? '+' : v < 0 ? '−' : ''}${body}` }

// FTP estimée de chaque sortie, en pointillés sur les graphiques de puissance (W et W/kg).
function ftpLines(key: ChannelKey, xMax: number) {
  if (key !== 'power' && key !== 'power_wkg') return []
  const d = data.value
  if (!d) return []
  return ([['A', d.a, COLOR_A], ['B', d.b, COLOR_B]] as const).flatMap(([name, side, color]) => {
    const y = key === 'power' ? side.ftp : wkg(side.ftp, side.weight_kg)
    if (y == null) return []
    const v = key === 'power' ? y : +y.toFixed(2)
    return [{ label: `${name} · ${t('compare.stat.ftp')}`, data: [{ x: 0, y: v }, { x: xMax, y: v }], borderColor: color, borderWidth: 1, borderDash: [6, 4], pointRadius: 0 }]
  })
}

// Rectangle de la sélection, dessiné par-dessus chaque graphique.
const selectionPlugin = {
  id: 'compareSelection',
  afterDatasetsDraw(chart: any) {
    const sel = selection.value
    const pts = chart.data.datasets[0]?.data
    if (!sel || !pts?.[sel.from] || !pts?.[sel.to]) return
    const { ctx, chartArea, scales } = chart
    const x0 = scales.x.getPixelForValue(pts[sel.from].x)
    const x1 = scales.x.getPixelForValue(pts[sel.to].x)
    ctx.save()
    ctx.fillStyle = 'rgba(255,193,7,.22)'
    ctx.strokeStyle = 'rgba(255,193,7,.9)'
    ctx.lineWidth = 1
    ctx.fillRect(x0, chartArea.top, x1 - x0, chartArea.bottom - chartArea.top)
    ctx.strokeRect(x0, chartArea.top, x1 - x0, chartArea.bottom - chartArea.top)
    ctx.restore()
    // Poignées des bornes : on les attrape pour déplacer le début ou la fin.
    drawSelectionGrip(ctx, chartArea, x0, '#ffc107')
    drawSelectionGrip(ctx, chartArea, x1, '#ffc107')
  },
}

// Glisser = sélectionner ; un clic sans mouvement efface. L'index sous le curseur vient
// du survol (`hoverIndex`), commun à tous les graphiques.
let dragStart: number | null = null
let dragMoved = false
const bound = new WeakSet<HTMLCanvasElement>()
function bindDrag(el: HTMLCanvasElement) {
  if (bound.has(el)) return
  bound.add(el)
  el.style.userSelect = 'none'
  // Tactile, comme les analyses d'activité : un doigt qui glisse à l'horizontale
  // sélectionne ; un geste vertical rend la main au défilement de la page ; un tap efface.
  const TAP_TOL = 8
  let touch: { id: number; x: number; y: number; start: number; mode: 'pending' | 'select' } | null = null
  const chartOf = () => charts.find((c) => c.canvas === el)
  const indexAt = (clientX: number): number | null => {
    const chart = chartOf()
    const pts = chart?.data.datasets[0]?.data
    if (!chart || !pts?.length) return null
    const area = chart.chartArea
    const px = Math.max(area.left, Math.min(area.right, clientX - el.getBoundingClientRect().left))
    const v = chart.scales.x.getValueForPixel(px)
    if (v == null) return null
    hoverRaceT.value = xAxis.value === 'time' ? Math.max(0, v) : null
    let lo = 0, hi = pts.length - 1
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].x < v) lo = mid + 1; else hi = mid }
    if (lo > 0 && Math.abs(pts[lo - 1].x - v) <= Math.abs(pts[lo].x - v)) lo--
    // Axe en temps, l'échelle va jusqu'à l'arrivée du plus lent : au-delà de celle de A,
    // la recherche tomberait hors de la portion zoomée.
    return Math.max(zoom.value?.from ?? 0, Math.min(zoom.value?.to ?? pts.length - 1, lo))
  }
  // Borne de la sélection sous le pointeur : renvoie l'index de l'AUTRE borne, qui reste
  // fixe pendant qu'on déplace celle-ci (le glisser reprend alors comme une sélection
  // ancrée sur elle).
  const edgeAt = (clientX: number, tol: number): number | null => {
    const sel = selection.value
    const chart = chartOf()
    const pts = chart?.data.datasets[0]?.data
    if (!sel || !chart || !pts?.[sel.from] || !pts?.[sel.to]) return null
    const px = clientX - el.getBoundingClientRect().left
    const p0 = chart.scales.x.getPixelForValue(pts[sel.from].x)
    const p1 = chart.scales.x.getPixelForValue(pts[sel.to].x)
    const d0 = Math.abs(px - p0), d1 = Math.abs(px - p1)
    if (d0 <= tol && d0 <= d1) return sel.to
    if (d1 <= tol) return sel.from
    return null
  }
  // Souris : l'index vient de la position du curseur sur l'axe, pas des éléments « survolés »
  // par Chart.js (qui écartent les points sans valeur — une courbe sans FC ne donnait rien).
  el.addEventListener('mousemove', (e) => {
    hoverIndex.value = indexAt(e.clientX)
    el.style.cursor = dragStart != null ? (dragMoved ? 'ew-resize' : '') : (edgeAt(e.clientX, 8) != null ? 'ew-resize' : '')
  })
  el.addEventListener('mouseleave', () => { if (dragStart == null) { hoverIndex.value = null; hoverRaceT.value = null } })
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    const fixed = edgeAt(e.clientX, 8)
    if (fixed != null) {
      // Prise d'une borne : un relâché sans bouger garde la sélection.
      dragStart = fixed
      dragMoved = true
      return
    }
    const i = indexAt(e.clientX)
    if (i == null) return
    hoverIndex.value = i
    dragStart = i
    dragMoved = false
  })
  const find = (list: TouchList) => (touch ? Array.from(list).find((t) => t.identifier === touch!.id) : undefined)
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { touch = null; return }
    const tt = e.touches[0]
    // Doigt posé sur une borne : on la déplace aussitôt, sans attendre de savoir si le
    // geste est horizontal (la poignée est une cible explicite).
    const fixed = edgeAt(tt.clientX, 16)
    if (fixed != null) { touch = { id: tt.identifier, x: tt.clientX, y: tt.clientY, start: fixed, mode: 'select' }; return }
    const start = indexAt(tt.clientX)
    touch = start == null ? null : { id: tt.identifier, x: tt.clientX, y: tt.clientY, start, mode: 'pending' }
  }, { passive: true })
  el.addEventListener('touchmove', (e) => {
    const tt = find(e.touches)
    if (!touch || !tt) return
    if (touch.mode === 'pending') {
      const dx = Math.abs(tt.clientX - touch.x), dy = Math.abs(tt.clientY - touch.y)
      if (dx <= TAP_TOL && dy <= TAP_TOL) return
      if (dx <= dy) { touch = null; return } // plutôt vertical : c'est le défilement
      touch.mode = 'select'
    }
    e.preventDefault()
    const i = indexAt(tt.clientX)
    if (i == null) return
    hoverIndex.value = i
    selection.value = i === touch.start ? selection.value : { from: Math.min(touch.start, i), to: Math.max(touch.start, i) }
  }, { passive: false })
  const finish = (e: TouchEvent) => {
    if (!touch || find(e.touches)) return
    const wasSelecting = touch.mode === 'select'
    touch = null
    hoverIndex.value = null
    hoverRaceT.value = null
    if (!wasSelecting) {
      // Tap sans glisser : efface, et évite le clic souris émulé (infobulle collée).
      if (e.cancelable) e.preventDefault()
      selection.value = null
    } else if (selection.value && selection.value.to - selection.value.from < 2) selection.value = null
  }
  el.addEventListener('touchend', finish, { passive: false })
  el.addEventListener('touchcancel', () => { touch = null; hoverIndex.value = null; hoverRaceT.value = null }, { passive: true })
}
function endDrag() {
  if (dragStart == null) return
  if (!dragMoved || (selection.value && selection.value.to - selection.value.from < 2)) selection.value = null
  dragStart = null
}
function clearSelection() { selection.value = null }

async function renderCharts() {
  const c = view.value
  if (!c) return
  if (gapCanvas.value) bindDrag(gapCanvas.value)
  Object.values(canvases).forEach((el) => el && bindDrag(el))
  const { Chart, registerables } = await import('chart.js')
  themeChart(Chart)
  Chart.register(...registerables)
  const timeMode = xAxis.value === 'time'
  // Zoom : portion [lo, hi] des séries, recalée à zéro ; hors portion, les points sont
  // vidés (y = null) pour ne pas peser sur l'échelle verticale.
  const lo = zoom.value?.from ?? 0
  const hi = zoom.value?.to ?? c.x.length - 1
  const inZoom = (i: number) => i >= lo && i <= hi
  const shift = (xs: number[]) => { const o = xs[lo] ?? 0; return o ? xs.map((x) => x - o) : xs }
  const labels = shift(c.x).map((x) => +(x / 1000).toFixed(2))
  // Abscisses de chaque série : km commun en mode distance, sinon son propre chrono (s).
  const xsA = timeMode ? shift(c.a.time_s) : labels
  const xsB = timeMode ? shift(c.b.time_s) : labels
  const xMax = Math.max(xsA[hi] ?? 0, xsB[hi] ?? 0)
  const xTicks = timeMode
    ? { maxTicksLimit: 8, callback: (v: number | string) => formatHMS(Number(v)) }
    : { maxTicksLimit: 8 }
  const css = getComputedStyle(document.documentElement)
  const grid = css.getPropertyValue('--bs-border-color') || 'rgba(128,128,128,.2)'

  const common = (extra: object = {}) => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: false as const,
    spanGaps: false,
    interaction: { mode: 'index' as const, intersect: false },
    // Aucun événement natif : survol souris ET doigt passent par `hoverIndex`, qui pose
    // l'infobulle sur tous les graphiques d'un coup (sinon seul le survolé l'affichait).
    events: [] as (keyof HTMLElementEventMap)[],
    plugins: { legend: { display: false } },
    scales: {
      x: { type: 'linear' as const, min: 0, max: xMax, title: { display: false }, ticks: xTicks, grid: { color: grid } },
      y: { grid: { color: grid } },
    },
    ...extra,
  })

  const pts = (vals: (number | null)[], xs: number[] = labels) => vals.map((v, i) => ({ x: xs[i], y: inZoom(i) ? v : null }))
  const line = (label: string, vals: (number | null)[], color: string, xs: number[], extra: object = {}) =>
    ({ label, data: pts(vals, xs), borderColor: color, backgroundColor: color, borderWidth: 1.5, pointRadius: 0, tension: 0.2, ...extra })

  if (gapCanvas.value) {
    const base = zoom.value ? deltaBase(c.delta_s, lo) ?? 0 : 0
    const gapData = pts(base ? c.delta_s.map((v) => (v == null ? null : v - base)) : c.delta_s, xsA)
    charts.push(new Chart(gapCanvas.value, {
      type: 'line',
      plugins: [selectionPlugin],
      data: {
        datasets: [{
          label: t('compare.gap_title'), data: gapData, borderColor: GOOD, borderWidth: 1.5, pointRadius: 0,
          fill: { target: 'origin', above: 'rgba(220,53,69,.18)', below: 'rgba(25,135,84,.18)' },
          segment: { borderColor: (ctx: any) => ((ctx.p1.parsed.y ?? 0) > 0 ? BAD : GOOD) },
        }],
      },
      options: common({
        scales: {
          x: { type: 'linear', min: 0, max: xMax, title: { display: false }, ticks: xTicks, grid: { color: grid } },
          y: { title: { display: false }, ticks: { maxTicksLimit: 6, callback: (v: number | string) => `${Number(v) > 0 ? '+' : ''}${v} s` }, grid: { color: grid } },
        },
      }),
    }))
  }

  const diffMode = chartView.value === 'diff'
  for (const { key, label } of channels.value) {
    const el = canvases[key]
    if (!el) continue
    if (diffMode) {
      const better = channelBetter(key)
      const pace = key === 'speed' && run.value
      // Au-dessus de zéro, B a plus que A : vert si « plus » est mieux, rouge sinon.
      const upColor = better == null ? '#6c757d' : better === 'higher' ? GOOD : BAD
      const downColor = better == null ? '#6c757d' : better === 'higher' ? BAD : GOOD
      const rgba = (hex: string) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},.18)`
      charts.push(new Chart(el, {
        type: 'line',
        plugins: [selectionPlugin],
        data: {
          datasets: [{
            label: `B − A · ${label}`, data: pts(diffValues(c, key), xsA), borderColor: upColor, borderWidth: 1.5, pointRadius: 0, tension: 0.2,
            fill: { target: 'origin', above: rgba(upColor), below: rgba(downColor) },
            segment: { borderColor: (ctx: any) => ((ctx.p1.parsed.y ?? 0) >= 0 ? upColor : downColor) },
          }],
        },
        options: common({
          scales: {
            x: { type: 'linear', min: 0, max: xMax, title: { display: false }, ticks: xTicks, grid: { color: grid } },
            y: {
              position: 'left',
              ticks: {
                maxTicksLimit: 6, color: CHANNEL_DEF[key]?.color,
                callback: (v: number | string) => {
                  const n = Number(v)
                  return pace ? signed(n, formatPace(Math.abs(n))) : signed(n, `${Math.abs(n)}${CHANNEL_UNIT[key]}`)
                },
              },
              grid: { color: grid },
            },
          },
        }),
      }))
      continue
    }
    const reverse = key === 'speed' && run.value
    charts.push(new Chart(el, {
      type: 'line',
      plugins: [selectionPlugin],
      data: {
        datasets: [
          line(`A · ${label}`, channelValues(c.a, key, data.value?.a.weight_kg ?? null), COLOR_A, xsA),
          line(`B · ${label}`, channelValues(c.b, key, data.value?.b.weight_kg ?? null), COLOR_B, xsB),
          ...ftpLines(key, xMax),
        ],
      },
      options: common({
        scales: {
          x: { type: 'linear', min: 0, max: xMax, title: { display: false }, ticks: xTicks, grid: { color: grid } },
          y: { reverse, position: 'left', ticks: { maxTicksLimit: 6, color: CHANNEL_DEF[key]?.color, ...(reverse ? { callback: (v: number | string) => formatPace(Number(v)) } : {}) }, grid: { color: grid } },
        },
      }),
    }))
  }
}

watch([hoverIndex, hoverRaceT], ([i]) => {
  if (dragStart != null && i != null && i !== dragStart) {
    dragMoved = true
    selection.value = { from: Math.min(dragStart, i), to: Math.max(dragStart, i) }
  }
  const c = view.value
  const timeMode = xAxis.value === 'time'
  // Repères de carte : toujours en course fantôme (même chrono), quel que soit l'axe.
  const g = c && i != null ? ghostIndices(c, i, timeMode ? hoverRaceT.value : null) : null
  raceGapM.value = c && g && g.ib != null ? valueAt(c.x, g.ib)! - valueAt(c.x, g.ia)! : null
  if (c && mapInstance && markerA && markerB) {
    if (!g) { markerA.getElement().style.display = 'none'; markerB.getElement().style.display = 'none' }
    else {
      placeMarker(markerA, c.a, c.a_track, g.ia, c.x.length)
      if (g.ib == null) markerB.getElement().style.display = 'none'
      else placeMarker(markerB, c.b, c.b_track, g.ib, c.x.length)
    }
  }
  // Les graphiques suivent le survol (hors courbes plus courtes, ex. les lignes de FTP).
  charts.forEach((chart) => {
    try {
      if (i == null) { chart.tooltip?.setActiveElements([], {}); chart.setActiveElements([]); chart.update('none'); return }
      // Axe en distance : chaque courbe au km survolé. Axe en temps : chaque sortie à son
      // point au chrono survolé (A comme B, l'une pouvant être déjà arrivée).
      const at = (ds: any) => {
        if (!timeMode || !g) return i
        if (ds.label?.startsWith('B ·')) return g.ib == null ? -1 : Math.round(g.ib)
        return Math.round(g.ia)
      }
      const active = chart.data.datasets
        .map((ds: any, d: number) => ({ datasetIndex: d, index: at(ds), n: ds.data.length }))
        .filter((e: any) => e.index >= 0 && e.n > e.index && chart.data.datasets[e.datasetIndex].data[e.index]?.y != null)
        .map(({ datasetIndex, index }: any) => ({ datasetIndex, index }))
      chart.setActiveElements(active)
      chart.tooltip?.setActiveElements(active, { x: 0, y: 0 })
      chart.update('none')
    } catch { /* un graphique en cours de reconstruction : sans conséquence */ }
  })
})

// Sélection : les graphiques redessinent leur rectangle, la carte surligne le tracé.
// Portion [from, to] (indices de `x`) du tracé d'une sortie. Les positions rééchantillonnées
// (`pos`) tombent au même point du chemin que les graphiques ; le tracé allégé n'est qu'un
// repli (réponse sans `pos`) : échantillonné dans le temps, il décale A et B.
function sliceTrack(side: CommonSide, track: [number, number][], from: number, to: number, n: number): [number, number][] {
  if (side.pos?.length) return side.pos.slice(from, to + 1).filter((p): p is [number, number] => !!p)
  if (track.length < 2 || n < 2) return []
  const lo = Math.round((from / (n - 1)) * (track.length - 1))
  const hi = Math.round((to / (n - 1)) * (track.length - 1))
  return track.slice(lo, hi + 1)
}
function updateSelectionMap() {
  const c = view.value
  if (!mapInstance) return
  const sel = selection.value ?? zoom.value
  const feat = (coords: [number, number][]) => ({
    type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: coords.length > 1 ? coords : [] },
  })
  const n = c?.x.length ?? 0
  for (const [id, side, track] of [['cmp-sel-b', c?.b, c?.b_track], ['cmp-sel-a', c?.a, c?.a_track]] as const) {
    const src = mapInstance.getSource(id)
    if (src) src.setData(feat(sel && side && track ? sliceTrack(side, track, sel.from, sel.to, n) : []))
  }
}
watch(selection, () => {
  charts.forEach((chart) => chart.update('none'))
  updateSelectionMap()
})

// Zoomé : la carte cadre la portion (sur l'étendue « tronçon commun »).
function fitMapToZoom() {
  const c = view.value
  if (!c || !mapInstance) return
  if (!zoom.value) { applyMapScope(true); return }
  if (mapScope.value !== 'common') return
  const n = c.x.length
  const pts = [...sliceTrack(c.a, c.a_track, zoom.value.from, zoom.value.to, n), ...sliceTrack(c.b, c.b_track, zoom.value.from, zoom.value.to, n)]
  if (pts.length < 2) return
  import('maplibre-gl').then(({ default: maplibregl }) => {
    if (!mapInstance) return
    const b = new maplibregl.LngLatBounds(pts[0], pts[0])
    pts.forEach((p) => b.extend(p))
    mapInstance.fitBounds(b, { padding: 30, animate: true })
  })
}

function placeMarker(marker: any, side: CommonSide, track: [number, number][], i: number, n: number) {
  const frac = n > 1 ? i / (n - 1) : 0
  const p = (side.pos?.length ? posAt(side.pos, i) : null)
    ?? (track.length ? track[Math.min(track.length - 1, Math.round(frac * (track.length - 1)))] : null)
  if (!p) return
  marker.setLngLat(p)
  marker.getElement().style.display = 'block'
}

// ── Carte ──────────────────────────────────────────────────────────────────
const mapEl = ref<HTMLElement | null>(null)
let mapResizeObserver: ResizeObserver | null = null

function dot(color: string, title = ''): HTMLElement {
  const el = document.createElement('div')
  el.title = title
  el.style.cssText = `width:14px;height:14px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 0 3px rgba(0,0,0,.5);display:none`
  return el
}

async function renderMap() {
  const d = data.value
  if (!d || !mapEl.value) return
  const c = d.common
  const start = (c?.a_track[0] ?? d.a_full_track[0] ?? [0, 0]) as [number, number]
  const maplibregl = (await import('maplibre-gl')).default
  await import('maplibre-gl/dist/maplibre-gl.css')
  if (!mapEl.value) return
  mapInstance = new maplibregl.Map({
    container: mapEl.value,
    style: mapStyleFor(mapState.mapStyleId) as any,
    center: start,
    zoom: 11,
    attributionControl: false,
  })
  mapInstance.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left')
  // La hauteur change quand on épingle la carte : MapLibre ne le voit pas tout seul.
  mapResizeObserver?.disconnect()
  if (typeof ResizeObserver !== 'undefined') {
    mapResizeObserver = new ResizeObserver(() => mapInstance?.resize())
    mapResizeObserver.observe(mapEl.value)
  }
  mapInstance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')
  mapInstance.on('load', () => {
    addTrackLayers(d)
    if (c) {
      markerA = new maplibregl.Marker({ element: dot(COLOR_A, sideTitle(d.a)) }).setLngLat(c.a_track[0] ?? start).addTo(mapInstance)
      markerB = new maplibregl.Marker({ element: dot(COLOR_B, sideTitle(d.b)) }).setLngLat(c.b_track[0] ?? start).addTo(mapInstance)
    }
    applyMapScope(false)
  })
}

// Affiche l'étendue choisie : le tronçon commun en trait plein, ou les sorties entières
// (le tronçon commun reste visible dessus, plus épais, pour situer la portion comparée).
function applyMapScope(animate: boolean) {
  const d = data.value
  if (!mapInstance || !d) return
  const full = mapScope.value === 'full' || !d.common
  for (const id of ['cmp-full-a', 'cmp-full-b']) {
    if (mapInstance.getLayer(id)) mapInstance.setLayoutProperty(id, 'visibility', full ? 'visible' : 'none')
  }
  if (!full && zoom.value) { fitMapToZoom(); return }
  const pts = full ? [...d.a_full_track, ...d.b_full_track] : [...(d.common?.a_track ?? []), ...(d.common?.b_track ?? [])]
  if (!pts.length) return
  import('maplibre-gl').then(({ default: maplibregl }) => {
    if (!mapInstance) return
    const b = new maplibregl.LngLatBounds(pts[0], pts[0])
    pts.forEach((p) => b.extend(p))
    mapInstance.fitBounds(b, { padding: 30, animate })
  })
}

function addTrackLayers(d: Comparison) {
  const feature = (coords: [number, number][]) => ({
    type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: coords },
  })
  const addLine = (id: string, coords: [number, number][], color: string, width: number, opacity: number) => {
    mapInstance.addSource(id, { type: 'geojson', data: feature(coords) })
    mapInstance.addLayer({
      id, type: 'line', source: id,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': width, 'line-opacity': opacity },
    })
  }
  // Sorties entières dessous, fines et atténuées ; B sous A. Puis le tronçon commun par-dessus.
  addLine('cmp-full-b', d.b_full_track, COLOR_B, 3, 0.55)
  addLine('cmp-full-a', d.a_full_track, COLOR_A, 3, 0.55)
  if (d.common) {
    // B dessous, plus large : là où les deux tracés se superposent, les deux restent lisibles.
    addLine('cmp-b', d.common.b_track, COLOR_B, 6, 0.85)
    addLine('cmp-a', d.common.a_track, COLOR_A, 3, 0.95)
    // Portion sélectionnée sur les graphiques : trait plus épais, avec un halo jaune.
    addLine('cmp-sel-b', [], '#ffc107', 10, 0.9)
    addLine('cmp-sel-a', [], '#ffc107', 10, 0.9)
    mapInstance.moveLayer('cmp-b'); mapInstance.moveLayer('cmp-a')
    updateSelectionMap()
  }
}

onMounted(() => { window.addEventListener('mouseup', endDrag); load() })
onBeforeUnmount(() => {
  window.removeEventListener('mouseup', endDrag)
  mapResizeObserver?.disconnect()
  mapResizeObserver = null
  destroyAll()
})

function activityUrl(s: Side): string {
  return s.source === 'imported' ? `/imported_activities/${s.id}` : `/activities/${s.id}`
}
</script>

<template>
  <div class="activity-compare">
    <h1 class="h4 mb-3">{{ t('compare.title') }}</h1>

    <div v-if="loading" class="text-body-secondary">
      <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>{{ t('compare.loading') }}
    </div>
    <div v-else-if="error || !data" class="alert alert-danger">{{ t('compare.error') }}</div>

    <template v-else>
      <!-- En-tête : les deux sorties, A en référence. -->
      <div class="row g-2 mb-3 align-items-stretch">
        <div v-for="(side, i) in [data.a, data.b]" :key="i" class="col-12 col-md">
          <a :href="activityUrl(side)" class="card shadow-sm border-0 h-100 text-decoration-none text-reset">
            <div class="card-body py-2" :style="{ borderLeft: `6px solid ${i === 0 ? COLOR_A : COLOR_B}` }">
              <div class="small text-body-secondary">
                <span :title="sideTitle(side)">{{ i === 0 ? `A · ${t('compare.reference')}` : 'B' }}</span> · {{ dateOf(side) }}
              </div>
              <div class="fw-semibold text-truncate">{{ side.name }}</div>
              <div class="small text-body-secondary">{{ formatKm(side.distance_m) }}</div>
            </div>
          </a>
        </div>
        <div class="col-12 col-md-auto d-flex align-items-center">
          <button type="button" class="btn btn-outline-secondary w-100" @click="swap">
            <i class="fa-solid fa-right-left me-1" aria-hidden="true"></i>{{ t('compare.swap') }}
          </button>
        </div>
      </div>

<div v-if="data.stretches && data.stretches.length > 1" class="card shadow-sm border-0 mt-3">
        <div class="card-header activity-card-header">
          <h3 class="h6 mb-0 d-flex align-items-center gap-2">
            <i class="fa-solid fa-route text-warning" aria-hidden="true"></i>
            <span>{{ t('compare.stretches_title') }}</span>
          </h3>
        </div>
        <div class="card-body">
          <p class="small text-body-secondary mb-2">{{ t('compare.stretches_hint') }}</p>
          <div class="d-flex flex-wrap gap-2">
            <button v-for="st in data.stretches" :key="st.index" type="button"
                    class="btn btn-sm text-start" :class="[`btn-outline-${stretchResult(st).variant}`, { active: data.stretch === st.index }]"
                    :aria-pressed="data.stretch === st.index" @click="pickStretch(st.index)">
              <strong>{{ kmText(st.distance_m) }}</strong>
              <span v-if="stretchResult(st).label" class="small ms-2">{{ stretchResult(st).label }}</span>
            </button>
          </div>
        </div>
      </div>

      <div ref="mapCardEl" class="card shadow-sm border-0 mt-3" :class="{ 'compare-map-pinned': mapPinned }">
          <div class="card-header activity-card-header d-flex align-items-center justify-content-between gap-2">
            <h3 class="h6 mb-0 d-flex align-items-center gap-2">
              <i class="fa-solid fa-map text-warning" aria-hidden="true"></i>
              <span>{{ t('compare.map_title') }}</span>
            </h3>
            <div class="d-flex align-items-center gap-2">
              <div v-if="data.common" class="btn-group btn-group-sm" role="group" :aria-label="t('compare.map_title')">
                <button type="button" class="btn" :class="mapScope === 'common' ? 'btn-warning' : 'btn-outline-secondary'" :aria-pressed="mapScope === 'common'" @click="setMapScope('common')">{{ t('compare.scope_common') }}</button>
                <button type="button" class="btn" :class="mapScope === 'full' ? 'btn-warning' : 'btn-outline-secondary'" :aria-pressed="mapScope === 'full'" @click="setMapScope('full')">{{ t('compare.scope_full') }}</button>
              </div>
              <MapStyleDropdown class="map-dropdown-btn" :model-value="mapState.mapStyleId" @update:model-value="setMapStyle" />
              <button type="button" class="btn btn-sm" :class="mapPinned ? 'btn-warning' : 'btn-outline-secondary'"
                      :aria-pressed="mapPinned" :title="t(mapPinned ? 'compare.unpin_map' : 'compare.pin_map')"
                      :aria-label="t(mapPinned ? 'compare.unpin_map' : 'compare.pin_map')" @click="togglePinned">
                <i class="fa-solid fa-thumbtack" :class="{ 'fa-rotate-by': !mapPinned }" :style="mapPinned ? undefined : { '--fa-rotate-angle': '45deg' }" aria-hidden="true"></i>
              </button>
            </div>
          </div>
          <div ref="mapEl" class="compare-map"></div>
        </div>

            <div v-if="!data.common" class="alert alert-info">{{ t('compare.no_common') }}</div>

      <template v-else>

        <!-- Écart cumulé et courbes superposées dans une seule carte : un seul jeu de
             réglages (axe X, zoom) pour des graphiques qui partagent survol et sélection. -->
        <div class="card shadow-sm border-0 mt-3">
          <div class="card-header activity-card-header d-flex align-items-center justify-content-between gap-2"
               :class="{ 'compare-charts-header-pinned': mapPinned }" :style="chartsHeaderStyle">
            <h3 class="h6 mb-0 d-flex align-items-center gap-2">
              <i class="fa-solid fa-chart-line text-warning" aria-hidden="true"></i>
              <span>{{ t('compare.charts_title') }}</span>
            </h3>
            <span class="d-flex flex-wrap justify-content-end gap-2 align-items-center">
              <!-- Zoom : à portée de main, même carte épinglée et graphiques défilés. -->
              <button v-if="zoom && !selection" type="button" class="btn btn-sm btn-outline-secondary" :title="t('compare.zoom_reset')" @click="resetZoom">
                <i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true"></i><span class="d-none d-md-inline ms-1">{{ t('compare.zoom_reset') }}</span>
              </button>
              <button v-else type="button" class="btn btn-sm" :class="selection ? 'btn-warning' : 'btn-outline-secondary'" :disabled="!selection"
                      :title="selection ? t('compare.zoom_selection') : t('compare.zoom_needs_selection')" @click="zoomToSelection">
                <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i><span class="d-none d-md-inline ms-1">{{ t('compare.zoom_selection') }}</span>
              </button>
              <span class="legend-pill" :title="sideTitle(data.a)"><span class="legend-dot" :style="{ background: COLOR_A }"></span>A</span>
              <span class="legend-pill" :title="sideTitle(data.b)"><span class="legend-dot" :style="{ background: COLOR_B }"></span>B</span>
              <div class="btn-group btn-group-sm" role="group" :aria-label="t('compare.view_mode')">
                <button type="button" class="btn" :class="chartView === 'overlay' ? 'btn-warning' : 'btn-outline-secondary'" :aria-pressed="chartView === 'overlay'" @click="setChartView('overlay')">{{ t('compare.view_overlay') }}</button>
                <button type="button" class="btn" :class="chartView === 'diff' ? 'btn-warning' : 'btn-outline-secondary'" :aria-pressed="chartView === 'diff'" @click="setChartView('diff')">{{ t('compare.view_diff') }}</button>
              </div>
              <div class="btn-group btn-group-sm" role="group" :aria-label="t('compare.x_axis')">
                <button type="button" class="btn" :class="xAxis === 'distance' ? 'btn-warning' : 'btn-outline-secondary'" :aria-pressed="xAxis === 'distance'" @click="setXAxis('distance')">{{ t('compare.x_distance') }}</button>
                <button type="button" class="btn" :class="xAxis === 'time' ? 'btn-warning' : 'btn-outline-secondary'" :aria-pressed="xAxis === 'time'" @click="setXAxis('time')">{{ t('compare.x_time') }}</button>
              </div>
            </span>
          </div>
          <div class="card-body">
            <div class="range-chips d-flex flex-wrap gap-2 align-items-center mb-2">
              <span v-if="finalGapText" class="range-chip" :style="finalGapStyle"><i class="fa-regular fa-clock" aria-hidden="true"></i><strong :style="{ color: 'inherit' }">{{ finalGapText }}</strong></span>
              <span v-if="raceGapText" class="range-chip"><i class="fa-solid fa-person-running" aria-hidden="true"></i><strong>{{ raceGapText }}</strong></span>
              <span class="range-chip"><i class="fa-solid fa-route" aria-hidden="true"></i><strong>{{ t('compare.common_length', { km: (data.common.distance_m / 1000).toFixed(1) }) }}</strong></span>
              <button v-if="zoom && selection" type="button" class="btn btn-sm btn-outline-secondary py-0" @click="resetZoom"><i class="fa-solid fa-magnifying-glass-minus me-1" aria-hidden="true"></i>{{ t('compare.zoom_reset') }}</button>
            </div>
            <p class="small text-body-secondary mb-2">{{ t('compare.delta_hint', { a: labelA, b: labelB }) }}<template v-if="chartView === 'diff'"> {{ t('compare.view_diff_hint', { a: labelA, b: labelB }) }}</template> {{ t('compare.select_hint') }}</p>
            <div class="chart-group">
              <div class="chart-group-header">
                <span class="legend-pill legend-pill-static">
                  <i class="fa-solid fa-stopwatch legend-icon text-warning" aria-hidden="true"></i>{{ t('compare.gap_title') }}
                </span>
              </div>
              <div class="compare-chart compare-chart-sm"><canvas ref="gapCanvas"></canvas></div>
            </div>
            <div v-for="ch in channels" :key="ch.key" class="chart-group">
              <div class="chart-group-header">
                <span class="legend-pill legend-pill-static">
                  <i :class="`fa-solid ${CHANNEL_ICON[ch.key]} legend-icon`" :style="{ color: CHANNEL_DEF[ch.key]?.color }" aria-hidden="true"></i>{{ ch.label }}
                </span>
              </div>
              <div class="compare-chart compare-chart-sm"><canvas :ref="(el) => setCanvas(ch.key, el)"></canvas></div>
            </div>
          </div>
        </div>

        <div class="card shadow-sm border-0 mt-3">
          <div class="card-header activity-card-header d-flex align-items-center justify-content-between gap-2">
            <h3 class="h6 mb-0 d-flex align-items-center gap-2">
              <i class="fa-solid fa-table-list text-warning" aria-hidden="true"></i>
              <span>{{ t('compare.stats_title') }}</span>
            </h3>
          </div>
          <div class="table-responsive">
            <table class="table table-sm mb-0 align-middle w-auto compare-table">
              <thead>
                <tr>
                  <th>
                    <button type="button" class="btn btn-sm btn-outline-secondary py-0" :title="t('compare.swap')" :aria-label="t('compare.swap')" @click="swap">
                      <i class="fa-solid fa-right-left" aria-hidden="true"></i>
                    </button>
                  </th>
                  <th :style="{ color: COLOR_A }" :title="sideTitle(data.a)">A</th>
                  <th :style="{ color: COLOR_B }" :title="sideTitle(data.b)">B</th>
                  <th>{{ t('compare.diff') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>{{ t('compare.name') }}</td>
                  <td class="compare-name" :title="data.a.name">{{ data.a.name }}</td>
                  <td class="compare-name" :title="data.b.name">{{ data.b.name }}</td>
                  <td></td>
                </tr>
                <tr v-if="data.a.gear || data.b.gear">
                  <td>{{ t('compare.gear') }}</td>
                  <td class="compare-name" :title="data.a.gear || ''">{{ data.a.gear || '–' }}</td>
                  <td class="compare-name" :title="data.b.gear || ''">{{ data.b.gear || '–' }}</td>
                  <td class="text-body-secondary">{{ data.a.gear && data.b.gear && data.a.gear !== data.b.gear ? t('compare.differs') : '' }}</td>
                </tr>
                <tr v-if="data.a.device || data.b.device">
                  <td>{{ t('compare.device') }}</td>
                  <td class="compare-name" :title="data.a.device || ''">{{ data.a.device || '–' }}</td>
                  <td class="compare-name" :title="data.b.device || ''">{{ data.b.device || '–' }}</td>
                  <td class="text-body-secondary">{{ data.a.device && data.b.device && data.a.device !== data.b.device ? t('compare.differs') : '' }}</td>
                </tr>
                <tr v-if="dateRow">
                  <td>{{ dateRow.label }}</td><td>{{ dateRow.a }}</td><td>{{ dateRow.b }}</td>
                  <td class="text-body-secondary">{{ dateRow.gap }}</td>
                </tr>
                <tr v-for="r in weatherRows" :key="`m-${r.label}`">
                  <td>{{ r.label }}</td><td>{{ r.a }}</td><td>{{ r.b }}</td><td class="text-body-secondary">{{ r.diff }}</td>
                </tr>
                <tr class="table-light"><th colspan="4" class="small text-uppercase">
                  {{ commonTitle }}
                  <button v-if="selection" type="button" class="btn btn-sm btn-outline-secondary py-0 ms-2 text-uppercase" @click="clearSelection">{{ t('compare.clear_selection') }}</button>
                </th></tr>
                <tr v-for="r in commonRows" :key="`c-${r.label}`">
                  <td>{{ r.label }}</td><td>{{ r.a }}</td><td>{{ r.b }}</td><td class="fw-semibold" :style="{ color: diffColor(r) }"><span v-if="!diffColor(r)" class="text-body-secondary">{{ r.diff }}</span><template v-else>{{ r.diff }}</template></td>
                </tr>
                <tr class="table-light"><th colspan="4" class="small text-uppercase">{{ t('compare.stats_whole') }}</th></tr>
                <tr v-for="r in wholeRows" :key="`w-${r.label}`">
                  <td>{{ r.label }}</td><td>{{ r.a }}</td><td>{{ r.b }}</td><td class="fw-semibold" :style="{ color: diffColor(r) }"><span v-if="!diffColor(r)" class="text-body-secondary">{{ r.diff }}</span><template v-else>{{ r.diff }}</template></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </template>
  </div>
</template>

<style scoped>
.compare-map { height: 340px; }
/* Carte épinglée sous la navbar `fixed-top` (hauteur réelle dans --navbar-h), un peu
   moins haute pour laisser voir les graphiques qui défilent dessous. */
.compare-map-pinned {
  position: sticky;
  top: var(--navbar-h, 4rem);
  z-index: 3;
}
.compare-map-pinned .compare-map { height: min(340px, 38vh); }
/* En-tête des courbes collé sous la carte épinglée (`top` posé en ligne) ; opaque, sinon
   les graphiques transparaissent sous son dégradé. */
.compare-charts-header-pinned {
  position: sticky;
  z-index: 2;
  background-color: var(--bs-body-bg);
}
@media (max-width: 575.98px) { .compare-map-pinned .compare-map { height: min(260px, 32vh); } }
.compare-table { margin-left: 0.75rem; }
.compare-table td.compare-name { max-width: 11rem; overflow: hidden; text-overflow: ellipsis; font-weight: 600; }
.compare-table th, .compare-table td { padding-left: 0.9rem; padding-right: 0.9rem; white-space: nowrap; }
.compare-chart { position: relative; height: 200px; }
.compare-chart canvas { touch-action: pan-y; }
.compare-chart-sm { height: 170px; }
@media (max-width: 575.98px) { .compare-chart { height: 170px; } }
.legend-dot { display: inline-block; width: 10px; height: 10px; border-radius: 50%; }
.range-chips { font-size: 0.85rem; }
.range-chip {
  display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.2rem 0.6rem;
  border-radius: 999px; background: rgba(108, 117, 125, 0.1); color: #495057;
  font-variant-numeric: tabular-nums;
}
.range-chip strong { font-weight: 600; color: var(--bs-body-color); }
.legend-pill {
  display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.05rem 0.45rem;
  border-radius: 999px; background: rgba(0, 0, 0, 0.03); border: 1px solid var(--bs-border-color-translucent);
  color: #495057; font-size: 0.72rem; line-height: 1.5; user-select: none;
}
.legend-icon { font-size: 0.85rem; line-height: 1; flex-shrink: 0; }
.chart-group { border-radius: 0.5rem; padding: 0.5rem; position: relative; }
.chart-group-header {
  padding: 0.35rem 0.5rem; margin-bottom: 0.4rem; border-radius: 0.4rem;
  background: rgba(108, 117, 125, 0.04); border: 1px solid var(--bs-border-color-translucent);
}
@media (min-width: 768px) {
  .card-header :deep(.map-dropdown-btn > button) { width: 12rem; justify-content: space-between; }
}
</style>
