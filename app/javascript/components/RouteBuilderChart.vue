<script setup lang="ts">
import RouteSurfaceBar from './RouteSurfaceBar.vue'
import { surfaceStore } from '../stores/surfaceStore'
import { SURFACE_COLORS, WAY_COLORS } from '../surfaces'
import { themeChart } from '../chartTheme'
import { ref, computed, watch, nextTick, useTemplateRef } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { selectionStore } from '../stores/selectionStore'
import { sunStore } from '../stores/sunStore'
import { windStore } from '../stores/windStore'
import { supplyStore } from '../stores/supplyStore'
import { closureStore } from '../stores/closureStore'
import { closureLabel } from '../roadClosures'
import { weatherStore } from '../stores/weatherStore'
import { WEATHER_COLORS } from '../weatherExposure'
import { WIND_COLORS } from '../windExposure'
import { SUN_COLORS } from '../sunExposure'
import { placesStore } from '../stores/placesStore'
import {
  haversine, colorForGrade, geomIdxForKm,
  computeSegmentGrades, formatDuration,
} from '../routeHelpers'
import { useAthleteState } from '../composables/useAthleteState'
import { estimateRouteLoad } from '../routeLoad'
import { dayStartsIdx, daySpans, type DaySpan } from '../trip'
import { FEAS_COLOR } from '../composables/useTrainingPlan'

// `noSurfaceBand` : graphique de l'export image, qui n'a pas de légende pour la lire.
const props = defineProps<{ simplified?: boolean; noSurfaceBand?: boolean }>()

// TSS estimé de l'itinéraire ENTIER (comme le temps estimé voisin, et non la
// sélection) : la barre mobile remplace le panneau latéral. Null = non estimable
// (visiteur non connecté, compte sans activité) → pastille masquée.
const { athlete } = useAthleteState()
const routeLoad = computed(() => {
  if (!athlete.value) return null
  return estimateRouteLoad(
    {
      distanceM: routeStore.distanceM.value,
      elevGainM: routeStore.elevGainM.value,
      speedKmh: routeStore.effectiveSpeedKmh.value,
      sport: routeStore.sport.value,
    },
    athlete.value,
  )
})

const chartEl = useTemplateRef('chartEl')
// Calque du curseur (survol, lieu pointé), posé sur le graphique : suivre la souris ne doit
// pas redessiner le profil, trop coûteux sur un long tracé.
const cursorEl = useTemplateRef('cursorEl')
// Position de la souris ou du doigt sur le graphique, pour l'infobulle.
let pointer: { x: number; y: number } | null = null
let chartInstance: any = null
let segmentColors: string[] = []
let segmentGrades: (number | null)[] = []
let chartDrag: { startPx: number; currentPx: number } | null = null
let chartHandleDrag: { fixedKm: number } | null = null
let chartSelectionWiredEl: Element | null = null
let wheelRafPending = false
let pendingWheel: { px: number; deltaY: number } | null = null
// Gestes tactiles (mobile)
let pinch: { idA: number; idB: number; vA: number; vB: number } | null = null
let touchSelect: { id: number; startPx: number; moved: boolean; day: DaySpan | null } | null = null
let touchHandle: { id: number; fixedKm: number } | null = null
const HANDLE_TOL_PX = 8
const TOUCH_HANDLE_TOL_PX = 14
const TOUCH_TAP_TOL_PX = 8

const emit = defineEmits<{
  'fly-to': [lng: number, lat: number]
  'zoom-to': [lng: number, lat: number]
  'hover-end': []
  'fit-to-selection': []
  'open-selection-in-komoot': []
  'propose-alternatives': []
  'collapse': []
  'open-day': [routeId: number]
}>()

// ─── Computed ─────────────────────────────────────────────────────────────────

const chartStats = computed(() => {
  const range = selectionStore.selectionRange.value
  if (range && selectionStore.cumDistKm.length && routeStore.geometry.value.length >= 2) {
    const i0 = geomIdxForKm(range.startKm, selectionStore.cumDistKm)
    const i1 = geomIdxForKm(range.endKm, selectionStore.cumDistKm)
    const lo = Math.min(i0, i1)
    const hi = Math.max(i0, i1)
    if (hi - lo >= 1) {
      let dist = 0
      for (let i = lo + 1; i <= hi; i++) {
        dist += haversine(routeStore.geometry.value[i - 1], routeStore.geometry.value[i])
      }
      let gain = 0, loss = 0
      for (let i = lo + 1; i <= hi; i++) {
        const a = routeStore.geometry.value[i - 1][2]
        const b = routeStore.geometry.value[i][2]
        if (a == null || b == null) continue
        const d = b - a
        if (d > 0) gain += d; else loss += -d
      }
      return { distance: dist, gain, loss, avgGrade: dist > 0 ? ((gain - loss) / dist) * 100 : 0, isSelection: true }
    }
  }
  return {
    distance: routeStore.distanceM.value,
    gain: routeStore.elevGainM.value,
    loss: routeStore.elevLossM.value,
    avgGrade: routeStore.distanceM.value > 0
      ? ((routeStore.elevGainM.value - routeStore.elevLossM.value) / routeStore.distanceM.value) * 100
      : 0,
    isSelection: false,
  }
})

// ─── Segment colours ──────────────────────────────────────────────────────────

function recomputeSegmentColors() {
  const grades = computeSegmentGrades(routeStore.geometry.value)
  segmentColors = grades.map((g) => (g == null ? '#9ca3af' : colorForGrade(g)))
  segmentGrades = grades
}

// ─── Chart plugins ────────────────────────────────────────────────────────────

// Sommets visibles en pixels, au plus quatre par demi-pixel de large (entrée, minimum,
// maximum, sortie) : un long tracé a bien plus de points que le graphique de colonnes.
function profilePixels(chart: any): { x: number; y: number; i: number }[] {
  const ds = chart.data.datasets[0]?.data
  if (!ds || ds.length < 2) return []
  const xScale = chart.scales.x
  const yScale = chart.scales.y
  const from = Math.max(0, geomIdxForKm(xScale.min, selectionStore.cumDistKm) - 1)
  const to = Math.min(ds.length - 1, geomIdxForKm(xScale.max, selectionStore.cumDistKm) + 1)
  const out: { x: number; y: number; i: number }[] = []
  let bucket: typeof out = []
  let column = NaN
  const flush = () => {
    if (!bucket.length) return
    let lo = bucket[0], hi = bucket[0]
    for (const p of bucket) {
      if (p.y < lo.y) lo = p
      if (p.y > hi.y) hi = p
    }
    for (const p of [...new Set([bucket[0], lo, hi, bucket[bucket.length - 1]])].sort((a, b) => a.i - b.i)) out.push(p)
    bucket = []
  }
  for (let i = from; i <= to; i++) {
    const x = xScale.getPixelForValue(ds[i].x)
    const c = Math.floor(x * 2)
    if (c !== column) { flush(); column = c }
    bucket.push({ x, y: yScale.getPixelForValue(ds[i].y), i })
  }
  flush()
  return out
}

// Appelle `draw` une fois par plage de même couleur de pente.
function forEachColorRun(pts: { x: number; y: number; i: number }[], draw: (color: string, run: typeof pts) => void) {
  let start = 0
  for (let k = 1; k < pts.length; k++) {
    const color = segmentColors[pts[k].i - 1]
    if (k + 1 < pts.length && segmentColors[pts[k + 1].i - 1] === color) continue
    draw(color || '#198754', pts.slice(start, k + 1))
    start = k
  }
}

function clipToArea(ctx: CanvasRenderingContext2D, area: any, margin = 0) {
  ctx.beginPath()
  ctx.rect(area.left - margin, area.top - margin, area.right - area.left + 2 * margin, area.bottom - area.top + 2 * margin)
  ctx.clip()
}

const gradeFillPlugin = {
  id: 'routeGradeFill',
  beforeDatasetsDraw(chart: any) {
    if (!segmentColors.length) return
    const { ctx, chartArea } = chart
    ctx.save()
    clipToArea(ctx, chartArea)
    forEachColorRun(profilePixels(chart), (color, run) => {
      ctx.fillStyle = color + '66'
      ctx.beginPath()
      ctx.moveTo(run[0].x, chartArea.bottom)
      for (const p of run) ctx.lineTo(p.x, p.y)
      ctx.lineTo(run[run.length - 1].x, chartArea.bottom)
      ctx.closePath()
      ctx.fill()
    })
    ctx.restore()
  },
}

