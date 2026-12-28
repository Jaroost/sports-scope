<script setup lang="ts">
// Section « Ski de randonnée » : temps de la journée, montées et descentes, terrain sous la
// trace (pente, orientation, soleil) et progression à la montée.
import { computed, shallowRef, watch, type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS, formatKm } from '../activityHelpers'
import { kmh, pisteColor, pisteLabel } from '../skiRuns'
import { TOUR_TIME_KEYS, type TourLeg, type TourReport } from '../tourReport'
import {
  ASPECTS, SLOPE_CLASSES, SLOPE_COLORS, aspectDistances, computeTerrain, legTerrain,
  slopeDistances, type TerrainSample,
} from '../tourTerrain'

const props = defineProps({
  report: { type: Object as PropType<TourReport>, required: true },
  streams: { type: Object, default: null },
  selection: { type: Object, default: null },
})
const emit = defineEmits(['select-segment'])

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

const analysis = computed(() => props.report.analysis)
const totals = computed(() => analysis.value.totals)
const climbs = computed(() => analysis.value.legs.filter((l) => l.dir === 'up'))
const descents = computed(() => analysis.value.legs.filter((l) => l.dir === 'down'))
const hasHr = computed(() => analysis.value.legs.some((l) => l.avgHr != null))

const TIME_COLORS = { up: 'bg-success', down: 'bg-primary', transitions: 'bg-warning', pauses: 'bg-danger', other: 'bg-secondary' }
const shares = computed(() => {
  const time = analysis.value.time
  const sum = TOUR_TIME_KEYS.reduce((n, k) => n + time[k], 0)
  return TOUR_TIME_KEYS.filter((k) => time[k] > 0)
    .map((k) => ({ key: k, value: time[k], color: TIME_COLORS[k], pct: (time[k] / sum) * 100 }))
})

// ─── Terrain : calculé ici, les tuiles d'altitude étant lues par le navigateur ───
const terrain = shallowRef<TerrainSample[] | null>(null)
const terrainState = shallowRef<'loading' | 'ready' | 'none' | 'error'>('loading')
let generation = 0
async function loadTerrain() {
  const mine = ++generation
  const latlng = props.streams?.latlng?.data
  if (!Array.isArray(latlng) || latlng.length < 2) { terrainState.value = 'none'; return }
  terrainState.value = 'loading'
  try {
    const departure = props.report.startedAt ? new Date(props.report.startedAt) : null
    const result = await computeTerrain(latlng, props.streams?.time?.data ?? [], departure)
    if (mine !== generation) return
    terrain.value = result
    terrainState.value = result.length ? 'ready' : 'none'
  } catch {
    if (mine === generation) terrainState.value = 'error'
  }
}
watch(() => props.streams, loadTerrain, { immediate: true })

const byLeg = computed(() => new Map(
  terrain.value ? analysis.value.legs.map((l) => [l.startIdx, legTerrain(terrain.value!, l)]) : [],
))
const slopeRows = computed(() => {
  if (!terrain.value) return []
  return ([['up', climbs.value], ['down', descents.value]] as const).map(([dir, legs]) => {
    const meters = slopeDistances(terrain.value!, legs)
    const sum = meters.reduce((a, b) => a + b, 0)
    return { dir, parts: meters.map((m, i) => ({ i, m, pct: sum ? (m / sum) * 100 : 0 })).filter((p) => p.m > 0) }
  }).filter((r) => r.parts.length)
})
const aspectRows = computed(() => {
  if (!terrain.value) return []
  const meters = aspectDistances(terrain.value, descents.value)
  const max = Math.max(...meters)
  return max ? meters.map((m, i) => ({ key: ASPECTS[i], m, pct: (m / max) * 100 })) : []
})
function slopeLabel(i: number): string {
  if (i === 0) return `< ${SLOPE_CLASSES[1]}°`
  return i === SLOPE_CLASSES.length - 1 ? `> ${SLOPE_CLASSES[i]}°` : `${SLOPE_CLASSES[i]}–${SLOPE_CLASSES[i + 1]}°`
}
function aspectLabel(i: number | null | undefined): string {
  return i == null ? '–' : t(`tour.aspect.${ASPECTS[i]}`)
}

function isSelected(l: TourLeg): boolean {
  const s = props.selection as { startIdx: number; endIdx: number } | null
  return !!s && s.startIdx === l.startIdx && s.endIdx === l.endIdx
}
function select(l: TourLeg) { emit('select-segment', l.startIdx, l.endIdx) }

