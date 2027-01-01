<script setup lang="ts">
// Voyage de plusieurs jours : les jours (découpés par les jalons) placés dans un calendrier,
// avec le temps prévu au départ de chacun. Les dates vivent dans les points d'étape : elles
// sont enregistrées avec l'itinéraire.
import { computed, ref, watch } from 'vue'
import BuilderDialog from './BuilderDialog.vue'
import DepartureWeather from './DepartureWeather.vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { placesStore } from '../stores/placesStore'
import { categoryForType } from '../poiCategories'
import { formatDistanceShort, formatDuration, geometrySignature } from '../routeHelpers'
import { buildStages, cumulative, equalTimeBoundaries, stageGpx, MAX_STAGES, type Stage } from '../stages'
import {
  addDays, dayStartsIdx, daysBetween, departures, earliestDate, isoDay, moveDay, parseDay, splitAt, stageCuts, withDates,
  DEFAULT_START, type Stage as DayStage,
} from '../trip'
import type { Effort } from '../climbPlan'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: []; 'need-places': []; changed: [] }>()

/** Au-delà, la localité ne nomme plus la fin d'étape. */
const NAME_RADIUS_M = 3000

const localePrefix = document.documentElement.lang ? `/${document.documentElement.lang}` : ''

watch(() => props.show, (show) => {
  if (!show) return
  if (placesStore.loadedFor.value !== geometrySignature(routeStore.geometry.value) && !placesStore.isFetchingPlaces.value) emit('need-places')
  selected.value = null
  const first = stageList.value.find((s) => s.date)?.date
  month.value = monthOf(first ?? isoDay(new Date()))
})

const starts = computed(() => dayStartsIdx(routeStore.waypoints.value))
const stageList = computed((): DayStage[] => starts.value.map((i) => routeStore.waypoints.value[i].stage as DayStage))
const dates = computed(() => stageList.value.map((s) => s.date))
const departureTimes = computed(() => departures(stageList.value, new Date()))

// Un jour sans tracé (jalon posé sur le dernier point) n'a pas de statistiques.
const days = computed(() => {
  if (!props.show || !starts.value.length) return []
  const geom = routeStore.geometry.value
  const cum = cumulative(geom)
  const cuts = stageCuts(routeStore.waypoints.value, geom)
  const segments = buildStages(geom, routeStore.ridingSeconds.value, cuts.map((c) => cum[c]))
  return stageList.value.map((stage, i) => {
    const from = i ? cuts[i - 1] : 0
    const segment: Stage | null = segments.find((s) => s.fromIdx === from) ?? null
    const saved = routeStore.savedDays.value.find((d) => d.share_token && d.position === i)
    return { stage, segment, saved, point: geom[from] ? [geom[from][0], geom[from][1]] as [number, number] : null }
  })
})

function commit(wps: typeof routeStore.waypoints.value) {
  routeStore.waypoints.value = wps
}

// ─── Découpage ──────────────────────────────────────────────────────────────────

function split(count: number) {
  const geom = routeStore.geometry.value
  if (geom.length < 2) return
  const cum = cumulative(geom)
  const boundaries = equalTimeBoundaries(cum, routeStore.ridingSeconds.value, count)
  const cuts = boundaries.map((m) => cum.findIndex((d) => d >= m))
  commit(splitAt(routeStore.waypoints.value, geom, cuts))
  emit('changed')
}

function removeSplit(i: number) {
  const wp = starts.value[i]
  commit(routeStore.waypoints.value.map((w, k) => {
    if (k !== wp) return w
    const { stage: _, ...rest } = w
    return rest
  }))
  emit('changed')
}

function setStage(i: number, patch: Partial<DayStage>) {
  const wp = starts.value[i]
  commit(routeStore.waypoints.value.map((w, k) => {
    if (k !== wp || !w.stage) return w
    const stage = { ...w.stage, ...patch }
    if (!stage.title) delete stage.title
    if (!stage.time) delete stage.time
    if (!stage.effort) delete stage.effort
    return { ...w, stage }
  }))
}

// ─── Calendrier ─────────────────────────────────────────────────────────────────

const monthOf = (iso: string) => `${iso.slice(0, 8)}01`
const month = ref(monthOf(isoDay(new Date())))
/** Jour en attente d'une date (toucher le jour, puis la case : pas de glisser au doigt). */
const selected = ref<number | null>(null)
const refused = ref(false)

const monthLabel = computed(() => parseDay(month.value).toLocaleDateString([], { month: 'long', year: 'numeric' }))
const weekdays = computed(() =>
  Array.from({ length: 7 }, (_, i) => new Date(2024, 0, 1 + i).toLocaleDateString([], { weekday: 'short' })))

const cells = computed(() => {
  const first = parseDay(month.value)
  const start = addDays(month.value, -((first.getDay() + 6) % 7))
  const dated = dates.value.filter(Boolean) as string[]
  const from = dated[0]
  const to = dated[dated.length - 1]
  return Array.from({ length: 42 }, (_, k) => {
    const iso = addDays(start, k)
    const day = dates.value.indexOf(iso)
    return {
      iso,
      day,
      number: parseDay(iso).getDate(),
      outside: iso.slice(0, 7) !== month.value.slice(0, 7),
      rest: day < 0 && !!from && iso > from && iso < to,
    }
  })
})

