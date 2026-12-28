<script setup lang="ts">
// Les remontées de la journée : attente au pied, durée, dénivelé et, avec un cardio, la
// récupération pendant la montée.
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS } from '../activityHelpers'
import { liftName, liftWaits, type SkiReport } from '../skiRuns'

const props = defineProps({
  report: { type: Object as PropType<SkiReport>, required: true },
  selection: { type: Object, default: null },
})
const emit = defineEmits(['select-segment'])

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || undefined

const rows = computed(() => {
  const { lifts, stops } = props.report.analysis
  const waits = liftWaits(lifts, stops)
  return lifts.map((l, i) => ({ ...l, wait: waits[i], name: liftName(l) }))
})
const hasHr = computed(() => rows.value.some((l) => l.hrStart != null))
const totalWait = computed(() => rows.value.reduce((sum, l) => sum + l.wait, 0))
// La remontée nommée la plus prise, si une l'a été plus d'une fois.
const favourite = computed(() => {
  const counts = new Map<string, number>()
  for (const l of rows.value) {
    if (l.ways.some((w) => w.name)) counts.set(l.name, (counts.get(l.name) ?? 0) + 1)
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0]
  return best && best[1] > 1 ? { name: best[0], count: best[1] } : null
})

function startTime(at?: string): string {
  return at ? new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) : '–'
}
function typeLabel(ways: { type: string }[]): string {
  const type = ways[0]?.type
  if (!type) return '–'
  const label = t(`strava.stats.lift_type_${type}`)
  return label.includes('lift_type_') ? type : label
}
function isSelected(r: { startIdx: number; endIdx: number }): boolean {
  const s = props.selection as { startIdx: number; endIdx: number } | null
  return !!s && s.startIdx === r.startIdx && s.endIdx === r.endIdx
}
function select(r: { startIdx: number; endIdx: number }) { emit('select-segment', r.startIdx, r.endIdx) }
</script>

<template>
  <template v-if="rows.length">
    <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.lifts_title') }}</h5>
    <p class="small mb-1">
      <span class="me-3 text-nowrap">{{ t('strava.stats.lifts_count') }} <strong>{{ rows.length }}</strong></span>
      <span class="me-3 text-nowrap" :title="t('strava.stats.lifts_wait_hint')">
        {{ t('strava.stats.lifts_wait_total') }} <strong>{{ formatHMS(totalWait) }}</strong>
      </span>
      <span v-if="favourite" class="text-nowrap">
        {{ t('strava.stats.lifts_favourite') }} <strong>{{ favourite.name }}</strong> ({{ favourite.count }} ×)
      </span>
    </p>
    <div class="table-responsive stats-table-scroll">
      <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
        <thead>
          <tr>
            <th>{{ t('strava.stats.runs_col_start') }}</th>
            <th>{{ t('strava.stats.lifts_col_name') }}</th>
            <th>{{ t('strava.stats.lifts_col_type') }}</th>
            <th :title="t('strava.stats.lifts_wait_hint')">{{ t('strava.stats.lifts_col_wait') }}</th>
            <th>{{ t('strava.stats.col_time') }}</th>
            <th>{{ t('strava.stats.lifts_col_gain') }}</th>
            <th v-if="hasHr" :title="t('strava.stats.lifts_hr_hint')">{{ t('strava.stats.lifts_col_hr') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="l in rows"
            :key="l.startIdx"
            class="climb-row"
            :class="{ 'climb-row-active': isSelected(l) }"
            role="button"
            tabindex="0"
            :title="t('strava.stats.lifts_click')"
            :aria-pressed="isSelected(l)"
            @click="select(l)"
            @keydown.enter.prevent="select(l)"
            @keydown.space.prevent="select(l)"
          >
            <td>{{ startTime(l.startedAt) }}</td>
            <td>{{ l.name }}</td>
            <td>{{ typeLabel(l.ways) }}</td>
            <td>{{ l.wait ? formatHMS(l.wait) : '–' }}</td>
            <td>{{ formatHMS(l.duration) }}</td>
            <td>{{ l.gain }} m</td>
            <td v-if="hasHr">{{ l.hrStart != null ? `${l.hrStart} → ${l.hrMin}` : '–' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>
</template>