// Le trait du profil, par-dessus les aplats et la sélection (Chart.js ne le trace pas).
const profileLinePlugin = {
  id: 'routeProfileLine',
  beforeDatasetsDraw(chart: any) {
    const { ctx, chartArea } = chart
    ctx.save()
    clipToArea(ctx, chartArea, 1)
    ctx.lineWidth = 1.5
    ctx.lineJoin = 'round'
    forEachColorRun(profilePixels(chart), (color, run) => {
      ctx.strokeStyle = color
      ctx.beginPath()
      ctx.moveTo(run[0].x, run[0].y)
      for (const p of run) ctx.lineTo(p.x, p.y)
      ctx.stroke()
    })
    ctx.restore()
  },
}

// États soleil / ombre alignés sur le tracé courant, ou null (mode inactif, calcul en cours).
function currentSunStates() {
  const st = sunStore.needed.value ? sunStore.states.value : null
  return st && st.length === routeStore.geometry.value.length ? st : null
}

function currentWeatherStates() {
  const st = weatherStore.needed.value ? weatherStore.states.value : null
  return st && st.length === routeStore.geometry.value.length ? st : null
}

function currentWindStates() {
  const st = windStore.needed.value ? windStore.states.value : null
  return st && st.length === routeStore.geometry.value.length ? st : null
}

// Revêtement par arête du tracé courant, ou null (bande masquée, calcul en cours).
function currentSurfaces() {
  const classes = surfaceStore.chartBand.value && !props.noSurfaceBand ? surfaceStore.classes.value : null
  return classes && classes.length === routeStore.geometry.value.length - 1 ? classes.map((c) => c.surface) : null
}

// Type de voie par arête du tracé courant, ou null (bande masquée, calcul en cours).
function currentWays() {
  const classes = surfaceStore.wayBand.value && !props.noSurfaceBand ? surfaceStore.classes.value : null
  return classes && classes.length === routeStore.geometry.value.length - 1 ? classes.map((c) => c.way) : null
}

// Bandes au pied du graphique, de bas en haut : revêtement, type de voie, soleil / ombre puis vent. Cumulables.
function bandLayers(): string[][] {
  const layers: string[][] = []
  const surfaces = currentSurfaces()
  // Une couleur par sommet, comme les autres bandes : la dernière arête est reconduite.
  if (surfaces) layers.push([...surfaces, surfaces[surfaces.length - 1]].map((s) => SURFACE_COLORS[s]))
  const ways = currentWays()
  if (ways) layers.push([...ways, ways[ways.length - 1]].map((w) => WAY_COLORS[w]))
  const sun = currentSunStates()
  if (sun) layers.push(sun.map((s) => SUN_COLORS[s]))
  const wind = currentWindStates()
  if (wind) layers.push(wind.map((s) => WIND_COLORS[s]))
  const weather = currentWeatherStates()
  if (weather) layers.push(weather.map((s) => WEATHER_COLORS[s]))
  return layers
}

// Trous de ravitaillement : un liseré orangé en haut du graphique sur les tronçons sans eau
// ni commerce (cf. resupply.ts). Absent tant que les lieux ne sont pas chargés.
const supplyGapPlugin = {
  id: 'routeSupplyGaps',
  beforeDatasetsDraw(chart: any) {
    const gaps = supplyStore.analysis.value?.gaps
    if (!gaps?.length) return
    const { ctx, chartArea } = chart
    const xScale = chart.scales.x
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    for (const g of gaps) {
      const x0 = xScale.getPixelForValue(g.fromM / 1000)
      const x1 = xScale.getPixelForValue(g.toM / 1000)
      ctx.fillStyle = 'rgba(245, 158, 11, 0.10)'
      ctx.fillRect(x0, chartArea.top, x1 - x0, chartArea.bottom - chartArea.top)
      ctx.fillStyle = 'rgba(245, 158, 11, 0.9)'
      ctx.fillRect(x0, chartArea.top, Math.max(1, x1 - x0), 3)
    }
    ctx.restore()
  },
}

// Voyage (itinéraire principal) : les jalons qui séparent les jours. Réglage d'appareil.
const DAYS_KEY = 'routeChartDays'
const DAY_COLOR = '#7c3aed'
const daysOn = ref(localStorage.getItem(DAYS_KEY) !== '0')

const tripSpans = computed<DaySpan[]>(() => {
  const days = routeStore.tripDays.value
  const geom = routeStore.geometry.value
  if (!days || !daysOn.value || geom.length < 2) return []
  const cum = [0]
  for (let i = 1; i < geom.length; i++) cum.push(cum[i - 1] + haversine(geom[i - 1], geom[i]) / 1000)
  return daySpans(days.cuts, cum, geom)
})

function dayName(day: number): string {
  const wps = routeStore.waypoints.value
  const title = wps[dayStartsIdx(wps)[day]]?.stage?.title
  const name = t('routes.trip.day', { day: day + 1 })
  return title ? `${name} – ${title}` : name
}

// Un jour sur deux est teinté, pour les distinguer même sans regarder les jalons.
const dayTintPlugin = {
  id: 'routeDayTint',
  beforeDatasetsDraw(chart: any) {
    const { ctx, chartArea } = chart
    const xScale = chart.scales.x
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    ctx.fillStyle = DAY_COLOR + '14'
    for (const s of tripSpans.value) {
      if (s.day % 2 === 0) continue
      const x0 = xScale.getPixelForValue(s.fromKm)
      ctx.fillRect(x0, chartArea.top, xScale.getPixelForValue(s.toKm) - x0, chartArea.bottom - chartArea.top)
    }
    ctx.restore()
  },
}

// Itinéraire enregistré d'un jour (même règle que la fenêtre du voyage), s'il existe.
const savedDay = (day: number) => routeStore.savedDays.value.find((d) => d.share_token && d.position === day)

// Zones cliquables des étiquettes, telles que dessinées en dernier.
let dayHits: { x: number; y: number; w: number; h: number; span: DaySpan }[] = []
const TOUCH_LABEL_TOL_PX = 8

function dayLabelAt(x: number, y: number, tol = 0): DaySpan | null {
  return dayHits.find((h) => x >= h.x - tol && x <= h.x + h.w + tol && y >= h.y - tol && y <= h.y + h.h + tol)?.span ?? null
}

// Ouvre le jour ; tant qu'il n'est pas enregistré, sélectionne son tronçon.
function openDay(span: DaySpan) {
  const saved = savedDay(span.day)
  if (saved) { emit('open-day', saved.id); return }
  selectionStore.selectionRange.value = { startKm: span.fromKm, endKm: span.toKm }
  selectionStore.selectionPinned.value = true
  chartInstance?.draw()
  emit('fit-to-selection')
}

// Trait à chaque jalon et étiquette au milieu de la partie visible du jour, aussi détaillée
// que sa largeur le permet.
const dayMarkerPlugin = {
  id: 'routeDayMarkers',
  afterDatasetsDraw(chart: any) {
    dayHits = []
    const spans = tripSpans.value
    if (!spans.length) return
    const { ctx, chartArea } = chart
    const xScale = chart.scales.x
    ctx.save()
    ctx.font = '600 11px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const s of spans) {
      const x0 = xScale.getPixelForValue(s.fromKm)
      const x1 = xScale.getPixelForValue(s.toKm)
      if (s !== spans[0] && x0 >= chartArea.left && x0 <= chartArea.right) {
        ctx.strokeStyle = DAY_COLOR
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(x0, chartArea.top)
        ctx.lineTo(x0, chartArea.bottom)
        ctx.stroke()
      }
      const a = Math.max(x0, chartArea.left)
      const b = Math.min(x1, chartArea.right)
      const short = t('routes.trip.day_short', { day: s.day + 1 })
      const km = `${short} · ${Math.round(s.toKm - s.fromKm)} km`
      // Le chevron signale un jour qui s'ouvre.
      const more = savedDay(s.day) ? ' ›' : ''
      const label = [`${km} · +${Math.round(s.gain)} m`, km, short]
        .map((l) => l + more)
        .find((l) => ctx.measureText(l).width + 14 <= b - a)
      if (!label) continue
      const w = ctx.measureText(label).width + 10
      // Sous les liserés du ravitaillement et des fermetures.
      const y = Math.max(0, Math.min(chartArea.top + 9, chartArea.bottom - 16))
      ctx.fillStyle = DAY_COLOR
      ctx.beginPath()
      ctx.roundRect((a + b - w) / 2, y, w, 16, 4)
      ctx.fill()
      ctx.fillStyle = '#fff'
      ctx.fillText(label, (a + b) / 2, y + 8.5)
      dayHits.push({ x: (a + b - w) / 2, y, w, h: 16, span: s })
    }
    ctx.restore()
  },
}