function shiftMonth(n: number) {
  const d = parseDay(month.value)
  d.setMonth(d.getMonth() + n)
  month.value = isoDay(d)
}

function place(i: number, iso: string) {
  const next = moveDay(dates.value, i, iso)
  refused.value = !next
  if (!next) return
  commit(withDates(routeStore.waypoints.value, next))
  selected.value = null
}

function onCell(cell: { iso: string; day: number }) {
  if (selected.value != null) place(selected.value, cell.iso)
  else if (cell.day >= 0) selected.value = cell.day
}

function onDrop(e: DragEvent, iso: string) {
  const i = Number(e.dataTransfer?.getData('text/plain'))
  if (Number.isInteger(i) && i >= 0 && i < starts.value.length) place(i, iso)
}

function onDrag(e: DragEvent, i: number) {
  e.dataTransfer?.setData('text/plain', String(i))
}

function clearDates() {
  commit(withDates(routeStore.waypoints.value, []))
  selected.value = null
}

const restBefore = (i: number) => {
  const a = dates.value[i - 1]
  const b = dates.value[i]
  return a && b ? daysBetween(a, b) - 1 : 0
}

// ─── Jours ──────────────────────────────────────────────────────────────────────

function placeAt(distM: number): string {
  const near = placesStore.importantPlaces.value
    .filter((p) => categoryForType(p.type)?.key === 'localities' && Math.abs(p.distanceM - distM) <= NAME_RADIUS_M)
    .sort((a, b) => Math.abs(a.distanceM - distM) - Math.abs(b.distanceM - distM))
  return near[0]?.name ?? ''
}

