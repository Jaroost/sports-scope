<script setup lang="ts">
// Section « Natation » d'une sortie : synthèse, séries et repos, nages, longueurs,
// meilleurs temps et zones d'allure. Le calcul est dans `swim.ts`.
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS } from '../activityHelpers'
import {
  STROKE_COLORS, formatPace100, groupSets, lengthStats, pace100, repsFromLaps, repsFromLengths, zoneTimes,
  type SwimData, type SwimReport,
} from '../swim'

const props = defineProps({
  activity: { type: Object, required: true },
  openWater: { type: Boolean, default: false },
  report: { type: Object as PropType<SwimReport | null>, default: null },
})

const swim = computed(() => (props.activity.swim ?? null) as SwimData | null)
const reps = computed(() => {
  if (props.openWater) return []
  return swim.value ? repsFromLengths(swim.value) : repsFromLaps(props.activity.laps)
})
const sets = computed(() => groupSets(reps.value))
const detail = computed(() => (swim.value ? lengthStats(swim.value) : null))

const swimTime = computed(() => Number(props.activity.moving_time) || 0)
const restTime = computed(() => Math.max(0, (Number(props.activity.elapsed_time) || 0) - swimTime.value))
const distance = computed(() => Number(props.activity.distance) || 0)
const avgPace = computed(() => pace100(distance.value, swimTime.value))
const bestRep = computed(() => {
  const paces = reps.value.filter((r) => r.distance >= 45).map((r) => pace100(r.distance, r.duration) as number)
  return paces.length ? Math.min(...paces) : null
})

const tiles = computed(() => {
  const d = detail.value
  return [
    { key: 'distance', value: `${Math.round(distance.value)} m` },
    { key: 'pace', value: `${formatPace100(avgPace.value)} /100 m` },
    bestRep.value != null && { key: 'best_rep', value: `${formatPace100(bestRep.value)} /100 m` },
    { key: 'swim_time', value: formatHMS(swimTime.value) },
    restTime.value > 0 && { key: 'rest_time', value: `${formatHMS(restTime.value)} (${Math.round((restTime.value / (swimTime.value + restTime.value)) * 100)} %)` },
    swim.value && { key: 'pool', value: `${swim.value.pool_length} m` },
    d && { key: 'lengths', value: String(d.count) },
    d?.swolf != null && { key: 'swolf', value: String(Math.round(d.swolf)) },
    d?.strokesPerLength != null && { key: 'strokes', value: d.strokesPerLength.toFixed(1) },
    d?.distancePerStroke != null && { key: 'dps', value: `${d.distancePerStroke.toFixed(2)} m` },
    Number.isFinite(props.activity.average_cadence) && { key: 'cadence', value: `${Math.round(props.activity.average_cadence)} /min` },
  ].filter(Boolean) as { key: string; value: string }[]
})

// Barres par longueur : plus c'est haut, plus c'est rapide.
const bars = computed(() => {
  const active = swim.value?.lengths.filter((l) => l.active) ?? []
  if (!active.length) return []
  const speeds = active.map((l) => 1 / l.duration)
  const max = Math.max(...speeds)
  const min = Math.min(...speeds)
  return active.map((l, i) => ({
    index: i + 1,
    height: 30 + (max > min ? ((speeds[i] - min) / (max - min)) * 70 : 70),
    color: STROKE_COLORS[l.stroke ?? ''] ?? '#0d6efd',
    title: `${i + 1} · ${strokeName(l.stroke)} · ${l.duration.toFixed(1)} s${l.strokes != null ? ` · ${l.strokes} ${t('swim.strokes_unit')}` : ''}`,
  }))
})

const zones = computed(() => {
  const css = props.report?.css?.s_per_100
  if (!css || !reps.value.length) return []
  const list = zoneTimes(reps.value, css)
  const total = list.reduce((s, z) => s + z.duration, 0)
  return list.map((z) => ({ ...z, pct: total > 0 ? (z.duration / total) * 100 : 0 }))
})

function zoneRange(z: { paceFrom: number | null; paceTo: number | null }): string {
  if (z.paceTo == null) return `> ${formatPace100(z.paceFrom)}`
  if (z.paceFrom == null) return `< ${formatPace100(z.paceTo)}`
  return `${formatPace100(z.paceFrom)} – ${formatPace100(z.paceTo)}`
}

function strokeName(stroke: string | null): string {
  return stroke ? t(`swim.stroke.${stroke}`) : t('swim.stroke.unknown')
}
</script>