// Fermetures saisonnières : un liseré rouge (orangé si les dates sont estimées) sous celui du
// ravitaillement, sur les tronçons concernés (cf. roadClosures.ts).
const closurePlugin = {
  id: 'routeClosures',
  beforeDatasetsDraw(chart: any) {
    const hits = closureStore.hits.value
    if (!hits?.length) return
    const { ctx, chartArea } = chart
    const xScale = chart.scales.x
    ctx.save()
    ctx.beginPath()
    ctx.rect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top)
    ctx.clip()
    for (const h of hits) {
      const x0 = xScale.getPixelForValue(h.fromM / 1000)
      const x1 = xScale.getPixelForValue(h.toM / 1000)
      ctx.fillStyle = h.level === 'closed' ? 'rgba(214, 40, 40, 0.95)' : 'rgba(245, 158, 11, 0.95)'
      ctx.fillRect(x0, chartArea.top + 4, Math.max(2, x1 - x0), 3)
    }
    ctx.restore()
  },
}

const SUN_BAND_PX = 6
const bandsReserve = () => {
  const n = bandLayers().length
  return n ? n * (SUN_BAND_PX + 1) + 3 : 0
}
const sunBandPlugin = {
  id: 'routeSunBand',
  // Place réservée sous le graphique (axe compris) : les bandes ne recouvrent pas le profil.
  beforeLayout(chart: any) {
    const pad = chart.options.layout?.padding
    if (pad && typeof pad === 'object') pad.bottom = bandsReserve()
  },
  afterDraw(chart: any) {
    const layers = bandLayers()
    const ds = chart.data.datasets[0]?.data
    if (!layers.length || !ds) return
    const { ctx, chartArea } = chart
    const xScale = chart.scales.x
    ctx.save()
    layers.forEach((st, layer) => {
      if (ds.length !== st.length) return
      const y = chart.height - SUN_BAND_PX * (layer + 1) - layer - 2
      let j = 0
      while (j < ds.length - 1) {
        let k = j + 1
        while (k < ds.length - 1 && st[k] === st[j]) k++
        const x0 = xScale.getPixelForValue(ds[j].x)
        const x1 = xScale.getPixelForValue(ds[k].x)
        if (x1 >= chartArea.left && x0 <= chartArea.right) {
          ctx.fillStyle = st[j]
          const a = Math.max(x0, chartArea.left)
          const b = Math.min(x1, chartArea.right)
          ctx.fillRect(a, y, Math.max(1, b - a), SUN_BAND_PX)
        }
        j = k
      }
    })
    ctx.restore()
  },
}

// Heure de passage au point i (départ + temps de parcours, pente comprise), comme le calcul.
function passageTime(i: number): string | null {
  const s = routeStore.passageSeconds.value[i]
  if (s == null) return null
  const d = new Date(sunStore.departure.value.valueOf() + s * 1000)
  // Voyage : l'heure seule ne dirait pas quel jour.
  return d.toLocaleTimeString([], { ...(routeStore.tripDays.value ? { weekday: 'short' as const } : {}), hour: '2-digit', minute: '2-digit' })
}

function drawDot(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.setLineDash([])
  ctx.beginPath()
  ctx.arc(x, y, 5, 0, Math.PI * 2)
  ctx.fillStyle = color
  ctx.fill()
  ctx.lineWidth = 2
  ctx.strokeStyle = '#fff'
  ctx.stroke()
}

// Trait pointillé vertical et pastille sur le profil, au kilomètre donné.
function drawCursor(ctx: CanvasRenderingContext2D, km: number, idx: number, color: string, stroke: string) {
  const { chartArea, scales } = chartInstance
  const x = scales.x.getPixelForValue(km)
  if (x < chartArea.left || x > chartArea.right) return
  ctx.save()
  ctx.strokeStyle = stroke
  ctx.lineWidth = 1.5
  ctx.setLineDash([4, 3])
  ctx.beginPath()
  ctx.moveTo(x, chartArea.top)
  ctx.lineTo(x, chartArea.bottom)
  ctx.stroke()
  const ele = routeStore.geometry.value[idx]?.[2]
  if (ele != null) drawDot(ctx, x, scales.y.getPixelForValue(ele), color)
  ctx.restore()
}

// Sommet le plus proche du pointeur, les bandes et l'axe sous le tracé compris.
function pointerIdx(): number | null {
  if (!pointer || !chartInstance) return null
  const cum = selectionStore.cumDistKm
  const a = chartInstance.chartArea
  const { x, y } = pointer
  if (!cum.length || x < a.left || x > a.right || y < a.top || y > chartInstance.height) return null
  const km = chartInstance.scales.x.getValueForPixel(x)
  const i = geomIdxForKm(km, cum)
  return i > 0 && km - cum[i - 1] < cum[i] - km ? i - 1 : i
}

function drawOverlay() {
  const canvas = cursorEl.value as HTMLCanvasElement | null
  if (!canvas || !chartInstance) return
  const { width, height } = chartInstance
  const dpr = chartInstance.currentDevicePixelRatio || 1
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    canvas.style.height = `${height}px`
  }
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const cum = selectionStore.cumDistKm
  const hover = selectionStore.hoverIdx.value
  if (hover != null && hover < cum.length && routeStore.geometry.value[hover]?.[2] != null) {
    drawCursor(ctx, cum[hover], hover, '#fc4c02', 'rgba(252, 76, 2, 0.65)')
  }
  const placeKm = placesStore.placeHoverKm ?? placesStore.placeSelectedKm
  if (placeKm != null) drawCursor(ctx, placeKm, geomIdxForKm(placeKm, cum), '#0d6efd', '#0d6efd')

  const i = pointerIdx()
  const ele = i == null ? null : routeStore.geometry.value[i]?.[2]
  if (i != null && ele != null) {
    drawDot(ctx, chartInstance.scales.x.getPixelForValue(cum[i]), chartInstance.scales.y.getPixelForValue(ele), segmentColors[i] || '#198754')
  }
  showTooltip(i)
}

const cursorPlugin = {
  id: 'routeCursor',
  afterDraw() { drawOverlay() },
}

function movePointer(clientX: number, clientY: number) {
  const canvas = chartEl.value as HTMLCanvasElement
  const r = canvas.getBoundingClientRect()
  pointer = { x: clientX - r.left, y: clientY - r.top }
  drawOverlay()
}

function leavePointer() {
  pointer = null
  drawOverlay()
}

