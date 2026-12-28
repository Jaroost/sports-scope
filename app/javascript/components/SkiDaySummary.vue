<script setup lang="ts">
// Journée de ski en un coup d'œil : parts par difficulté, frise descentes / remontées /
// arrêts, puis D− et vitesse heure par heure.
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS, formatKm } from '../activityHelpers'
import { difficultyTotals, hourlyRhythm, kmh, liftName, pisteColor, stopLabel, type SkiReport } from '../skiRuns'

const props = defineProps({
  report: { type: Object as PropType<SkiReport>, required: true },
  selection: { type: Object, default: null },
})
const emit = defineEmits(['select-segment'])

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || undefined

const difficulties = computed(() => {
  const list = difficultyTotals(props.report.analysis.runs)
  const total = list.reduce((sum, d) => sum + d.distance, 0)
  return list.map((d) => ({
    ...d,
    pct: total ? (d.distance / total) * 100 : 0,
    color: pisteColor(d.key),
    label: d.key === 'off' ? t('strava.stats.piste_off') : t(`strava.stats.piste_${d.key}`),
  }))
})

const clock = (ms: number) => new Date(ms).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' })

const timeline = computed(() => {
  const { runs, lifts, stops } = props.report.analysis
  const items = [
    ...runs.map((r) => ({ ...r, kind: 'run', label: t('strava.stats.stop_run_name', { index: r.index }) })),
    ...lifts.map((l) => ({ ...l, kind: 'lift', label: liftName(l) })),
    ...stops.map((s) => ({ ...s, kind: 'stop', label: stopLabel(s) })),
  ].flatMap((i) => (i.startedAt ? [{ ...i, from: Date.parse(i.startedAt) }] : []))
  if (!items.length) return null

  const start = Math.min(...items.map((i) => i.from))
  const end = Math.max(...items.map((i) => i.from + i.duration * 1000))
  const span = Math.max(end - start, 1)
  return {
    start: clock(start),
    end: clock(end),
    // Les arrêts en dernier : ils se dessinent par-dessus la descente qui les contient.
    items: items.map((i) => ({
      ...i,
      left: ((i.from - start) / span) * 100,
      width: ((i.duration * 1000) / span) * 100,
      title: `${clock(i.from)} · ${i.label} · ${formatHMS(i.duration)}`,
    })),
  }
})

const hours = computed(() => hourlyRhythm(props.report.analysis.runs))
const maxDrop = computed(() => Math.max(1, ...hours.value.map((h) => h.drop)))

const KINDS = [
  { key: 'run', color: 'bg-primary', label: 'runs_share_skiing' },
  { key: 'lift', color: 'bg-secondary', label: 'runs_share_lift' },
  { key: 'stop', color: 'bg-warning', label: 'stops_title' },
]
const colorOf = (kind: string) => KINDS.find((k) => k.key === kind)?.color

function isSelected(r: { startIdx: number; endIdx: number }): boolean {
  const s = props.selection as { startIdx: number; endIdx: number } | null
  return !!s && s.startIdx === r.startIdx && s.endIdx === r.endIdx
}
</script>

<template>
  <template v-if="difficulties.length">
    <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.difficulty_title') }}</h5>
    <div class="d-flex rounded overflow-hidden mb-1" style="height: 0.6rem;">
      <div v-for="d in difficulties" :key="d.key" :style="{ width: `${d.pct}%`, background: d.color }"></div>
    </div>
    <div class="table-responsive">
      <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
        <thead>
          <tr>
            <th>{{ t('strava.stats.runs_col_piste') }}</th>
            <th>{{ t('strava.stats.seg_distance') }}</th>
            <th>{{ t('strava.stats.runs_col_drop') }}</th>
            <th>{{ t('strava.stats.col_time') }}</th>
            <th>%</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="d in difficulties" :key="d.key">
            <td>
              <span class="d-inline-block rounded-circle border me-1" :style="{ background: d.color, width: '0.65rem', height: '0.65rem' }"></span>{{ d.label }}
            </td>
            <td>{{ formatKm(d.distance) }}</td>
            <td>{{ d.drop }} m</td>
            <td>{{ formatHMS(d.duration) }}</td>
            <td>{{ Math.round(d.pct) }} %</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>

  <template v-if="timeline">
    <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.rhythm_title') }}</h5>
    <div class="ski-timeline rounded">
      <button
        v-for="i in timeline.items"
        :key="`${i.kind}-${i.startIdx}`"
        type="button"
        class="ski-timeline-item"
        :class="[colorOf(i.kind), { 'ski-timeline-active': isSelected(i) }]"
        :style="{ left: `${i.left}%`, width: `${i.width}%` }"
        :title="i.title"
        :aria-label="i.title"
        :aria-pressed="isSelected(i)"
        @click="emit('select-segment', i.startIdx, i.endIdx)"
      ></button>
    </div>
    <div class="d-flex justify-content-between small text-muted">
      <span>{{ timeline.start }}</span>
      <span>
        <span v-for="k in KINDS" :key="k.key" class="me-2 text-nowrap">
          <span class="d-inline-block rounded-circle me-1" :class="k.color" style="width: 0.6rem; height: 0.6rem;"></span>{{ t(`strava.stats.${k.label}`) }}
        </span>
      </span>
      <span>{{ timeline.end }}</span>
    </div>
  </template>

  <div v-if="hours.length" class="table-responsive mt-2">
    <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
      <thead>
        <tr>
          <th>{{ t('strava.stats.rhythm_hour') }}</th>
          <th class="w-50">{{ t('strava.stats.runs_col_drop') }}</th>
          <th>{{ t('strava.stats.runs_title') }}</th>
          <th>{{ t('strava.stats.runs_col_avg') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="h in hours" :key="h.hour">
          <td>{{ h.hour }} h</td>
          <td>
            <div class="d-flex align-items-center gap-2">
              <div class="flex-grow-1">
                <div class="bg-primary rounded" :style="{ width: `${(h.drop / maxDrop) * 100}%`, height: '0.5rem' }"></div>
              </div>
              <span>{{ h.drop }} m</span>
            </div>
          </td>
          <td>{{ h.runs }}</td>
          <td>{{ kmh(h.speed) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.ski-timeline {
  position: relative;
  height: 1.4rem;
  overflow: hidden;
  background: var(--bs-tertiary-bg);
}
.ski-timeline-item {
  position: absolute;
  top: 0;
  bottom: 0;
  min-width: 2px;
  padding: 0;
  border: 0;
}
.ski-timeline-active {
  outline: 2px solid var(--bs-body-color);
  outline-offset: -2px;
}
</style>
