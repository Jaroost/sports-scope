<script setup lang="ts">
// Section « Descentes » d'une sortie de ski alpin / snowboard : répartition de la journée,
// une ligne par descente, la même descente les autres fois, et le bilan par saison.
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS, formatKm } from '../activityHelpers'
import { activityHref, kmh, pisteColor, pisteLabel, stopLabel, type SkiPass, type SkiReport, type SkiRun, type SkiStop } from '../skiRuns'
import SkiDaySummary from './SkiDaySummary.vue'
import SkiLiftsTable from './SkiLiftsTable.vue'
import SkiRecords from './SkiRecords.vue'

const props = defineProps({
  report: { type: Object as PropType<SkiReport>, required: true },
  selection: { type: Object, default: null },
})
const emit = defineEmits(['select-segment'])

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''

const runs = computed(() => props.report.analysis.runs)
const totals = computed(() => props.report.analysis.totals)
const hasTurns = computed(() => runs.value.some((r) => r.turns != null))
const hasHr = computed(() => runs.value.some((r) => r.avgHr != null))
const bestOf = (r: SkiRun) => props.report.runBests[String(r.index)]
const hasPistes = computed(() => runs.value.some((r) => r.pistes.length > 0))

const shares = computed(() => {
  const { elapsed, skiing, lift, other } = totals.value
  return [
    { key: 'skiing', value: skiing, color: 'bg-primary' },
    { key: 'lift', value: lift, color: 'bg-secondary' },
    { key: 'other', value: other, color: 'bg-warning' },
  ].map((s) => ({ ...s, pct: elapsed > 0 ? (s.value / elapsed) * 100 : 0 }))
})

const stops = computed(() => props.report.analysis.stops ?? [])
// Temps total par type de lieu, le plus lourd d'abord.
const stopShares = computed(() => {
  const sums = new Map<SkiStop['place'], number>()
  for (const s of stops.value) sums.set(s.place, (sums.get(s.place) ?? 0) + s.duration)
  // Les files comptent aussi les arrêts trop brefs pour être listés (même total que les remontées).
  const queued = props.report.analysis.lifts.reduce((sum, l) => sum + l.wait, 0)
  if (queued) sums.set('queue', queued)
  return [...sums].sort((a, b) => b[1] - a[1])
})

function isSelected(r: { startIdx: number; endIdx: number }): boolean {
  const s = props.selection as { startIdx: number; endIdx: number } | null
  return !!s && s.startIdx === r.startIdx && s.endIdx === r.endIdx
}
function select(r: { startIdx: number; endIdx: number }) { emit('select-segment', r.startIdx, r.endIdx) }

// La descente sélectionnée, comparée à ses autres passages (même départ, même arrivée).
const compared = computed(() => {
  const run = runs.value.find(isSelected)
  const passes = run ? props.report.history[String(run.index)] : null
  return run && passes ? { run, passes } : null
})

function startTime(r: { startedAt?: string }): string {
  return r.startedAt ? new Date(r.startedAt).toLocaleTimeString(lang || undefined, { hour: '2-digit', minute: '2-digit' }) : '–'
}
function passDate(p: SkiPass): string {
  return p.date ? new Date(p.date).toLocaleDateString(lang || undefined) : '–'
}
</script>

