<script setup lang="ts">
// « Quand partir ? » : les créneaux des prochains jours, notés sur la prévision du tracé.
// Pour un voyage : le voyage entier (date du premier jour) ou un jour à la fois.
import { computed, ref, shallowRef, watch } from 'vue'
import BuilderDialog from './BuilderDialog.vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { fetchWindField, type WindField } from '../windExposure'
import { departureCandidates, rateTrip, rateWindow, thinTrack, WINDOW_HOURS, type DayTrack, type DepartureWindow, type TripWindow } from '../departureWindows'
import { HORIZON_DAYS } from '../forecastReliability'
import { dayStartsIdx, daysBetween, earliestDate, isoDay, moveDay, parseDay, withDates, type Stage } from '../trip'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: [] }>()

const field = shallowRef<WindField | null>(null)
const loading = ref(false)
let generation = 0
/** Voyage : -1 = en entier, sinon rang du jour. */
const view = ref(-1)

const stages = computed(() => dayStartsIdx(routeStore.waypoints.value).map((i) => routeStore.waypoints.value[i].stage as Stage))

// Un tracé par jour du voyage ; null hors voyage ou pour un jour sans tracé.
const tracks = computed((): Array<DayTrack | null> => {
  const trip = props.show ? routeStore.tripDays.value : null
  const geom = routeStore.geometry.value
  const riding = routeStore.ridingSeconds.value
  if (!trip || riding.length !== geom.length) return []
  const bounds = [0, ...trip.cuts, geom.length - 1]
  const max = Math.max(50, Math.round(400 / trip.starts.length))
  return trip.starts.map((start, i) => {
    const from = bounds[i]
    const to = bounds[i + 1]
    if (to <= from) return null
    const times = riding.slice(from, to + 1).map((s) => s - riding[from])
    return { ...thinTrack(geom.slice(from, to + 1), times, max), offset: daysBetween(isoDay(trip.starts[0]), isoDay(start)) }
  })
})

watch(() => props.show, async (show) => {
  const gen = ++generation
  field.value = null
  loading.value = false
  if (!show) return
  view.value = -1
  loading.value = true
  const now = new Date()
  const candidates = departureCandidates(now)
  const geom = routeStore.geometry.value
  // Le modèle s'arrête à HORIZON_DAYS : demander au-delà ferait échouer toute la requête.
  const horizon = new Date(now)
  horizon.setUTCDate(horizon.getUTCDate() + HORIZON_DAYS)
  horizon.setUTCHours(22, 0, 0, 0)
  const span = (candidates[candidates.length - 1].valueOf() - candidates[0].valueOf()) / 1000
  // Voyage : un jour daté plus tard doit aussi trouver sa prévision.
  const duration = routeStore.tripDays.value
    ? (horizon.valueOf() - candidates[0].valueOf()) / 1000 - 3600
    : span + routeStore.spanSeconds.value
  const result = await fetchWindField(geom, candidates[0], duration)
  if (gen !== generation) return
  field.value = result
  loading.value = false
})

const windows = computed((): Array<DepartureWindow | TripWindow> => {
  const forecast = field.value
  if (!props.show || !forecast) return []
  const speed = routeStore.avgSpeedKmh.value
  const now = new Date()
  const keep = <T,>(w: T | null): w is T => w !== null
  if (!routeStore.tripDays.value) {
    const track = thinTrack(routeStore.geometry.value, routeStore.passageSeconds.value)
    return departureCandidates(now).map((d) => rateWindow(track.geom, track.times, d, speed, forecast)).filter(keep)
  }
  if (view.value < 0) {
    const days = tracks.value.filter(keep)
    return departureCandidates(now).map((d) => rateTrip(days, d, speed, forecast)).filter(keep)
  }
  const track = tracks.value[view.value]
  if (!track) return []
  // Pas avant le lendemain de la veille.
  const min = earliestDate(stages.value.map((s) => s.date), view.value)
  const from = min && parseDay(min) > now ? parseDay(min) : now
  return departureCandidates(from).map((d) => rateWindow(track.geom, track.times, d, speed, forecast)).filter(keep)
})

const unavailable = computed(() => !loading.value && windows.value.length === 0)

const dayOption = (i: number) => {
  const name = stages.value[i].title || t('routes.trip.day', { day: i + 1 })
  const date = stages.value[i].date
  return date ? `${name} (${parseDay(date).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })})` : name
}
const dayScores = (w: DepartureWindow | TripWindow) =>
  'days' in w ? w.days.map((d, i) => `${t('routes.trip.day_short', { day: dayRanks.value[i] + 1 })} : ${d.score}`).join(' · ') : ''
/** Rangs des jours notés (ceux qui ont un tracé). */
const dayRanks = computed(() => tracks.value.flatMap((track, i) => (track ? [i] : [])))