const hasPistes = computed(() => analysis.value.catalog && descents.value.some((l) => l.sections?.length))
// La descente sélectionnée, comparée à ses autres passages (même départ, même arrivée).
const compared = computed(() => {
  const run = descents.value.find(isSelected)
  const passes = run ? props.report.history[String(run.index)] : null
  return run && passes ? { run, passes } : null
})
const hasTurns = computed(() => descents.value.some((l) => l.turns != null))
function startTime(l: TourLeg): string {
  const offset = props.streams?.time?.data?.[l.startIdx]
  if (!props.report.startedAt || offset == null) return '–'
  const at = new Date(new Date(props.report.startedAt).getTime() + offset * 1000)
  return at.toLocaleTimeString(lang || undefined, { hour: '2-digit', minute: '2-digit' })
}

function halves(l: TourLeg): string {
  const [a, b] = l.halves ?? []
  return a?.vam != null && b?.vam != null ? `${a.vam} → ${b.vam}` : '–'
}
function halvesHr(l: TourLeg): string {
  const [a, b] = l.halves ?? []
  return a?.avgHr != null && b?.avgHr != null ? `${a.avgHr} → ${b.avgHr} bpm` : ''
}
function activityHref(a: { source: string; id: string }): string {
  return `${localePrefix}${a.source === 'imported' ? '/imported_activities' : '/activities'}/${a.id}`
}
function day(date: string | null): string {
  return date ? new Date(date).toLocaleDateString(lang || undefined) : '–'
}
const bestEfficiency = computed(() => Math.max(0, ...props.report.outings.map((o) => o.efficiency ?? 0)))
</script>