function download(segment: Stage, i: number) {
  const name = `${routeStore.name.value.trim() || t('routes.page_title')} - ${t('routes.trip.day', { day: i + 1 })}`
  const url = URL.createObjectURL(new Blob([stageGpx(routeStore.geometry.value, segment, name)], { type: 'application/gpx+xml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, '-')}.gpx`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const arrival = (i: number, durationS: number) =>
  new Date(departureTimes.value[i].valueOf() + durationS * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const dateLabel = (iso: string) => parseDay(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
</script>

<template>
  <BuilderDialog :show="show" :title="t('routes.trip.title')" @close="emit('close')">
    <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
      <label class="small mb-0" for="trip-count">{{ t('routes.trip.split_equal') }}</label>
      <select id="trip-count" class="form-select form-select-sm w-auto" :value="starts.length || ''"
        :disabled="!routeStore.hasGeometry.value"
        @change="split(Number(($event.target as HTMLSelectElement).value))">
        <option value="" disabled>{{ t('routes.trip.count') }}</option>
        <option v-for="n in Math.max(MAX_STAGES, starts.length) - 1" :key="n" :value="n + 1">{{ n + 1 }}</option>
      </select>
      <button v-if="dates.some(Boolean)" type="button" class="btn btn-sm btn-link ms-auto" @click="clearDates">
        {{ t('routes.trip.clear_dates') }}
      </button>
    </div>

    <p v-if="!starts.length" class="small text-muted mb-0">{{ t('routes.trip.empty') }}</p>
    <template v-else>
      <div class="d-flex justify-content-between align-items-center mb-1">
        <button type="button" class="btn btn-sm btn-outline-secondary" :aria-label="t('routes.trip.previous_month')" @click="shiftMonth(-1)">
          <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
        </button>
        <strong class="text-capitalize">{{ monthLabel }}</strong>
        <button type="button" class="btn btn-sm btn-outline-secondary" :aria-label="t('routes.trip.next_month')" @click="shiftMonth(1)">
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </button>
      </div>
      <div class="trip-calendar mb-1">
        <span v-for="w in weekdays" :key="w" class="small text-muted text-center">{{ w }}</span>
        <button v-for="c in cells" :key="c.iso" type="button" class="trip-cell"
          :class="{ 'trip-cell--outside': c.outside, 'trip-cell--day': c.day >= 0, 'trip-cell--selected': c.day >= 0 && c.day === selected }"
          :aria-label="dateLabel(c.iso)" :draggable="c.day >= 0" @dragstart="onDrag($event, c.day)"
          @dragover.prevent @drop.prevent="onDrop($event, c.iso)" @click="onCell(c)">
          <span class="trip-cell-number">{{ c.number }}</span>
          <span v-if="c.day >= 0" class="trip-chip">{{ t('routes.trip.day_short', { day: c.day + 1 }) }}</span>
          <DepartureWeather v-if="c.day >= 0 && days[c.day]?.point" compact reliability
            :point="days[c.day].point" :when="departureTimes[c.day]" />
          <span v-else-if="c.rest" class="small text-muted">{{ t('routes.trip.rest') }}</span>
        </button>
      </div>
      <p class="small mb-2" :class="refused ? 'text-danger' : 'text-muted'">
        {{ refused ? t('routes.trip.error_dates') : t('routes.trip.calendar_hint') }}
      </p>
      <p v-if="dates.some(Boolean)" class="small text-muted mb-2">{{ t('routes.trip.weather_hint') }}</p>

      <ul class="list-group">
        <template v-for="(d, i) in days" :key="d.stage.key">
          <li v-if="restBefore(i) > 0" class="list-group-item small text-muted py-1">
            <i class="fa-solid fa-mug-hot me-1" aria-hidden="true"></i>{{ t('routes.trip.rest_days', { count: restBefore(i) }) }}
          </li>
          <li class="list-group-item" :class="{ 'list-group-item-primary': selected === i, 'trip-day--alt': i % 2 === 1 && selected !== i }">
            <div class="d-flex align-items-center gap-2">
              <button type="button" class="trip-chip border-0" draggable="true" @dragstart="onDrag($event, i)"
                :aria-pressed="selected === i" :title="t('routes.trip.pick_date')" @click="selected = selected === i ? null : i">
                {{ t('routes.trip.day_short', { day: i + 1 }) }}
              </button>
              <input type="text" class="form-control form-control-sm" maxlength="80" :value="d.stage.title ?? ''"
                :placeholder="t('routes.trip.day', { day: i + 1 })" :aria-label="t('routes.trip.day_title')"
                @change="setStage(i, { title: ($event.target as HTMLInputElement).value.trim() })" />
              <button v-if="i > 0" type="button" class="btn btn-sm btn-outline-secondary" :title="t('routes.trip.remove_split')"
                :aria-label="t('routes.trip.remove_split')" @click="removeSplit(i)">
                <i class="fa-solid fa-link" aria-hidden="true"></i>
              </button>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-2 mt-1 small">
              <input type="date" class="form-control form-control-sm w-auto" :value="d.stage.date ?? ''"
                :min="earliestDate(dates, i) ?? undefined" :aria-label="t('routes.trip.date')"
                @change="($event.target as HTMLInputElement).value && place(i, ($event.target as HTMLInputElement).value)" />
              <input type="time" class="form-control form-control-sm w-auto" :value="d.stage.time ?? DEFAULT_START"
                :aria-label="t('routes.sun.departure')" @change="setStage(i, { time: ($event.target as HTMLInputElement).value })" />
              <select class="form-select form-select-sm w-auto" :value="d.stage.effort ?? ''" :aria-label="t('routes.trip.effort')"
                :title="t('routes.trip.effort_hint')"
                @change="setStage(i, { effort: (($event.target as HTMLSelectElement).value || undefined) as Effort | undefined })">
                <option value="">{{ t('routes.trip.effort_usual') }}</option>
                <option value="easy">{{ t('routes.trip.effort_easy') }}</option>
                <option value="hard">{{ t('routes.trip.effort_hard') }}</option>
              </select>
              <DepartureWeather v-if="d.stage.date && d.point" detailed reliability :point="d.point" :when="departureTimes[i]" />
            </div>
            <template v-if="d.segment">
              <div class="small mt-1">
                {{ formatDistanceShort(d.segment.toM - d.segment.fromM) }} · +{{ Math.round(d.segment.gain) }} m ·
                −{{ Math.round(d.segment.loss) }} m · {{ formatDuration(d.segment.durationS) }} ·
                {{ t('routes.trip.arrival', { time: arrival(i, d.segment.durationS) }) }}
                <span class="text-muted">{{ placeAt(d.segment.toM) }}</span>
              </div>
              <div class="d-flex gap-2 mt-1">
                <a v-if="d.saved" :href="`${localePrefix}/routes/${d.saved.id}/edit`" class="btn btn-sm btn-outline-primary">
                  {{ t('routes.trip.open_day') }}
                </a>
                <button type="button" class="btn btn-sm btn-outline-secondary" @click="download(d.segment, i)">
                  <i class="fa-solid fa-download me-1" aria-hidden="true"></i>GPX
                </button>
              </div>
            </template>
            <div v-else class="small text-muted mt-1">{{ t('routes.trip.no_track') }}</div>
          </li>
        </template>
      </ul>
      <p class="small text-muted mt-2 mb-0">{{ t('routes.trip.save_hint') }}</p>
    </template>
  </BuilderDialog>
</template>

<style scoped>
.trip-calendar { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; }
.trip-cell { display: flex; flex-direction: column; align-items: center; justify-content: flex-start; min-height: 3.25rem; padding: 2px; border: 1px solid var(--bs-border-color-translucent); border-radius: 0.375rem; background: var(--bs-body-bg); color: var(--bs-body-color); }
.trip-cell--outside { opacity: 0.45; }
.trip-cell--day { background: var(--bs-primary-bg-subtle); }
.trip-cell--selected { outline: 2px solid var(--bs-primary); }
.trip-day--alt { background: var(--bs-secondary-bg); }
.trip-cell-number { font-size: 0.75rem; align-self: flex-start; }
.trip-chip { padding: 0 0.4rem; border-radius: 0.375rem; background: #7c3aed; color: #fff; font-size: 0.75rem; font-weight: 700; white-space: nowrap; }
</style>