const best = computed(() => [...windows.value].sort((a, b) => b.score - a.score || a.departure.valueOf() - b.departure.valueOf()).slice(0, 3))
const days = computed(() => {
  const byDay = new Map<string, Map<number, DepartureWindow>>()
  for (const w of windows.value) {
    const day = w.departure.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
    if (!byDay.has(day)) byDay.set(day, new Map())
    byDay.get(day)!.set(w.departure.getHours(), w)
  }
  return [...byDay]
})

const tone = (score: number) => (score >= 75 ? 'success' : score >= 50 ? 'warning' : 'danger')
const temps = (w: DepartureWindow) => (w.tempMin == null ? '' : `${Math.round(w.tempMin)}–${Math.round(w.tempMax as number)} °C`)
const details = (w: DepartureWindow) => [
  t('routes.windows.head', { pct: Math.round(w.headShare * 100), speed: Math.round(w.wind) }),
  w.wetShare > 0 ? t('routes.windows.wet', { pct: Math.round(w.wetShare * 100) }) : t('routes.windows.dry'),
  temps(w),
  w.storm ? t('routes.windows.storm') : '',
  w.nightShare > 0 ? t('routes.windows.night', { pct: Math.round(w.nightShare * 100) }) : '',
].filter(Boolean).join(' · ')
const label = (d: Date) => d.toLocaleString([], { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

// Voyage : les dates et heures vivent dans les jalons ; `sunStore` suit celui du premier jour.
function chooseTrip(departure: Date) {
  const time = `${String(departure.getHours()).padStart(2, '0')}:${String(departure.getMinutes()).padStart(2, '0')}`
  const current = routeStore.tripDays.value!.starts.map(isoDay)
  const day = view.value
  const dates = moveDay(current, Math.max(0, day), isoDay(departure))
  if (!dates) return
  const starts = dayStartsIdx(routeStore.waypoints.value)
  routeStore.waypoints.value = withDates(routeStore.waypoints.value, dates).map((wp, k) => {
    const rank = starts.indexOf(k)
    if (!wp.stage || rank < 0 || (day >= 0 && rank !== day)) return wp
    return { ...wp, stage: { ...wp.stage, time } }
  })
}

function choose(w: DepartureWindow) {
  if (!routeStore.tripDays.value) sunStore.setDeparture(w.departure)
  else if (!routeStore.readOnly.value) chooseTrip(w.departure)
  emit('close')
}
</script>

<template>
  <BuilderDialog :show="show" :title="t('routes.windows.title')" @close="emit('close')">
    <select v-if="routeStore.tripDays.value" v-model.number="view" class="form-select form-select-sm mb-3" :aria-label="t('routes.windows.scope')">
      <option :value="-1">{{ t('routes.windows.whole_trip') }}</option>
      <option v-for="i in dayRanks" :key="i" :value="i">{{ dayOption(i) }}</option>
    </select>
    <p v-if="loading" class="text-muted"><span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>{{ t('routes.windows.loading') }}</p>
    <p v-else-if="unavailable" class="text-muted">{{ t('routes.windows.unavailable') }}</p>
    <template v-else>
      <div class="list-group mb-3">
        <button v-for="w in best" :key="w.departure.valueOf()" type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2" @click="choose(w)">
          <span class="badge" :class="`text-bg-${tone(w.score)}`">{{ w.score }}</span>
          <span><span class="fw-semibold">{{ label(w.departure) }}</span><span class="d-block small text-muted">{{ details(w) }}</span><span v-if="dayScores(w)" class="d-block small">{{ dayScores(w) }}</span></span>
        </button>
      </div>
      <div class="table-responsive">
        <table class="table table-sm table-borderless text-center align-middle small mb-2">
          <thead><tr><th></th><th v-for="h in WINDOW_HOURS" :key="h">{{ h }} h</th></tr></thead>
          <tbody>
            <tr v-for="[day, hours] in days" :key="day">
              <th class="text-start text-nowrap">{{ day }}</th>
              <td v-for="h in WINDOW_HOURS" :key="h" class="p-1">
                <button v-if="hours.get(h)" type="button" class="btn btn-sm w-100" :class="`btn-${tone(hours.get(h)!.score)}`"
                  :title="[details(hours.get(h)!), dayScores(hours.get(h)!)].filter(Boolean).join('\n')" :aria-label="`${label(hours.get(h)!.departure)} : ${hours.get(h)!.score}`" @click="choose(hours.get(h)!)">
                  {{ hours.get(h)!.score }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="routeStore.tripDays.value" class="small text-muted mb-1">{{ view < 0 ? t('routes.windows.trip_hint') : t('routes.windows.day_hint') }}</p>
      <p class="small text-muted mb-0">{{ t('routes.windows.hint') }}</p>
    </template>
  </BuilderDialog>
</template>