function drawChartFlag(ctx: CanvasRenderingContext2D, area: any, x: number, kind: 'start' | 'end') {
  const fw = 12, fh = 9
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

const selectionRectPlugin = {
  id: 'routeSelectionRect',
  beforeDatasetsDraw(chart: any) {
    const { ctx, chartArea } = chart
    let x1: number, x2: number
    if (chartDrag) {
      x1 = chartDrag.startPx; x2 = chartDrag.currentPx
    } else if (selectionStore.selectionRange.value) {
      x1 = chart.scales.x.getPixelForValue(selectionStore.selectionRange.value.startKm)
      x2 = chart.scales.x.getPixelForValue(selectionStore.selectionRange.value.endKm)
    } else { return }
    const xMin = Math.max(chartArea.left, Math.min(x1, x2))
    const xMax = Math.min(chartArea.right, Math.max(x1, x2))
    if (xMax <= xMin) return
    ctx.save()
    ctx.fillStyle = 'rgba(0, 180, 216, 0.22)'
    ctx.fillRect(xMin, chartArea.top, xMax - xMin, chartArea.bottom - chartArea.top)
    ctx.strokeStyle = '#00b4d8'
    ctx.lineWidth = 1
    ctx.strokeRect(xMin + 0.5, chartArea.top + 0.5, xMax - xMin - 1, chartArea.bottom - chartArea.top - 1)
    ctx.restore()
  },
  afterDatasetsDraw(chart: any) {
    if (!selectionStore.selectionRange.value) return
    const { ctx, chartArea } = chart
    const lo = Math.min(selectionStore.selectionRange.value.startKm, selectionStore.selectionRange.value.endKm)
    const hi = Math.max(selectionStore.selectionRange.value.startKm, selectionStore.selectionRange.value.endKm)
    const pxLo = Math.max(chartArea.left, Math.min(chartArea.right, chart.scales.x.getPixelForValue(lo)))
    const pxHi = Math.max(chartArea.left, Math.min(chartArea.right, chart.scales.x.getPixelForValue(hi)))
    drawChartFlag(ctx, chartArea, pxLo, 'start')
    drawChartFlag(ctx, chartArea, pxHi, 'end')
  },
}

// ─── Chart render ─────────────────────────────────────────────────────────────

async function render() {
  if (!routeStore.hasGeometry.value) return
  const { Chart, registerables } = await import('chart.js')
  themeChart(Chart)
  Chart.register(...registerables)
  if (!chartEl.value) await nextTick()
  if (!chartEl.value) return
  destroy()
  recomputeSegmentColors()
  let cumDist = 0
  const points = [{ x: 0, y: routeStore.geometry.value[0][2] ?? 0 }]
  const cumDistKm = [0]
  for (let i = 1; i < routeStore.geometry.value.length; i++) {
    cumDist += haversine(routeStore.geometry.value[i - 1], routeStore.geometry.value[i])
    const km = cumDist / 1000
    cumDistKm.push(km)
    points.push({ x: km, y: routeStore.geometry.value[i][2] ?? points[points.length - 1].y })
  }
  selectionStore.cumDistKm = cumDistKm

  chartInstance = new Chart(chartEl.value.getContext('2d'), {
    type: 'line',
    data: {
      datasets: [{
        label: t('routes.altitude'),
        data: points,
        // Le profil est tracé par les plugins, réduit à la largeur disponible.
        showLine: false,
        pointRadius: 0,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      parsing: false,
      layout: { padding: { bottom: 0 } },
      // Survol et infobulle sont gérés ici (calque du curseur) : Chart.js redessinerait tout.
      events: [],
      scales: {
        x: {
          type: 'linear',
          min: 0,
          max: cumDistKm[cumDistKm.length - 1],
          title: { display: false },
          ticks: { maxTicksLimit: 8, font: { size: 10 } },
        },
        y: {
          title: { display: true, text: t('routes.y_m'), font: { size: 10 } },
          ticks: {
            stepSize: (() => {
              const alts = points.map((p) => p.y).filter((v) => v != null)
              const range = Math.max(...alts) - Math.min(...alts)
              return range >= 150 ? 100 : undefined
            })(),
            maxTicksLimit: 20,
            font: { size: 10 },
          },
          grid: { lineWidth: 1 },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false },
      },
    },
    plugins: [dayTintPlugin, supplyGapPlugin, closurePlugin, gradeFillPlugin, sunBandPlugin, dayMarkerPlugin, selectionRectPlugin, profileLinePlugin, cursorPlugin],
  })
  attachInteractionOnce(chartEl.value)
}

let tooltipEl: HTMLDivElement | null = null

// Infobulle du graphique : réglage d'appareil, gardé en localStorage.
const TOOLTIP_KEY = 'routeChartTooltip'
const tooltipOn = ref(localStorage.getItem(TOOLTIP_KEY) !== '0')
watch(tooltipOn, (on) => {
  localStorage.setItem(TOOLTIP_KEY, on ? '1' : '0')
  if (!on && tooltipEl) tooltipEl.style.opacity = '0'
})

function tooltipLines(i: number): string[] {
  const geom = routeStore.geometry.value
  const alt = Math.round(chartInstance.data.datasets[0].data[i].y)
  const grade = segmentGrades[i] != null ? segmentGrades[i] : segmentGrades[Math.max(0, i - 1)]
  const out = [`${t('routes.altitude')}: ${alt} m`]
  const km = selectionStore.cumDistKm[i]
  const day = tripSpans.value.find((s) => km <= s.toKm)
  if (day) out.unshift(dayName(day.day))
  const time = passageTime(i)
  if (time) out.push(t('routes.tooltip.passage', { time }))
  if (grade != null) {
    const sign = grade > 0 ? '+' : ''
    out.push(`${t('routes.grade')}: ${sign}${(grade as number).toFixed(1)}%`)
  }
  const st = currentSunStates()
  if (st) out.push(`${t('routes.tooltip.sun')}: ${t(`routes.sun.state_${st[i]}`)}`)
  const wind = currentWindStates()
  if (wind) out.push(`${t('routes.tooltip.wind')}: ${t(`routes.wind.state_${wind[i]}`)}`)
  const weather = currentWeatherStates()
  if (weather) {
    const temp = weatherStore.exposure.value?.temps[i]
    out.push(`${t('routes.tooltip.weather')}: ${t(`routes.weather.state_${weather[i]}`)}${temp != null ? ` · ${Math.round(temp)} °C` : ''}`)
  }
  const classes = surfaceStore.classes.value
  const edge = classes?.length === geom.length - 1 ? classes[Math.min(i, classes.length - 1)] : null
  if (edge && !props.noSurfaceBand) {
    if (surfaceStore.chartBand.value) out.push(`${t('routes.surface.layer')}: ${t(`routes.surface.${edge.surface}`)}`)
    if (surfaceStore.wayBand.value) out.push(`${t('routes.tooltip.way')}: ${t(`routes.surface.way_${edge.way}`)}`)
  }
  const distM = km * 1000
  const closure = closureStore.hits.value?.find((h) => distM >= h.fromM && distM <= h.toM)
  if (closure) out.push(`${t('routes.tooltip.closure')}: ${closureLabel(closure)}`)
  return out
}

function showTooltip(i: number | null) {
  if (!tooltipOn.value || i == null) {
    if (tooltipEl) tooltipEl.style.opacity = '0'
    return
  }
  if (!tooltipEl) {
    tooltipEl = document.createElement('div')
    tooltipEl.className = 'elevation-tooltip'
    Object.assign(tooltipEl.style, {
      position: 'fixed', zIndex: '2000', pointerEvents: 'none', padding: '6px 9px',
      borderRadius: '6px', fontSize: '12px', lineHeight: '1.35', whiteSpace: 'nowrap',
      background: 'rgba(0, 0, 0, 0.82)', color: '#fff', transition: 'opacity 0.1s',
    })
    document.body.appendChild(tooltipEl)
  }
  const km = selectionStore.cumDistKm[i]
  tooltipEl.replaceChildren()
  const head = document.createElement('div')
  head.style.fontWeight = '600'
  head.textContent = `${km.toFixed(2)} km`
  tooltipEl.appendChild(head)
  for (const line of tooltipLines(i)) {
    const row = document.createElement('div')
    row.textContent = line
    tooltipEl.appendChild(row)
  }
  tooltipEl.style.opacity = '1'
  const rect = (chartEl.value as HTMLCanvasElement).getBoundingClientRect()
  const w = tooltipEl.offsetWidth
  const h = tooltipEl.offsetHeight
  const x = rect.left + chartInstance.scales.x.getPixelForValue(km)
  const y = rect.top + chartInstance.scales.y.getPixelForValue(chartInstance.data.datasets[0].data[i].y)
  // À droite du curseur, à gauche s'il n'y a plus la place ; reste dans la fenêtre.
  let left = x + 14
  if (left + w > window.innerWidth - 4) left = x - w - 14
  let top = y - h - 10
  if (top < 4) top = Math.min(y + 14, window.innerHeight - h - 4)
  tooltipEl.style.left = `${Math.max(4, left)}px`
  tooltipEl.style.top = `${Math.max(4, top)}px`
}

function destroy() {
  if (tooltipEl) { tooltipEl.remove(); tooltipEl = null }
  if (chartInstance) { chartInstance.destroy(); chartInstance = null }
}

function update() {
  if (chartInstance) chartInstance.update('none')
}

// Redessin seul (sélection, jalons) : échelles et données n'ont pas changé.
function redraw() {
  if (chartInstance) chartInstance.draw()
}

function resize(w?: number, h?: number) {
  if (!chartInstance) return
  if (w != null && h != null) chartInstance.resize(w, h)
  else chartInstance.resize()
}

function getChartInstance() { return chartInstance }
function getChartEl() { return chartEl.value }

// ─── Zoom ─────────────────────────────────────────────────────────────────────

function applyZoom() {
  if (!chartInstance) return
  const naturalMax = selectionStore.cumDistKm.length ? selectionStore.cumDistKm[selectionStore.cumDistKm.length - 1] : null
  chartInstance.options.scales.x.min = selectionStore.zoomMin ?? 0
  chartInstance.options.scales.x.max = selectionStore.zoomMax ?? naturalMax
  chartInstance.update('none')
  selectionStore.isZoomed.value = selectionStore.zoomMin != null || selectionStore.zoomMax != null
}

function resetZoom() {
  selectionStore.zoomMin = null
  selectionStore.zoomMax = null
  applyZoom()
}

function zoomToSelection() {
  if (!selectionStore.selectionRange.value) return
  const { startKm, endKm } = selectionStore.selectionRange.value
  selectionStore.zoomMin = Math.min(startKm, endKm)
  selectionStore.zoomMax = Math.max(startKm, endKm)
  applyZoom()
}

// Applique une fenêtre de zoom [newMin, newMax] avec recadrage sur les bornes
// naturelles. Si la fenêtre couvre (ou dépasse) tout le tracé → reset complet.
function applyZoomRange(newMin: number, newMax: number) {
  if (!selectionStore.cumDistKm.length) return
  const naturalMin = selectionStore.cumDistKm[0]
  const naturalMax = selectionStore.cumDistKm[selectionStore.cumDistKm.length - 1]
  const naturalRange = naturalMax - naturalMin
  if (newMax - newMin >= naturalRange) { resetZoom(); return }
  if (newMin < naturalMin) { newMax += naturalMin - newMin; newMin = naturalMin }
  if (newMax > naturalMax) { newMin -= newMax - naturalMax; newMax = naturalMax }
  selectionStore.zoomMin = newMin
  selectionStore.zoomMax = newMax
  applyZoom()
}

// ─── Selection ────────────────────────────────────────────────────────────────

function clearSelection() {
  selectionStore.selectionRange.value = null
  selectionStore.selectionPinned.value = false
  redraw()
}

// ─── Chart handle detection ───────────────────────────────────────────────────

function detectHandle(px: number, tol = HANDLE_TOL_PX): 'start' | 'end' | null {
  if (!chartInstance || !selectionStore.selectionRange.value) return null
  const area = chartInstance.chartArea
  const xScale = chartInstance.scales.x
  const lo = Math.min(selectionStore.selectionRange.value.startKm, selectionStore.selectionRange.value.endKm)
  const hi = Math.max(selectionStore.selectionRange.value.startKm, selectionStore.selectionRange.value.endKm)
  const pxStart = Math.max(area.left, Math.min(area.right, xScale.getPixelForValue(lo)))
  const pxEnd = Math.max(area.left, Math.min(area.right, xScale.getPixelForValue(hi)))
  const dStart = Math.abs(px - pxStart)
  const dEnd = Math.abs(px - pxEnd)
  if (dStart <= tol && dStart <= dEnd) return 'start'
  if (dEnd <= tol) return 'end'
  return null
}

// ─── Wheel zoom ───────────────────────────────────────────────────────────────

function onChartWheel(e: WheelEvent) {
  if (!chartInstance || !selectionStore.cumDistKm.length) return
  e.preventDefault()
  const rect = (chartEl.value as HTMLCanvasElement).getBoundingClientRect()
  pendingWheel = { px: e.clientX - rect.left, deltaY: e.deltaY }
  if (wheelRafPending) return
  wheelRafPending = true
  requestAnimationFrame(() => {
    wheelRafPending = false
    if (!pendingWheel || !chartInstance) return
    const { px, deltaY } = pendingWheel
    pendingWheel = null
    const xScale = chartInstance.scales.x
    const cursorVal = xScale.getValueForPixel(px)
    const naturalMin = selectionStore.cumDistKm[0]
    const naturalMax = selectionStore.cumDistKm[selectionStore.cumDistKm.length - 1]
    if (cursorVal == null || Number.isNaN(cursorVal)) return
    const curMin = selectionStore.zoomMin ?? naturalMin
    const curMax = selectionStore.zoomMax ?? naturalMax
    const range = curMax - curMin
    if (range <= 0) return
    const factor = deltaY > 0 ? 1.25 : 0.8
    const newRange = range * factor
    const leftFrac = (cursorVal - curMin) / range
    applyZoomRange(cursorVal - leftFrac * newRange, cursorVal - leftFrac * newRange + newRange)
  })
}

// ─── Mouse interactions ───────────────────────────────────────────────────────

function attachInteractionOnce(canvas: HTMLCanvasElement) {
  if (chartSelectionWiredEl === canvas || !canvas) return
  chartSelectionWiredEl = canvas
  canvas.addEventListener('wheel', onChartWheel as EventListener, { passive: false })
  attachTouchInteraction(canvas)

  canvas.addEventListener('mousemove', (ev) => movePointer(ev.clientX, ev.clientY))
  canvas.addEventListener('mouseleave', leavePointer)
  for (const type of ['touchstart', 'touchmove'] as const) {
    canvas.addEventListener(type, (ev) => movePointer(ev.touches[0].clientX, ev.touches[0].clientY), { passive: true })
  }

  canvas.addEventListener('mousemove', (ev) => {
    if (chartHandleDrag || chartDrag || !chartInstance) return
    const r = canvas.getBoundingClientRect()
    const x = ev.clientX - r.left
    const area = chartInstance.chartArea
    if (x < area.left - HANDLE_TOL_PX || x > area.right + HANDLE_TOL_PX) {
      canvas.style.cursor = ''
      return
    }
    canvas.style.cursor = dayLabelAt(x, ev.clientY - r.top) ? 'pointer' : detectHandle(x) ? 'ew-resize' : 'crosshair'
    if (x >= area.left && x <= area.right && selectionStore.cumDistKm.length) {
      const km = chartInstance.scales.x.getValueForPixel(x)
      if (km != null && !Number.isNaN(km)) {
        const pt = routeStore.geometry.value[geomIdxForKm(km, selectionStore.cumDistKm)]
        if (pt) emit('fly-to', pt[0], pt[1])
      }
    }
  })
  canvas.addEventListener('mouseleave', () => { emit('hover-end') })

  canvas.addEventListener('mousedown', (ev) => {
    if (ev.button !== 0 || !chartInstance) return
    const rect = canvas.getBoundingClientRect()
    const x = ev.clientX - rect.left
    const area = chartInstance.chartArea
    if (x < area.left - HANDLE_TOL_PX || x > area.right + HANDLE_TOL_PX) return
    ev.preventDefault()

    const day = dayLabelAt(x, ev.clientY - rect.top)
    if (day) {
      // Au relâchement, et seulement si le curseur est resté sur l'étiquette.
      window.addEventListener('mouseup', (e) => {
        const r = canvas.getBoundingClientRect()
        if (dayLabelAt(e.clientX - r.left, e.clientY - r.top) === day) openDay(day)
      }, { once: true })
      return
    }

    const handle = detectHandle(x)
    if (handle) {
      const fixedKm = handle === 'start'
        ? selectionStore.selectionRange.value!.endKm
        : selectionStore.selectionRange.value!.startKm
      chartHandleDrag = { fixedKm }
      canvas.style.cursor = 'ew-resize'
      const onMove = (e: MouseEvent) => {
        if (!chartInstance || !chartHandleDrag) return
        const r2 = canvas.getBoundingClientRect()
        const xx = Math.max(chartInstance.chartArea.left, Math.min(chartInstance.chartArea.right, e.clientX - r2.left))
        const km = chartInstance.scales.x.getValueForPixel(xx)
        if (km == null || Number.isNaN(km)) return
        const lo = Math.min(chartHandleDrag.fixedKm, km)
        const hi = Math.max(chartHandleDrag.fixedKm, km)
        selectionStore.selectionRange.value = { startKm: lo, endKm: hi }
        selectionStore.selectionPinned.value = true
        chartInstance.draw()
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        chartHandleDrag = null
        canvas.style.cursor = ''
        emit('fit-to-selection')
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
      return
    }

    if (x < area.left || x > area.right) return
    const startPx = x
    chartDrag = { startPx, currentPx: x }
    chartInstance.draw()

    const onMove = (e: MouseEvent) => {
      if (!chartInstance) return
      const r = canvas.getBoundingClientRect()
      chartDrag!.currentPx = Math.max(chartInstance.chartArea.left, Math.min(chartInstance.chartArea.right, e.clientX - r.left))
      chartInstance.draw()
    }
    const onUp = (e: MouseEvent) => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      if (!chartDrag || !chartInstance) { chartDrag = null; return }
      const r = canvas.getBoundingClientRect()
      const finalX = Math.max(chartInstance.chartArea.left, Math.min(chartInstance.chartArea.right, e.clientX - r.left))
      const dragged = Math.abs(finalX - startPx) > 4
      const xScale = chartInstance.scales.x
      const km1 = xScale.getValueForPixel(Math.min(startPx, finalX))
      const km2 = xScale.getValueForPixel(Math.max(startPx, finalX))
      chartDrag = null
      if (dragged) {
        selectionStore.selectionRange.value = { startKm: km1, endKm: km2 }
        selectionStore.selectionPinned.value = true
        chartInstance.draw()
        emit('fit-to-selection')
      } else {
        const col = routeStore.detectedClimbs.value.find((c) => km1 >= c.startKm && km1 <= c.endKm)
        if (col) {
          selectionStore.selectionRange.value = { startKm: col.startKm, endKm: col.endKm }
          selectionStore.selectionPinned.value = true
          chartInstance.draw()
          emit('fit-to-selection')
        } else {
          selectionStore.selectionRange.value = null
          selectionStore.selectionPinned.value = false
          chartInstance.draw()
          const pt = routeStore.geometry.value[geomIdxForKm(km1, selectionStore.cumDistKm)]
          if (pt) emit('zoom-to', pt[0], pt[1])
        }
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  })
}

// ─── Touch interactions (mobile) ───────────────────────────────────────────────
// 1 doigt : glisser pour sélectionner une plage, taper pour zoomer/sélectionner un col.
// 2 doigts : pincer pour zoomer + déplacer la fenêtre (pan) quand on est zoomé.

function findTouch(list: TouchList, id: number): Touch | null {
  for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i]
  return null
}

// Position horizontale (px) du doigt relative au canvas.
function touchPx(canvas: HTMLCanvasElement, clientX: number): number {
  return clientX - canvas.getBoundingClientRect().left
}

// Fraction [0..1] de la zone de tracé sous le doigt (sert au calcul de pincement).
function touchFraction(canvas: HTMLCanvasElement, clientX: number): number {
  if (!chartInstance) return 0
  const area = chartInstance.chartArea
  return (touchPx(canvas, clientX) - area.left) / (area.right - area.left)
}

function resetTouchGestures() {
  pinch = null
  touchSelect = null
  touchHandle = null
  if (chartDrag) { chartDrag = null; if (chartInstance) chartInstance.draw() }
}

function attachTouchInteraction(canvas: HTMLCanvasElement) {
  canvas.addEventListener('touchstart', (ev: TouchEvent) => {
    if (!chartInstance || !selectionStore.cumDistKm.length) return

    // Deux doigts → pincement/déplacement ; on annule tout geste à un doigt en cours.
    if (ev.touches.length >= 2) {
      ev.preventDefault()
      touchSelect = null
      touchHandle = null
      if (chartDrag) { chartDrag = null; chartInstance.draw() }
      const a = ev.touches[0], b = ev.touches[1]
      const naturalMin = selectionStore.cumDistKm[0]
      const naturalMax = selectionStore.cumDistKm[selectionStore.cumDistKm.length - 1]
      const curMin = selectionStore.zoomMin ?? naturalMin
      const curMax = selectionStore.zoomMax ?? naturalMax
      const fA = touchFraction(canvas, a.clientX)
      const fB = touchFraction(canvas, b.clientX)
      pinch = {
        idA: a.identifier, idB: b.identifier,
        vA: curMin + fA * (curMax - curMin),
        vB: curMin + fB * (curMax - curMin),
      }
      return
    }

    const touch = ev.touches[0]
    const x = touchPx(canvas, touch.clientX)
    const area = chartInstance.chartArea
    if (x < area.left - TOUCH_HANDLE_TOL_PX || x > area.right + TOUCH_HANDLE_TOL_PX) return
    ev.preventDefault()

    // Poignée d'une sélection existante → redimensionnement.
    const handle = detectHandle(x, TOUCH_HANDLE_TOL_PX)
    if (handle) {
      touchHandle = {
        id: touch.identifier,
        fixedKm: handle === 'start'
          ? selectionStore.selectionRange.value!.endKm
          : selectionStore.selectionRange.value!.startKm,
      }
      return
    }

    if (x < area.left || x > area.right) return
    touchSelect = { id: touch.identifier, startPx: x, moved: false, day: dayLabelAt(x, touch.clientY - canvas.getBoundingClientRect().top, TOUCH_LABEL_TOL_PX) }
    chartDrag = { startPx: x, currentPx: x }
    chartInstance.draw()
  }, { passive: false })

  canvas.addEventListener('touchmove', (ev: TouchEvent) => {
    if (!chartInstance) return

    if (pinch) {
      const a = findTouch(ev.touches, pinch.idA)
      const b = findTouch(ev.touches, pinch.idB)
      if (!a || !b) return
      ev.preventDefault()
      const fA = touchFraction(canvas, a.clientX)
      const fB = touchFraction(canvas, b.clientX)
      if (Math.abs(fA - fB) < 1e-4) return
      const newRange = (pinch.vA - pinch.vB) / (fA - fB)
      const newMin = pinch.vA - fA * newRange
      applyZoomRange(newMin, newMin + newRange)
      return
    }

    if (touchHandle) {
      const t = findTouch(ev.touches, touchHandle.id)
      if (!t) return
      ev.preventDefault()
      const area = chartInstance.chartArea
      const xx = Math.max(area.left, Math.min(area.right, touchPx(canvas, t.clientX)))
      const km = chartInstance.scales.x.getValueForPixel(xx)
      if (km == null || Number.isNaN(km)) return
      selectionStore.selectionRange.value = { startKm: Math.min(touchHandle.fixedKm, km), endKm: Math.max(touchHandle.fixedKm, km) }
      selectionStore.selectionPinned.value = true
      chartInstance.draw()
      return
    }

    if (touchSelect && chartDrag) {
      const t = findTouch(ev.touches, touchSelect.id)
      if (!t) return
      ev.preventDefault()
      const area = chartInstance.chartArea
      const x = Math.max(area.left, Math.min(area.right, touchPx(canvas, t.clientX)))
      if (Math.abs(x - touchSelect.startPx) > TOUCH_TAP_TOL_PX) touchSelect.moved = true
      chartDrag.currentPx = x
      const km = chartInstance.scales.x.getValueForPixel(x)
      if (km != null && !Number.isNaN(km)) {
        const pt = routeStore.geometry.value[geomIdxForKm(km, selectionStore.cumDistKm)]
        if (pt) emit('fly-to', pt[0], pt[1])
      }
      chartInstance.draw()
    }
  }, { passive: false })

  const onTouchEnd = (ev: TouchEvent) => {
    if (!chartInstance) return

    if (pinch) {
      if (ev.touches.length < 2) pinch = null
      return
    }

    if (touchHandle) {
      if (findTouch(ev.touches, touchHandle.id)) return
      touchHandle = null
      emit('fit-to-selection')
      return
    }

    if (touchSelect) {
      if (findTouch(ev.touches, touchSelect.id)) return
      const startPx = touchSelect.startPx
      const moved = touchSelect.moved
      const day = touchSelect.day
      const finalX = chartDrag ? chartDrag.currentPx : startPx
      touchSelect = null
      chartDrag = null
      const xScale = chartInstance.scales.x
      if (!moved && day) {
        openDay(day)
      } else if (moved) {
        const km1 = xScale.getValueForPixel(Math.min(startPx, finalX))
        const km2 = xScale.getValueForPixel(Math.max(startPx, finalX))
        selectionStore.selectionRange.value = { startKm: km1 as number, endKm: km2 as number }
        selectionStore.selectionPinned.value = true
        chartInstance.draw()
        emit('fit-to-selection')
      } else {
        const km1 = xScale.getValueForPixel(startPx)
        const col = km1 != null ? routeStore.detectedClimbs.value.find((c) => km1 >= c.startKm && km1 <= c.endKm) : undefined
        if (col) {
          selectionStore.selectionRange.value = { startKm: col.startKm, endKm: col.endKm }
          selectionStore.selectionPinned.value = true
          chartInstance.draw()
          emit('fit-to-selection')
        } else {
          selectionStore.selectionRange.value = null
          selectionStore.selectionPinned.value = false
          chartInstance.draw()
          if (km1 != null) {
            const pt = routeStore.geometry.value[geomIdxForKm(km1, selectionStore.cumDistKm)]
            if (pt) emit('zoom-to', pt[0], pt[1])
          }
        }
      }
      emit('hover-end')
    }
  }
  canvas.addEventListener('touchend', onTouchEnd, { passive: false })
  canvas.addEventListener('touchcancel', () => { resetTouchGestures(); emit('hover-end') }, { passive: false })
}

// ─── Watchers ─────────────────────────────────────────────────────────────────

watch(selectionStore.hoverIdx, () => drawOverlay())
watch([tripSpans, routeStore.savedDays], () => redraw())
watch(daysOn, (on) => localStorage.setItem(DAYS_KEY, on ? '1' : '0'))
watch(selectionStore.selectionRange, () => redraw())
watch([closureStore.hits, supplyStore.analysis, weatherStore.states, weatherStore.needed, sunStore.states, sunStore.needed, windStore.exposure, windStore.needed, surfaceStore.classes, surfaceStore.chartBand, surfaceStore.wayBand], () => update())

// ─── Expose ───────────────────────────────────────────────────────────────────

defineExpose({ render, destroy, update, drawOverlay, resize, resetZoom, clearSelection, zoomToSelection, getChartInstance, getChartEl })
</script>

<template>
  <div class="card shadow-sm border-0 route-builder-chart-card">

    <!-- ── Mode simplifié (mobile) ── -->
    <template v-if="props.simplified">
      <!-- Le type d'itinéraire (sport + profil de routage) est déplacé dans la modale
           d'actions de la navbar sur téléphone (cf. RouteBuilder.vue). -->
      <div v-if="routeStore.hasGeometry.value" class="mobile-chart-stats">
        <span class="stat-pill stat-pill-distance">
          <i class="fa-solid fa-route" aria-hidden="true"></i>
          <strong>{{ chartStats.distance >= 1000 ? (chartStats.distance / 1000).toFixed(2) + ' km' : Math.round(chartStats.distance) + ' m' }}</strong>
        </span>
        <span class="stat-pill stat-pill-up">
          <i class="fa-solid fa-arrow-trend-up" aria-hidden="true"></i>
          <strong>+{{ Math.round(chartStats.gain) }} m</strong>
        </span>
        <span class="stat-pill stat-pill-time">
          <i class="fa-solid fa-clock" aria-hidden="true"></i>
          <strong>{{ formatDuration(routeStore.estimatedSeconds.value) }}</strong>
          <span class="speed-input-wrap">
            <input
              v-model.number="routeStore.avgSpeedKmh.value"
              type="number" min="3" max="80" step="1"
              class="speed-input"
              :aria-label="t('routes.avg_speed_hint')"
            />
            <small>km/h</small>
          </span>
        </span>
        <span
          v-if="routeLoad"
          class="stat-pill stat-pill-tss"
          :title="t('routes.tss.hint_short')"
        >
          <i class="fa-solid fa-bolt" aria-hidden="true"></i>
          <strong>{{ t('routes.tss.label') }} ≈ {{ routeLoad.tss }}</strong>
          <small v-if="routeLoad.level" :style="{ color: FEAS_COLOR[routeLoad.level] }">
            {{ t(`routes.tss.level_${routeLoad.level}`) }}
          </small>
        </span>
        <button
          v-if="routeStore.tripDays.value"
          type="button"
          class="btn btn-sm btn-outline-secondary flex-shrink-0"
          :class="{ active: daysOn }"
          :aria-pressed="daysOn"
          :title="t('routes.trip.show_days')"
          :aria-label="t('routes.trip.show_days')"
          @click="daysOn = !daysOn"
        >
          <i class="fa-solid fa-campground" aria-hidden="true"></i>
        </button>
        <RouteSurfaceBar />
      </div>
      <!-- Actions sur la sélection (mobile) : apparaissent dès qu'une plage est
           sélectionnée au doigt sur le profil d'altitude. -->
      <div v-if="selectionStore.selectionRange.value" class="mobile-selection-actions">
        <button
          type="button"
          class="btn btn-sm btn-outline-secondary"
          :title="t('routes.zoom_to_selection')"
          @click="zoomToSelection"
        >
          <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
        </button>
        <button
          v-if="!routeStore.readOnly.value"
          type="button"
          class="btn btn-sm btn-primary d-inline-flex align-items-center gap-1"
          :title="t('routes.propose_alternatives')"
          @click="$emit('propose-alternatives')"
        >
          <i class="fa-solid fa-code-branch" aria-hidden="true"></i>
          <span>{{ t('routes.alternatives_short') }}</span>
        </button>
        <button
          type="button"
          class="btn btn-sm btn-outline-danger ms-auto"
          :title="t('routes.clear_selection')"
          @click="clearSelection"
        >
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>
      <div class="card-body route-builder-chart-card-body">
        <div v-if="routeStore.isFetchingElevation.value" class="mobile-chart-loading">
          <span class="spinner-border spinner-border-sm me-2" aria-hidden="true"></span>
          <span>{{ t('routes.computing_elevation') }}</span>
        </div>
        <div v-else-if="!routeStore.hasGeometry.value" class="text-muted small text-center py-3">
          <i class="fa-solid fa-hand-pointer me-1" aria-hidden="true"></i>
          {{ t('routes.click_hint') }}
        </div>
        <div v-else class="elevation-canvas-wrap">
          <canvas ref="chartEl"></canvas>
          <canvas ref="cursorEl" class="elevation-cursor"></canvas>
        </div>
      </div>
    </template>

    <!-- ── Mode complet (desktop) ── -->
    <template v-else>
      <div class="card-header activity-card-header d-flex align-items-center gap-2 flex-wrap">
        <i class="fa-solid fa-mountain text-warning" aria-hidden="true"></i>
        <h3 class="h6 mb-0">{{ t('routes.elevation_profile') }}</h3>
        <button
          v-if="selectionStore.selectionRange.value"
          type="button"
          class="btn btn-sm btn-outline-secondary"
          :title="t('routes.zoom_to_selection')"
          :aria-label="t('routes.zoom_to_selection')"
          @click="zoomToSelection"
        >
          <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
        </button>
        <button
          v-if="selectionStore.selectionRange.value"
          type="button"
          class="btn btn-sm btn-outline-danger"
          :title="t('routes.clear_selection')"
          :aria-label="t('routes.clear_selection')"
          @click="clearSelection"
        >
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
        <button
          v-if="routeStore.hasGeometry.value && !routeStore.readOnly.value"
          type="button"
          class="btn btn-sm btn-outline-primary"
          :title="t('routes.propose_alternatives')"
          :aria-label="t('routes.propose_alternatives')"
          @click="$emit('propose-alternatives')"
        >
          <i class="fa-solid fa-code-branch" aria-hidden="true"></i>
        </button>
        <button
          v-if="selectionStore.selectionRange.value"
          type="button"
          class="btn btn-sm btn-outline-secondary"
          :title="t('routes.open_selection_in_komoot')"
          :aria-label="t('routes.open_selection_in_komoot')"
          @click="$emit('open-selection-in-komoot')"
        >
          <i class="fa-solid fa-person-biking" aria-hidden="true"></i>
        </button>
        <button
          v-if="selectionStore.isZoomed.value"
          type="button"
          class="btn btn-sm btn-outline-secondary"
          :title="t('routes.reset_zoom')"
          :aria-label="t('routes.reset_zoom')"
          @click="resetZoom"
        >
          <i class="fa-solid fa-magnifying-glass-minus" aria-hidden="true"></i>
        </button>
        <div class="ms-auto d-flex align-items-center gap-2 flex-wrap">
          <button
            v-if="routeStore.hasGeometry.value"
            type="button"
            class="btn btn-sm btn-outline-secondary"
            :class="{ active: tooltipOn }"
            :aria-pressed="tooltipOn"
            :title="t('routes.tooltip.toggle')"
            :aria-label="t('routes.tooltip.toggle')"
            @click="tooltipOn = !tooltipOn"
          >
            <i class="fa-solid fa-message" aria-hidden="true"></i>
          </button>
          <button
            v-if="routeStore.hasGeometry.value && routeStore.tripDays.value"
            type="button"
            class="btn btn-sm btn-outline-secondary"
            :class="{ active: daysOn }"
            :aria-pressed="daysOn"
            :title="t('routes.trip.show_days')"
            :aria-label="t('routes.trip.show_days')"
            @click="daysOn = !daysOn"
          >
            <i class="fa-solid fa-campground" aria-hidden="true"></i>
          </button>
          <div v-if="routeStore.hasGeometry.value" class="btn-group btn-group-sm" role="group" :aria-label="t('routes.chart_bands')">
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
              :aria-pressed="sunStore.chartBand.value" :title="t('routes.sun.layer')" @click="sunStore.chartBand.value = !sunStore.chartBand.value">
              <i class="fa-solid fa-sun" aria-hidden="true"></i>
              <span v-if="sunStore.chartBand.value && sunStore.loading.value" class="spinner-border spinner-border-sm ms-1" aria-hidden="true"></span>
            </button>
            <button type="button" class="btn btn-outline-secondary" :class="{ active: windStore.chartBand.value }"
              :aria-pressed="windStore.chartBand.value" :title="t('routes.wind.layer')" @click="windStore.chartBand.value = !windStore.chartBand.value">
              <i class="fa-solid fa-wind" aria-hidden="true"></i>
              <span v-if="windStore.chartBand.value && windStore.loading.value" class="spinner-border spinner-border-sm ms-1" aria-hidden="true"></span>
            </button>
            <button type="button" class="btn btn-outline-secondary" :class="{ active: weatherStore.chartBand.value }"
              :aria-pressed="weatherStore.chartBand.value" :title="t('routes.weather.layer')" @click="weatherStore.chartBand.value = !weatherStore.chartBand.value">
              <i class="fa-solid fa-cloud-sun-rain" aria-hidden="true"></i>
              <span v-if="weatherStore.chartBand.value && weatherStore.loading.value" class="spinner-border spinner-border-sm ms-1" aria-hidden="true"></span>
            </button>
          </div>
          <template v-if="routeStore.hasGeometry.value">
            <span class="stat-pill stat-pill-distance">
              <i class="fa-solid fa-route me-1" aria-hidden="true"></i>
              <strong>{{ chartStats.distance >= 1000 ? (chartStats.distance / 1000).toFixed(2) + ' km' : Math.round(chartStats.distance) + ' m' }}</strong>
            </span>
            <span class="stat-pill stat-pill-up">
              <i class="fa-solid fa-arrow-trend-up me-1" aria-hidden="true"></i>
              <strong>+{{ Math.round(chartStats.gain) }} m</strong>
            </span>
            <span class="stat-pill stat-pill-down">
              <i class="fa-solid fa-arrow-trend-down me-1" aria-hidden="true"></i>
              <strong>−{{ Math.round(chartStats.loss) }} m</strong>
            </span>
            <span class="stat-pill stat-pill-grade">
              <span class="grade-icon me-1" aria-hidden="true">\</span>
              <strong>{{ chartStats.avgGrade.toFixed(1) }} %</strong>
            </span>
          </template>
          <button
            type="button"
            class="btn btn-sm btn-light chart-collapse-btn"
            @click="$emit('collapse')"
            :title="t('routes.hide_elevation_chart')"
            aria-label="Réduire"
          >
            <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
          </button>
        </div>
      </div>
      <div class="card-body route-builder-chart-card-body">
        <div v-if="!routeStore.hasGeometry.value" class="text-muted small d-flex align-items-center gap-2">
          <i class="fa-regular fa-folder-open" aria-hidden="true"></i>
          <span>{{ t('routes.no_elevation_yet') }}</span>
        </div>
        <template v-else>
          <div class="elevation-canvas-wrap">
            <canvas ref="chartEl"></canvas>
            <canvas ref="cursorEl" class="elevation-cursor"></canvas>
          </div>
        </template>
      </div>
    </template>

  </div>
</template>

<style scoped>
.route-builder-chart-card {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  flex: 1;
}
.route-builder-chart-card :deep(.card-header) {
  padding: 0.15rem 0.35rem;
}
.route-builder-chart-card-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0.4rem 0.75rem;
}
.elevation-canvas-wrap {
  position: relative;
  flex: 1;
  min-height: 0;
  width: 100%;
}
.elevation-canvas-wrap canvas { cursor: crosshair; width: 100% !important; touch-action: none; }
.elevation-canvas-wrap canvas.elevation-cursor { position: absolute; top: 0; left: 0; pointer-events: none; }
.chart-collapse-btn {
  flex-shrink: 0;
  padding: 0.15rem 0.4rem;
  line-height: 1;
}
.stat-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  padding: 0.25rem 0.6rem;
  border-radius: 999px;
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
}
.stat-pill-distance { background: rgba(252, 76, 2, 0.12); color: #fc4c02; }
.stat-pill-up       { background: rgba(25, 135, 84, 0.12); color: #15803d; }
.stat-pill-down     { background: rgba(220, 53, 69, 0.12); color: #b02a37; }
.stat-pill-grade    { background: rgba(108, 117, 125, 0.12); color: #495057; }
.stat-pill-tss      { background: rgba(111, 66, 193, 0.12); color: #6f42c1; gap: 0.4rem; }
.stat-pill-tss small { font-weight: 600; font-size: 0.72rem; }
.grade-icon {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-weight: 700;
  font-size: 0.95em;
  line-height: 1;
  display: inline-block;
}
/* ── Mobile simplified header ── */
.mobile-selection-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  padding: 0.1rem 0.75rem 0.5rem;
}
.mobile-chart-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  padding: 0.5rem 0.75rem 0.25rem;
  overflow-x: auto;
}
.mobile-chart-stats .stat-pill {
  flex-shrink: 0;
}
.mobile-chart-stats .stat-pill-time {
  display: inline-flex;
  flex-direction: row;
  align-items: center;
  gap: 0.4rem;
  background: rgba(13, 110, 253, 0.10);
  color: #0d6efd;
  border-radius: 999px;
}
.speed-input-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 0.15rem;
}
.speed-input-wrap small { font-size: 0.7rem; opacity: 0.75; }
.speed-input {
  width: 2.6rem;
  border: 1px solid rgba(13, 110, 253, 0.25);
  background: rgba(var(--bs-body-bg-rgb), 0.6);
  color: inherit;
  border-radius: 4px;
  padding: 0 0.25rem;
  font-size: 0.78rem;
  font-weight: 600;
  text-align: right;
  appearance: textfield;
  -moz-appearance: textfield;
}
.speed-input::-webkit-inner-spin-button,
.speed-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.speed-input:focus { outline: none; border-color: #0d6efd; }
.mobile-chart-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  font-size: 0.82rem;
  color: var(--bs-secondary-color);
  padding: 1rem;
}
</style>
