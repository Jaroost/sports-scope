<script setup lang="ts">
import { computed, markRaw, ref } from 'vue'
import { t } from '../i18n'
import {
  PEAK_POWER_DURATIONS, POWER_CURVE_DURATIONS, aerobicDecoupling, computeSplits, detectIntervals,
  efficiencyFactor, formatHMS, formatPace, gradeAdjustedPace, isRun, paceMinPerKm, peakPowerCurve, segmentStats,
} from '../activityHelpers'
import { detectClimbs } from '../routeHelpers'
import { detectRideEfforts } from '../rideEfforts'
import { liveActivity, liveStreams, liveStreamsFor, liveSummary, type LiveSample } from '../liveActivity'
import { isDownhillSnow, type SkiReport } from '../skiRuns'
import ActivityStats from './ActivityStats.vue'
import ActivityCharts from './ActivityCharts.vue'

// Stats et graphiques d'une sortie partagée en direct : les composants de la page d'activité,
// nourris par les mesures reçues. Des données du compte, seuls les seuils accompagnent les
// mesures (classement des efforts) : ni zones, ni records, ni segments.

const props = defineProps<{
  samples: LiveSample[]
  thresholds?: { ftp: number | null; lthr: number | null } | null
  sport?: string | null
  // Ski alpin / snowboard : les descentes, analysées par le site.
  ski?: SkiReport['analysis'] | null
}>()

const streams = computed(() => markRaw(liveStreamsFor(liveStreams(props.samples), props.sport ?? null)))
const summary = computed(() => liveSummary(props.samples, streams.value)!)
const activity = computed(() => liveActivity(props.samples, summary.value, props.sport))
// À ski, cols (les remontées), splits, intervalles et efficience n'ont pas de sens.
const downhill = computed(() => isDownhillSnow(activity.value))
// Pas d'historique sans compte : ni saisons, ni records, ni comparaisons.
const noRecords = { dayDrop: null, longestRun: null, maxSpeed: null }
const skiReport = computed<SkiReport | null>(() => (downhill.value && props.ski
  ? {
      analysis: props.ski, season: null, seasons: [], history: {}, runBests: {},
      records: { season: noRecords, all: noRecords }, domain: null, missing: 0,
    }
  : null))

const selection = ref<{ startIdx: number; endIdx: number } | null>(null)
const xAxis = ref('distance')
const zoomRange = ref<{ xMin: number; xMax: number } | null>(null)
const visibleStreams = ref<string[]>([])
const statsCollapsed = ref(false)
const chartsCollapsed = ref(false)
const hoveredClimbStartIdx = ref<number | null>(null)
const hoveredPeakDuration = ref<number | null>(null)

function select(startIdx: number, endIdx: number) {
  selection.value = { startIdx: Math.min(startIdx, endIdx), endIdx: Math.max(startIdx, endIdx) }
}

const movingStats = computed(() => {
  const { movingS: moving, elapsedS: elapsed } = summary.value
  const stopped = Math.max(0, elapsed - moving)
  return { moving, elapsed, stopped, stopPct: elapsed > 0 ? (stopped / elapsed) * 100 : 0 }
})
const globalVam = computed(() => {
  const { elevationGainM: gain, movingS } = summary.value
  return !downhill.value && gain && movingS > 0 ? (gain / movingS) * 3600 : null
})
const trainingMetrics = computed(() => {
  const { normalizedPowerW: np, averageWatts: avg } = summary.value
  return np == null ? null : { np, intensity: null, tss: null, tssSource: null, vi: avg ? np / avg : null }
})
const splits = computed(() => (downhill.value ? [] : computeSplits(streams.value as any, activity.value)))
const intervals = computed(() => (downhill.value ? [] : detectIntervals(streams.value as any, activity.value)))
const rideEfforts = computed(() => detectRideEfforts(streams.value, activity.value, props.thresholds))
const running = computed(() => isRun(activity.value))
// En vélo électrique sans capteur de puissance, le rapport vitesse / cardio mesure le moteur.
const aerobic = computed(() => !downhill.value && !(props.sport === 'ebike' && !streams.value.watts))
const decoupling = computed(() => (aerobic.value ? aerobicDecoupling(streams.value as any) : null))
const efficiency = computed(() => (aerobic.value ? efficiencyFactor(streams.value as any) : null))
const gradeAdjusted = computed(() => {
  if (!running.value) return null
  const gap = gradeAdjustedPace(streams.value as any)
  const speed = summary.value.averageSpeedMps
  return gap == null ? null : { gap, actual: speed != null && speed >= 0.5 ? paceMinPerKm(speed) : null }
})
const powerCurve = computed(() => peakPowerCurve(streams.value as any, POWER_CURVE_DURATIONS))
const peakPowers = computed(() => powerCurve.value.filter((p) => PEAK_POWER_DURATIONS.includes(p.duration)))
const segmentSummary = computed(() => selection.value
  ? segmentStats(streams.value as any, activity.value, selection.value.startIdx, selection.value.endIdx)
  : null)