<template>
  <div class="stats-section stats-block">
    <h4 class="h6 mb-2 d-flex align-items-center gap-2">
      <i class="fa-solid fa-person-skiing-nordic text-primary" aria-hidden="true"></i>
      <span>{{ t('tour.title') }}</span>
      <i class="fa-regular fa-circle-question text-muted" :title="t('tour.hint')" aria-hidden="true"></i>
    </h4>

    <div class="progress-stacked mb-1" style="height: 0.6rem;">
      <div v-for="s in shares" :key="s.key" class="progress" :style="{ width: `${s.pct}%`, height: '0.6rem' }">
        <div class="progress-bar" :class="s.color"></div>
      </div>
    </div>
    <p class="small mb-2">
      <span v-for="s in shares" :key="s.key" class="me-3 text-nowrap">
        <span class="d-inline-block rounded-circle me-1" :class="s.color" style="width: 0.6rem; height: 0.6rem;"></span>
        {{ t(`tour.time.${s.key}`) }} <strong>{{ formatHMS(s.value) }}</strong>
        <span class="text-muted">({{ Math.round(s.pct) }} %)</span>
      </span>
    </p>

    <template v-if="climbs.length">
      <h5 class="h6 mt-3 mb-1">{{ t('tour.climbs') }}</h5>
      <div class="table-responsive stats-table-scroll">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>#</th>
              <th>D+</th>
              <th>{{ t('strava.stats.seg_distance') }}</th>
              <th>{{ t('tour.col.moving') }}</th>
              <th :title="t('tour.col.vam_hint')">m/h</th>
              <th :title="t('tour.col.halves_hint')">{{ t('tour.col.halves') }}</th>
              <th v-if="hasHr">{{ t('tour.col.hr') }}</th>
              <th :title="t('tour.col.munter_hint')">Munter</th>
              <th>{{ t('tour.col.grade') }}</th>
              <th v-if="terrain">{{ t('tour.col.sun') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(l, i) in climbs" :key="l.startIdx" class="climb-row" :class="{ 'climb-row-active': isSelected(l) }"
              role="button" tabindex="0" :aria-pressed="isSelected(l)"
              @click="select(l)" @keydown.enter.prevent="select(l)" @keydown.space.prevent="select(l)"
            >
              <td>{{ i + 1 }}</td>
              <td>{{ l.gain }} m <span class="text-muted small">({{ l.startAlt }}–{{ l.endAlt }})</span></td>
              <td>{{ formatKm(l.distance) }}</td>
              <td>{{ formatHMS(l.moving) }}<span v-if="l.duration - l.moving >= 60" class="text-muted small"> / {{ formatHMS(l.duration) }}</span></td>
              <td><strong>{{ l.vam ?? '–' }}</strong></td>
              <td>{{ halves(l) }} <span class="text-muted small">{{ halvesHr(l) }}</span></td>
              <td v-if="hasHr">{{ l.avgHr ?? '–' }}</td>
              <td>{{ l.munter ?? '–' }}</td>
              <td>{{ l.avgGrade != null ? `${Math.round(l.avgGrade)} %` : '–' }}</td>
              <td v-if="terrain">{{ byLeg.get(l.startIdx)?.sunPct != null ? `${byLeg.get(l.startIdx)!.sunPct} %` : '–' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="descents.length">
      <h5 class="h6 mt-3 mb-1">{{ t('tour.descents') }}</h5>
      <div class="table-responsive stats-table-scroll">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>#</th>
              <th>{{ t('strava.stats.runs_col_start') }}</th>
              <th v-if="hasPistes">{{ t('strava.stats.runs_col_piste') }}</th>
              <th>D−</th>
              <th>{{ t('strava.stats.seg_distance') }}</th>
              <th>{{ t('strava.stats.col_time') }}</th>
              <th>{{ t('strava.stats.runs_col_avg') }}</th>
              <th>{{ t('strava.stats.runs_col_max') }}</th>
              <th>{{ t('strava.stats.runs_col_min') }}</th>
              <th>{{ t('strava.stats.runs_col_grade') }}</th>
              <th v-if="hasTurns">{{ t('strava.stats.runs_col_turns') }}</th>
              <th>{{ t('strava.stats.runs_col_pauses') }}</th>
              <template v-if="terrain">
                <th>{{ t('tour.col.max_slope') }}</th>
                <th>{{ t('tour.col.aspect') }}</th>
                <th>{{ t('tour.col.sun') }}</th>
              </template>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(l, i) in descents" :key="l.startIdx" class="climb-row" :class="{ 'climb-row-active': isSelected(l) }"
              role="button" tabindex="0" :aria-pressed="isSelected(l)"
              @click="select(l)" @keydown.enter.prevent="select(l)" @keydown.space.prevent="select(l)"
            >
              <td>{{ i + 1 }}</td>
              <td>{{ startTime(l) }}</td>
              <td v-if="hasPistes">
                <span v-if="!l.pistes?.length" class="text-muted">{{ t('tour.off_piste') }}</span>
                <div v-for="(p, k) in l.pistes" :key="k" :class="{ 'text-muted': !p.ref && !p.name }">
                  <span
                    class="d-inline-block rounded-circle border me-1"
                    :style="{ background: pisteColor(p.difficulty), width: '0.65rem', height: '0.65rem' }"
                    :title="p.difficulty ? t(`strava.stats.piste_${p.difficulty}`) : ''"
                  ></span>{{ pisteLabel(p) }}
                </div>
              </td>
              <td>{{ l.gain }} m <span class="text-muted small">({{ l.startAlt }}–{{ l.endAlt }})</span></td>
              <td>{{ formatKm(l.distance) }}</td>
              <td>{{ formatHMS(l.duration) }}</td>
              <td>{{ kmh(l.avgSpeed) }}</td>
              <td>{{ kmh(l.maxSpeed) }}</td>
              <td>{{ kmh(l.minSpeed) }}</td>
              <td>
                {{ l.avgGrade != null ? `${Math.round(l.avgGrade)} %` : '–' }}
                <span v-if="l.maxGrade != null" class="text-muted small">(max {{ Math.round(l.maxGrade) }} %)</span>
              </td>
              <td v-if="hasTurns">{{ l.turns != null ? `≈ ${l.turns}` : '–' }}</td>
              <td>{{ l.pauses ?? '–' }}<span v-if="l.pauses" class="text-muted small"> ({{ formatHMS(l.pausedSeconds ?? 0) }})</span></td>
              <template v-if="terrain">
                <td>{{ byLeg.get(l.startIdx)?.maxSlope != null ? `${byLeg.get(l.startIdx)!.maxSlope}°` : '–' }}</td>
                <td>{{ aspectLabel(byLeg.get(l.startIdx)?.aspect) }}</td>
                <td>{{ byLeg.get(l.startIdx)?.sunPct != null ? `${byLeg.get(l.startIdx)!.sunPct} %` : '–' }}</td>
              </template>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="compared">
      <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.runs_compare', { index: compared.run.index }) }}</h5>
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
                <a v-if="!p.current" :href="activityHref(p)">{{ day(p.date) }}</a>
                <strong v-else>{{ day(p.date) }}</strong>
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

    <h5 class="h6 mt-3 mb-1">{{ t('tour.terrain') }}</h5>
    <p v-if="terrainState === 'loading'" class="small text-muted mb-0">{{ t('tour.terrain_loading') }}</p>
    <p v-else-if="terrainState === 'error'" class="small text-muted mb-0">
      {{ t('tour.terrain_error') }}
      <button type="button" class="btn btn-link btn-sm p-0 align-baseline" @click="loadTerrain">{{ t('tour.retry') }}</button>
    </p>
    <template v-else-if="terrainState === 'ready'">
      <div v-for="row in slopeRows" :key="row.dir" class="mb-2">
        <div class="small">{{ t(`tour.time.${row.dir}`) }}</div>
        <div class="progress-stacked" style="height: 0.6rem;">
          <div v-for="p in row.parts" :key="p.i" class="progress" :style="{ width: `${p.pct}%`, height: '0.6rem' }">
            <div class="progress-bar" :style="{ background: SLOPE_COLORS[p.i] }"></div>
          </div>
        </div>
        <div class="small">
          <span v-for="p in row.parts" :key="p.i" class="me-3 text-nowrap">
            <span class="d-inline-block rounded-circle me-1" :style="{ background: SLOPE_COLORS[p.i], width: '0.6rem', height: '0.6rem' }"></span>
            {{ slopeLabel(p.i) }} <strong>{{ formatKm(p.m) }}</strong>
          </span>
        </div>
      </div>
      <template v-if="aspectRows.length">
        <div class="small mb-1">{{ t('tour.aspects') }}</div>
        <div v-for="a in aspectRows" :key="a.key" class="d-flex align-items-center gap-2 small">
          <span style="width: 2rem;">{{ t(`tour.aspect.${a.key}`) }}</span>
          <div class="flex-grow-1"><div class="bg-primary rounded" :style="{ width: `${a.pct}%`, height: '0.5rem' }"></div></div>
          <span class="text-muted text-end" style="width: 4.5rem;">{{ a.m ? formatKm(a.m) : '' }}</span>
        </div>
      </template>
      <p class="small text-muted mt-1 mb-0">{{ t('tour.terrain_note') }}</p>
    </template>
    <p v-else class="small text-muted mb-0">{{ t('tour.terrain_none') }}</p>

    <template v-if="report.outings.length > 1">
      <h5 class="h6 mt-3 mb-1">{{ t('tour.progress') }}</h5>
      <p class="small text-muted mb-1">{{ t('tour.progress_hint') }}</p>
      <div class="table-responsive stats-table-scroll">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('strava.stats.runs_col_date') }}</th>
              <th>D+</th>
              <th>m/h</th>
              <th>{{ t('tour.col.hr') }}</th>
              <th>{{ t('tour.col.efficiency') }}</th>
              <th style="min-width: 6rem;"></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="o in report.outings" :key="`${o.source}-${o.id}`" :class="{ 'table-active': o.current }">
              <td :title="o.name ?? ''">
                <a v-if="!o.current" :href="activityHref(o)">{{ day(o.date) }}</a>
                <strong v-else>{{ day(o.date) }}</strong>
              </td>
              <td>{{ o.gain }} m</td>
              <td>{{ o.vam ?? '–' }}</td>
              <td>{{ o.avgHr ?? '–' }}</td>
              <td>{{ o.efficiency != null ? `${o.efficiency} m` : '–' }}</td>
              <td>
                <div v-if="o.efficiency && bestEfficiency" class="bg-success rounded" :style="{ width: `${(o.efficiency / bestEfficiency) * 100}%`, height: '0.5rem' }"></div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <template v-if="report.seasons.length">
      <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.season_title') }}</h5>
      <div class="table-responsive">
        <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
          <thead>
            <tr>
              <th>{{ t('strava.stats.season_col') }}</th>
              <th>{{ t('strava.stats.season_days') }}</th>
              <th>D+</th>
              <th>{{ t('tour.col.biggest') }}</th>
              <th>m/h</th>
              <th>{{ t('tour.col.efficiency') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="s in report.seasons" :key="s.season" :class="{ 'table-active': s.season === report.season }">
              <td>{{ s.season }}</td>
              <td>{{ s.days }}</td>
              <td>{{ s.gain }} m</td>
              <td>{{ s.biggest != null ? `${s.biggest} m` : '–' }}</td>
              <td>{{ s.vam ?? '–' }}</td>
              <td>{{ s.efficiency != null ? `${s.efficiency} m` : '–' }}</td>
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