<template>
  <div class="stats-section stats-block">
    <h4 class="h6 mb-2 d-flex align-items-center gap-2">
      <i class="fa-solid fa-person-swimming text-primary" aria-hidden="true"></i>
      <span>{{ t('swim.title') }}</span>
    </h4>

    <div class="row g-2 mb-3">
      <div v-for="tile in tiles" :key="tile.key" class="col-6 col-md-3">
        <div class="border rounded p-2 h-100" :title="t(`swim.hint.${tile.key}`)">
          <div class="text-muted small">{{ t(`swim.tile.${tile.key}`) }}</div>
          <div class="fw-semibold">{{ tile.value }}</div>
        </div>
      </div>
    </div>
    <p v-if="openWater" class="small text-muted">{{ t('swim.open_water_note') }}</p>

    <template v-if="sets.length">
      <h5 class="h6 mb-1">{{ t('swim.sets_title') }}</h5>
      <div class="table-responsive stats-table-scroll mb-3">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('swim.col_set') }}</th>
              <th v-if="swim">{{ t('swim.col_stroke') }}</th>
              <th>{{ t('swim.col_pace') }}</th>
              <th>{{ t('swim.col_best') }}</th>
              <th>{{ t('swim.col_worst') }}</th>
              <th>{{ t('swim.col_rest') }}</th>
              <th :title="t('swim.fade_hint')">{{ t('swim.col_fade') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(set, i) in sets" :key="i">
              <td class="fw-semibold">{{ set.count }} × {{ set.distance }} m</td>
              <td v-if="swim">{{ strokeName(set.stroke) }}</td>
              <td>{{ formatPace100(set.pace) }}</td>
              <td>{{ set.count > 1 ? formatPace100(set.best) : '–' }}</td>
              <td>{{ set.count > 1 ? formatPace100(set.worst) : '–' }}</td>
              <td>{{ set.rest != null ? `${Math.round(set.rest)} s` : '–' }}</td>
              <td>{{ set.fade != null ? `${set.fade > 0 ? '+' : ''}${set.fade.toFixed(1)} %` : '–' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="detail?.strokes.length">
      <h5 class="h6 mb-1">{{ t('swim.strokes_title') }}</h5>
      <div class="table-responsive mb-3">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('swim.col_stroke') }}</th>
              <th>{{ t('swim.tile.distance') }}</th>
              <th>{{ t('swim.col_pace') }}</th>
              <th :title="t('swim.hint.swolf')">SWOLF</th>
              <th :title="t('swim.hint.strokes')">{{ t('swim.tile.strokes') }}</th>
              <th :title="t('swim.hint.dps')">{{ t('swim.tile.dps') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in detail.strokes" :key="s.stroke">
              <td>
                <span class="d-inline-block rounded-circle me-1" :style="{ background: STROKE_COLORS[s.stroke], width: '0.65rem', height: '0.65rem' }"></span>
                {{ strokeName(s.stroke) }}
              </td>
              <td>{{ s.distance }} m</td>
              <td>{{ formatPace100(s.pace) }}</td>
              <td>{{ s.swolf != null ? Math.round(s.swolf) : '–' }}</td>
              <td>{{ s.strokesPerLength != null ? s.strokesPerLength.toFixed(1) : '–' }}</td>
              <td>{{ s.distancePerStroke != null ? `${s.distancePerStroke.toFixed(2)} m` : '–' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="bars.length">
      <h5 class="h6 mb-1">{{ t('swim.lengths_title') }}</h5>
      <p class="small text-muted mb-1">{{ t('swim.lengths_hint') }}</p>
      <div class="swim-bars mb-3">
        <div v-for="b in bars" :key="b.index" class="swim-bar" :style="{ height: `${b.height}%`, background: b.color }" :title="b.title"></div>
      </div>
    </template>

    <template v-if="report?.bests.length">
      <h5 class="h6 mb-1">{{ t('swim.bests_title') }}</h5>
      <div class="table-responsive mb-3">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('swim.tile.distance') }}</th>
              <th>{{ t('strava.stats.col_time') }}</th>
              <th>{{ t('swim.col_pace') }}</th>
              <th>{{ t('swim.col_rank') }}</th>
              <th>{{ t('swim.col_previous') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="b in report.bests" :key="b.distance">
              <td>{{ b.distance }} m</td>
              <td>{{ formatHMS(b.seconds) }}</td>
              <td>{{ formatPace100(pace100(b.distance, b.seconds)) }}</td>
              <td>
                <i v-if="b.rank <= 3" class="fa-solid fa-medal me-1" :style="{ color: ['#f5b301', '#9aa4b0', '#cd7f32'][b.rank - 1] }" aria-hidden="true"></i>
                {{ b.rank }} / {{ b.count }}
              </td>
              <td>{{ b.previous_best != null ? formatHMS(b.previous_best) : '–' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="zones.length && report?.css">
      <h5 class="h6 mb-1">{{ t('swim.zones_title') }}</h5>
      <p class="small text-muted mb-1">
        {{ t('swim.css_value', { pace: formatPace100(report.css.s_per_100) }) }} — {{ t(`swim.css_source.${report.css.source}`) }}
      </p>
      <div class="table-responsive">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <tbody>
            <tr v-for="z in zones" :key="z.key">
              <td>{{ t(`swim.zone.${z.key}`) }}</td>
              <td class="text-muted">{{ zoneRange(z) }} /100 m</td>
              <td>{{ z.distance }} m</td>
              <td style="min-width: 8rem">
                <div class="progress" style="height: 0.5rem"><div class="progress-bar" :style="{ width: `${z.pct}%`, background: z.color }"></div></div>
              </td>
              <td>{{ Math.round(z.pct) }} %</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
    <p v-else-if="report && !report.css" class="small text-muted mb-0">{{ t('swim.css_missing') }}</p>
  </div>
</template>

<style scoped>
.swim-bars {
  display: flex;
  align-items: flex-end;
  gap: 1px;
  height: 6rem;
  overflow-x: auto;
}
.swim-bar {
  flex: 1 0 3px;
  max-width: 1.5rem;
}
</style>
