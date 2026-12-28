<script setup lang="ts">
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS, formatKm } from '../activityHelpers'
import { kmh } from '../skiRuns'
import { EFFORT_TYPES, type EffortType, type RideEffort, type RideEffortsReport } from '../rideEfforts'

const props = defineProps({
  report: { type: Object as PropType<RideEffortsReport>, required: true },
  // Flux `distance` : situe le début de chaque effort dans la sortie.
  distance: { type: Array as PropType<number[] | null>, default: null },
  selection: { type: Object as PropType<{ startIdx: number; endIdx: number } | null>, default: null },
})

const emit = defineEmits<{ select: [startIdx: number, endIdx: number] }>()

const COLORS: Record<EffortType, string> = {
  sprint: '#8e44ad', anaerobic: '#c0392b', vo2max: '#e8590c',
  threshold: '#f08c00', sweetspot: '#c9a400', tempo: '#2b8a3e',
}

// « 6 sprints (max 980 W) », « 2 × 12 min au seuil » (durée moyenne).
const chips = computed(() => EFFORT_TYPES.flatMap((type) => {
  const list = props.report.efforts.filter((e) => e.type === type)
  if (!list.length) return []
  const count = list.length
  let text: string
  if (type === 'sprint') {
    const max = Math.round(Math.max(...list.map((e) => e.maxPower ?? 0)))
    text = `${count} × ${label(type)} (max ${max} W)`
  } else {
    const avgS = list.reduce((sum, e) => sum + (e.duration ?? 0), 0) / count
    const minutes = avgS >= 90 ? `${Math.round(avgS / 60)} min` : `${Math.round(avgS)} s`
    text = `${count > 1 ? `${count} × ` : ''}${minutes} ${label(type)}`
  }
  return [{ type, text }]
}))

function label(type: EffortType): string {
  return t(`strava.stats.ride_efforts.type.${type}`)
}

const has = computed(() => {
  const any = (pick: (e: RideEffort) => unknown) => props.report.efforts.some((e) => pick(e) != null)
  return {
    power: any((e) => e.avgPower),
    hr: any((e) => e.avgHr),
    cadence: any((e) => e.avgCadence),
    grade: any((e) => e.avgGrade),
  }
})

function startKm(e: RideEffort): string {
  const d = props.distance?.[e.startIdx]
  return Number.isFinite(d) ? formatKm(d) : '–'
}

function isSelected(e: RideEffort): boolean {
  return props.selection?.startIdx === e.startIdx && props.selection?.endIdx === e.endIdx
}

const round = (v: number | null) => (v != null ? Math.round(v) : '–')
</script>

<template>
  <div>
    <p v-if="!report.efforts.length" class="text-muted small mb-2">{{ t('strava.stats.ride_efforts.none') }}</p>
    <div class="d-flex flex-wrap gap-2 mb-2 small">
      <span v-for="c in chips" :key="c.type" class="badge rounded-pill border text-body fw-normal">
        <span class="effort-dot" :style="{ background: COLORS[c.type] }"></span>{{ c.text }}
      </span>
      <span v-if="report.secondsAbove >= 60" class="badge rounded-pill border text-body fw-normal">
        {{ t('strava.stats.ride_efforts.above', { time: formatHMS(report.secondsAbove), pct: report.abovePct }) }}
      </span>
    </div>

    <div v-if="report.efforts.length" class="table-responsive efforts-scroll">
      <table class="table table-sm align-middle mb-0 small text-nowrap">
        <thead>
          <tr>
            <th>{{ t('strava.stats.ride_efforts.col_type') }}</th>
            <th>{{ t('strava.stats.ride_efforts.col_start') }}</th>
            <th>{{ t('strava.stats.ride_efforts.col_duration') }}</th>
            <th v-if="has.power">{{ t('strava.stats.ride_efforts.col_avg_power') }}</th>
            <th v-if="has.power">{{ t('strava.stats.ride_efforts.col_max_power') }}</th>
            <th>{{ report.basis === 'power' ? '% FTP' : '% LTHR' }}</th>
            <th v-if="has.hr">{{ t('strava.stats.ride_efforts.col_avg_hr') }}</th>
            <th v-if="has.hr">{{ t('strava.stats.ride_efforts.col_max_hr') }}</th>
            <th v-if="has.cadence">{{ t('strava.stats.ride_efforts.col_cadence') }}</th>
            <th>km/h</th>
            <th v-if="has.grade">{{ t('strava.stats.col_grade') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="e in report.efforts"
            :key="`${e.type}-${e.startIdx}`"
            :class="{ 'table-active': isSelected(e) }"
            class="effort-row"
            role="button"
            tabindex="0"
            :title="t('strava.stats.intervals_click')"
            :aria-pressed="isSelected(e)"
            @click="emit('select', e.startIdx, e.endIdx)"
            @keydown.enter.prevent="emit('select', e.startIdx, e.endIdx)"
            @keydown.space.prevent="emit('select', e.startIdx, e.endIdx)"
          >
            <td><span class="effort-dot" :style="{ background: COLORS[e.type] }"></span>{{ label(e.type) }}</td>
            <td>{{ startKm(e) }}</td>
            <td>{{ e.duration != null ? formatHMS(e.duration) : '–' }}</td>
            <td v-if="has.power">{{ round(e.avgPower) }} W</td>
            <td v-if="has.power">{{ round(e.maxPower) }} W</td>
            <td>{{ e.pct }} %</td>
            <td v-if="has.hr">{{ round(e.avgHr) }}</td>
            <td v-if="has.hr">{{ round(e.maxHr) }}</td>
            <td v-if="has.cadence">{{ round(e.avgCadence) }}</td>
            <td>{{ e.avgSpeed != null ? kmh(e.avgSpeed) : '–' }}</td>
            <td v-if="has.grade">{{ e.avgGrade != null ? `${e.avgGrade.toFixed(1)} %` : '–' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.effort-dot {
  display: inline-block;
  width: 0.6rem;
  height: 0.6rem;
  margin-right: 0.35rem;
  border-radius: 50%;
}
.effort-row { cursor: pointer; }
.efforts-scroll { max-height: 22rem; overflow-y: auto; }
</style>