<template>
  <div class="stats-section stats-block">
    <h4 class="h6 mb-2 d-flex align-items-center gap-2">
      <i class="fa-solid fa-person-skiing text-primary" aria-hidden="true"></i>
      <span>{{ t('strava.stats.runs_title') }}</span>
      <i class="fa-regular fa-circle-question text-muted" :title="t('strava.stats.runs_hint')" aria-hidden="true"></i>
    </h4>

    <div class="progress-stacked mb-1" style="height: 0.6rem;">
      <div v-for="s in shares" :key="s.key" class="progress" :style="{ width: `${s.pct}%`, height: '0.6rem' }">
        <div class="progress-bar" :class="s.color"></div>
      </div>
    </div>
    <p class="small mb-2">
      <span v-for="s in shares" :key="s.key" class="me-3 text-nowrap">
        <span class="d-inline-block rounded-circle me-1" :class="s.color" style="width: 0.6rem; height: 0.6rem;"></span>
        {{ t(`strava.stats.runs_share_${s.key}`) }} <strong>{{ formatHMS(s.value) }}</strong>
        <span class="text-muted">({{ Math.round(s.pct) }} %)</span>
      </span>
    </p>
    <p class="small text-muted mb-2">
      {{ t('strava.stats.runs_count') }} : <strong>{{ totals.runs }}</strong>
      · D− {{ Math.round(totals.drop) }} m
      · {{ formatKm(totals.distance) }}
      · max {{ kmh(totals.maxSpeed) }} km/h
    </p>

    <div class="table-responsive stats-table-scroll">
      <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
        <thead>
          <tr>
            <th>#</th>
            <th>{{ t('strava.stats.runs_col_start') }}</th>
            <th v-if="hasPistes">{{ t('strava.stats.runs_col_piste') }}</th>
            <th>{{ t('strava.stats.col_time') }}</th>
            <th>{{ t('strava.stats.runs_col_drop') }}</th>
            <th>{{ t('strava.stats.seg_distance') }}</th>
            <th>{{ t('strava.stats.runs_col_avg') }}</th>
            <th>{{ t('strava.stats.runs_col_max') }}</th>
            <th>{{ t('strava.stats.runs_col_min') }}</th>
            <th>{{ t('strava.stats.runs_col_grade') }}</th>
            <th v-if="hasTurns">{{ t('strava.stats.runs_col_turns') }}</th>
            <th v-if="hasHr">{{ t('strava.stats.runs_col_hr') }}</th>
            <th>{{ t('strava.stats.runs_col_pauses') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in runs"
            :key="r.index"
            class="climb-row"
            :class="{ 'climb-row-active': isSelected(r) }"
            role="button"
            tabindex="0"
            :title="t('strava.stats.runs_click')"
            :aria-pressed="isSelected(r)"
            @click="select(r)"
            @keydown.enter.prevent="select(r)"
            @keydown.space.prevent="select(r)"
          >
            <td>{{ r.index }}</td>
            <td>{{ startTime(r) }}</td>
            <td v-if="hasPistes">
              <div v-for="(p, i) in r.pistes" :key="i" :class="{ 'text-muted': !p.ref && !p.name }">
                <span
                  class="d-inline-block rounded-circle border me-1"
                  :style="{ background: pisteColor(p.difficulty), width: '0.65rem', height: '0.65rem' }"
                  :title="p.difficulty ? t(`strava.stats.piste_${p.difficulty}`) : ''"
                ></span>{{ pisteLabel(p) }}
              </div>
            </td>
            <td>
              {{ formatHMS(r.duration) }}
              <i
                v-if="bestOf(r)?.current"
                class="fa-solid fa-trophy text-warning ms-1"
                :title="t('strava.stats.runs_best')"
                :aria-label="t('strava.stats.runs_best')"
              ></i>
            </td>
            <td>{{ r.drop }} m</td>
            <td>{{ formatKm(r.distance) }}</td>
            <td>{{ kmh(r.avgSpeed) }}</td>
            <td>{{ kmh(r.maxSpeed) }}</td>
            <td>{{ kmh(r.minSpeed) }}</td>
            <td>
              {{ r.avgGrade != null ? `${Math.round(r.avgGrade)} %` : '–' }}
              <span v-if="r.maxGrade != null" class="text-muted small">(max {{ Math.round(r.maxGrade) }} %)</span>
            </td>
            <td v-if="hasTurns">{{ r.turns != null ? `≈ ${r.turns}` : '–' }}</td>
            <td v-if="hasHr">
              {{ r.avgHr ?? '–' }}
              <span v-if="r.maxHr != null" class="text-muted small">(max {{ r.maxHr }})</span>
            </td>
            <td>{{ r.pauses }}<span v-if="r.pauses" class="text-muted small"> ({{ formatHMS(r.pausedSeconds) }})</span></td>
          </tr>
        </tbody>
      </table>
    </div>

    <template v-if="compared">
      <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.runs_compare', { index: compared.run.index }) }}</h5>
      <p v-if="bestOf(compared.run)" class="small mb-1">
        <i class="fa-solid fa-trophy text-warning me-1" aria-hidden="true"></i>
        {{ t('strava.stats.runs_best_time') }} <strong>{{ formatHMS(bestOf(compared.run).duration) }}</strong>
      </p>
      <div class="table-responsive stats-table-scroll">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('strava.stats.runs_col_date') }}</th>
              <th>#</th>
              <th>{{ t('strava.stats.col_time') }}</th>
              <th>{{ t('strava.stats.runs_col_avg') }}</th>
              <th>{{ t('strava.stats.runs_col_max') }}</th>
              <th>{{ t('strava.stats.runs_col_pauses') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="p in compared.passes" :key="`${p.source}-${p.id}-${p.index}`" :class="{ 'table-active': p.current }">
              <td>
                <a v-if="!p.current" :href="activityHref(p)">{{ passDate(p) }}</a>
                <strong v-else>{{ passDate(p) }}</strong>
              </td>
              <td>{{ p.index }}</td>
              <td>{{ formatHMS(p.duration) }}</td>
              <td>{{ kmh(p.avgSpeed) }}</td>
              <td>{{ kmh(p.maxSpeed) }}</td>
              <td>{{ p.pausedSeconds ? formatHMS(p.pausedSeconds) : '–' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <SkiLiftsTable :report="report" :selection="selection" @select-segment="(a: number, b: number) => emit('select-segment', a, b)" />

    <SkiDaySummary :report="report" :selection="selection" @select-segment="(a: number, b: number) => emit('select-segment', a, b)" />

    <template v-if="stops.length">
      <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.stops_title') }}</h5>
      <p class="small mb-1">
        <span v-for="[place, seconds] in stopShares" :key="place" class="me-3 text-nowrap">
          {{ t(`strava.stats.stop_total_${place}`) }} <strong>{{ formatHMS(seconds) }}</strong>
        </span>
      </p>
      <div class="table-responsive stats-table-scroll">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('strava.stats.runs_col_start') }}</th>
              <th>{{ t('strava.stats.col_time') }}</th>
              <th>{{ t('strava.stats.stops_col_place') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="s in stops"
              :key="s.startIdx"
              class="climb-row"
              :class="{ 'climb-row-active': isSelected(s) }"
              role="button"
              tabindex="0"
              :title="t('strava.stats.stops_click')"
              :aria-pressed="isSelected(s)"
              @click="select(s)"
              @keydown.enter.prevent="select(s)"
              @keydown.space.prevent="select(s)"
            >
              <td>{{ startTime(s) }}</td>
              <td>{{ formatHMS(s.duration) }}</td>
              <td>{{ stopLabel(s) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <SkiRecords :report="report" />

    <template v-if="report.seasons.length">
      <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.season_title') }}</h5>
      <div class="table-responsive">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('strava.stats.season_col') }}</th>
              <th>{{ t('strava.stats.season_days') }}</th>
              <th>{{ t('strava.stats.runs_title') }}</th>
              <th>{{ t('strava.stats.runs_col_drop') }}</th>
              <th>{{ t('strava.stats.seg_distance') }}</th>
              <th>{{ t('strava.stats.runs_share_skiing') }}</th>
              <th>{{ t('strava.stats.runs_col_max') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in report.seasons" :key="s.season" :class="{ 'table-active': s.season === report.season }">
              <td>{{ s.season }}</td>
              <td>{{ s.days }}</td>
              <td>{{ s.runs }}</td>
              <td>{{ Math.round(s.drop) }} m</td>
              <td>{{ formatKm(s.distance) }}</td>
              <td>{{ formatHMS(s.skiing) }}</td>
              <td><a :href="activityHref(s.maxSpeedActivity)">{{ kmh(s.maxSpeed) }}</a></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="report.missing" class="small text-muted mt-1 mb-0">
        {{ t('strava.stats.season_missing', { count: report.missing }) }}
      </p>
    </template>
  </div>
</template>