const climbs = computed(() => {
  const alt = streams.value.altitude?.data as number[] | undefined
  const dist = streams.value.distance?.data as number[] | undefined
  if (downhill.value || !alt || !dist) return []
  const time = streams.value.time.data as number[]
  return detectClimbs(alt, dist).map((c) => {
    const duration = Math.max(0, time[c.endIdx] - time[c.startIdx])
    return { ...c, duration, vam: duration && c.gain > 0 ? (c.gain / duration) * 3600 : null }
  })
})

interface Tile { key: string; label: string; value: string; hint: string | null }

const tiles = computed<Tile[]>(() => {
  const s = summary.value
  const kmh = (mps: number) => `${(mps * 3.6).toFixed(1)} km/h`
  const bpm = (v: number) => `${Math.round(v)} bpm`
  const watts = (v: number) => `${Math.round(v)} W`
  const rpm = (v: number) => `${Math.round(v)} rpm`
  // À la course, une allure ; à l'arrêt elle n'a pas de sens.
  const pace = (mps: number) => (mps >= 0.5 ? `${formatPace(paceMinPerKm(mps))} /km` : '–')
  const hint = (pairs: [string, number | null, (v: number) => string][]) => pairs
    .filter(([, v]) => v != null)
    .map(([key, v, format]) => t(`live_share.sensors.${key}`, { value: format(v!) }))
    .join(' · ') || null
  const tile = (key: string, value: string, sub: string | null = null): Tile =>
    ({ key, label: t(`live_share.sensors.${key}`), value, hint: sub })

  // En grand la valeur du moment ; sans capteur de ce genre, pas de tuile.
  const sensor = (key: string, current: number | null, average: number | null, max: number | null, format: (v: number) => string) =>
    average == null && current == null
      ? []
      : [tile(key, current == null ? '–' : format(current), hint([['average', average, format], ['max', max, format]]))]

  return [
    tile('distance', `${(s.distanceM / 1000).toFixed(1)} km`),
    tile('moving_time', formatHMS(s.movingS), t('live_share.sensors.elapsed', { value: formatHMS(s.elapsedS) })),
    ...(skiReport.value
      ? [tile('runs', String(skiReport.value.analysis.totals.runs)),
        tile('drop', `${Math.round(skiReport.value.analysis.totals.drop)} m`)]
      : s.elevationGainM == null ? [] : [tile('elevation_gain', `${Math.round(s.elevationGainM)} m`)]),
    ...(running.value
      ? sensor('pace', s.current.speedMps, s.averageSpeedMps, s.maxSpeedMps, pace)
      : sensor('speed', s.current.speedMps, s.averageSpeedMps, s.maxSpeedMps, kmh)),
    ...sensor('heartrate', s.current.heartrate, s.averageHeartrate, s.maxHeartrate, bpm),
    ...sensor('power', s.current.watts, s.averageWatts, s.maxWatts, watts),
    // À pied, le flux est écarté (`liveStreamsFor`) : la tuile suit.
    ...(streams.value.cadence ? sensor('cadence', s.current.cadence, s.averageCadence, null, rpm) : []),
  ]
})
</script>

<template>
  <div class="container-fluid py-3">
    <div class="live-tiles">
      <div v-for="tile in tiles" :key="tile.key" class="card border-0 shadow-sm px-3 py-2">
        <div class="small text-secondary">{{ tile.label }}</div>
        <div class="h5 mb-0">{{ tile.value }}</div>
        <div v-if="tile.hint" class="small text-secondary">{{ tile.hint }}</div>
      </div>
    </div>

    <ActivityCharts
      public-view
      :streams="streams"
      :activity="activity"
      :selection="selection"
      v-model:x-axis="xAxis"
      v-model:visible-streams="visibleStreams"
      v-model:zoom-range="zoomRange"
      v-model:collapsed="chartsCollapsed"
      @select-segment="select"
      @clear-selection="selection = null"
    />

    <ActivityStats
      :moving-stats="downhill ? null : movingStats"
      :global-vam="globalVam"
      :training-metrics="trainingMetrics"
      :decoupling="decoupling"
      :efficiency="efficiency"
      :grade-adjusted="gradeAdjusted"
      :segment-summary="segmentSummary"
      :ski-report="skiReport"
      :splits="splits"
      :streams="streams"
      :climbs-with-vam="climbs"
      :intervals="intervals"
      :ride-efforts="rideEfforts"
      :peak-powers="peakPowers"
      :power-curve="powerCurve"
      :avg-watts="summary.averageWatts"
      :selection="selection"
      v-model:hovered-climb-start-idx="hoveredClimbStartIdx"
      v-model:hovered-peak-duration="hoveredPeakDuration"
      v-model:collapsed="statsCollapsed"
      @select-segment="select"
    />
  </div>
</template>

<style scoped>
.live-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
</style>
