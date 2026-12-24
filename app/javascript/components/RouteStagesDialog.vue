<script setup lang="ts">
// Sortie sur plusieurs jours : une étape par jour, avec sa météo et son GPX.
import { computed, ref, shallowRef, watch } from 'vue'
import BuilderDialog from './BuilderDialog.vue'
import DepartureField from './DepartureField.vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { placesStore } from '../stores/placesStore'
import { categoryForType } from '../poiCategories'
import { formatDistanceShort, formatDuration, geometrySignature } from '../routeHelpers'
import { fetchWindField, type WindField } from '../windExposure'
import { computeWeatherExposure } from '../weatherExposure'
import { buildStages, cumulative, equalTimeBoundaries, stageGpx, MAX_STAGES, type Stage } from '../stages'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: []; 'need-places': [] }>()

/** Au-delà, la localité ne nomme plus la fin d'étape. */
const NAME_RADIUS_M = 3000

const count = ref(2)
const boundaries = ref<number[]>([])
const storageKey = () => `sportsScope.stages.${geometrySignature(routeStore.geometry.value)}`

function split(n: number) {
  count.value = n
  boundaries.value = equalTimeBoundaries(cumulative(routeStore.geometry.value), routeStore.passageSeconds.value, n)
}

watch(() => props.show, (show) => {
  if (!show) return
  if (placesStore.loadedFor.value !== geometrySignature(routeStore.geometry.value) && !placesStore.isFetchingPlaces.value) emit('need-places')
  let saved: number[] | null = null
  try { saved = JSON.parse(localStorage.getItem(storageKey()) ?? 'null') } catch { /* illisible */ }
  if (Array.isArray(saved) && saved.length && saved.length < MAX_STAGES) {
    boundaries.value = saved
    count.value = saved.length + 1
  } else split(2)
})

function remember() {
  try { localStorage.setItem(storageKey(), JSON.stringify(boundaries.value)) } catch { /* stockage interdit */ }
}

function moveBoundary(i: number, e: Event) {
  const km = Number((e.target as HTMLInputElement).value)
  if (!Number.isFinite(km)) return
  boundaries.value = boundaries.value.map((m, k) => (k === i ? km * 1000 : m))
  remember()
}

const stages = computed(() => (props.show ? buildStages(routeStore.geometry.value, routeStore.passageSeconds.value, boundaries.value) : []))

const dayStart = (i: number) => {
  const d = new Date(sunStore.departure.value)
  d.setDate(d.getDate() + i)
  return d
}

const field = shallowRef<WindField | null>(null)
let generation = 0
watch([() => props.show, sunStore.departure, routeStore.geometry], async ([show]) => {
  const gen = ++generation
  field.value = null
  if (!show) return
  const span = (MAX_STAGES - 1) * 86_400
  const result = await fetchWindField(routeStore.geometry.value, sunStore.departure.value, span)
  if (gen === generation) field.value = result
})

function weatherOf(stage: Stage, i: number): string {
  if (!field.value) return ''
  const times = routeStore.passageSeconds.value
  const geom = routeStore.geometry.value.slice(stage.fromIdx, stage.toIdx + 1)
  const own = times.slice(stage.fromIdx, stage.toIdx + 1).map((s) => s - times[stage.fromIdx])
  const w = computeWeatherExposure(geom, dayStart(i), routeStore.avgSpeedKmh.value, field.value, own)
  if (w.tempMin == null || w.shares.unknown > 0.5) return ''
  const wet = w.wetM > 0 ? t('routes.stages.wet', { dist: formatDistanceShort(w.wetM) }) : t('routes.windows.dry')
  return `${Math.round(w.tempMin)}–${Math.round(w.tempMax as number)} °C · ${wet}`
}

function placeAt(distM: number): string {
  const near = placesStore.importantPlaces.value
    .filter((p) => categoryForType(p.type)?.key === 'localities' && Math.abs(p.distanceM - distM) <= NAME_RADIUS_M)
    .sort((a, b) => Math.abs(a.distanceM - distM) - Math.abs(b.distanceM - distM))
  return near[0]?.name ?? ''
}

function download(stage: Stage, i: number) {
  const name = `${routeStore.name.value.trim() || t('routes.page_title')} - ${t('routes.stages.day', { day: i + 1 })}`
  const url = URL.createObjectURL(new Blob([stageGpx(routeStore.geometry.value, stage, name)], { type: 'application/gpx+xml' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${name.replace(/[\\/:*?"<>|]+/g, '-')}.gpx`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
</script>

<template>
  <BuilderDialog :show="show" :title="t('routes.stages.title')" @close="emit('close')">
    <div class="row g-2 mb-3 align-items-end">
      <div class="col-sm-4">
        <label class="form-label small mb-1" for="stages-count">{{ t('routes.stages.count') }}</label>
        <select id="stages-count" class="form-select form-select-sm" :value="count"
          @change="split(Number(($event.target as HTMLSelectElement).value)); remember()">
          <option v-for="n in MAX_STAGES - 1" :key="n" :value="n + 1">{{ n + 1 }}</option>
        </select>
      </div>
      <div class="col-sm-8"><DepartureField id="stages-departure" /></div>
    </div>
    <ul class="list-group mb-2">
      <li v-for="(s, i) in stages" :key="i" class="list-group-item">
        <div class="d-flex justify-content-between align-items-center gap-2">
          <strong>{{ t('routes.stages.day', { day: i + 1 }) }} · {{ dayStart(i).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) }}</strong>
          <button type="button" class="btn btn-sm btn-outline-secondary" @click="download(s, i)">
            <i class="fa-solid fa-download me-1" aria-hidden="true"></i>GPX
          </button>
        </div>
        <div class="small">{{ formatDistanceShort(s.toM - s.fromM) }} · +{{ Math.round(s.gain) }} m · −{{ Math.round(s.loss) }} m · {{ formatDuration(s.durationS) }}</div>
        <div class="small text-muted">{{ weatherOf(s, i) }}</div>
        <div v-if="i < stages.length - 1" class="d-flex align-items-center gap-2 small mt-1">
          <label :for="`stage-end-${i}`">{{ t('routes.stages.end_km') }}</label>
          <input :id="`stage-end-${i}`" type="number" step="0.5" min="0" class="form-control form-control-sm w-auto"
            :value="(s.toM / 1000).toFixed(1)" @change="moveBoundary(i, $event)" />
          <span class="text-muted">{{ placeAt(s.toM) }}</span>
        </div>
      </li>
    </ul>
    <p class="small text-muted mb-0">{{ t('routes.stages.hint') }}</p>
  </BuilderDialog>
</template>
