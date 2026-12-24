<script setup lang="ts">
// Aller au départ et revenir de l'arrivée en transports publics, aux heures de la sortie.
import { computed, ref, watch } from 'vue'
import BuilderDialog from './BuilderDialog.vue'
import DepartureField from './DepartureField.vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { formatDistanceShort, type LngLat } from '../routeHelpers'
import { fetchConnections, fetchStations, type Connection, type Station } from '../transit'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: [] }>()

const HOME_KEY = 'sportsScope.homeStation'
/** Allure à pied entre l'arrêt et le tracé (m/s), à vol d'oiseau. */
const WALK_MS = 1.1

const home = ref(localStorage.getItem(HOME_KEY) ?? '')
const stations = ref<{ start: Station[]; end: Station[] }>({ start: [], end: [] })
const chosen = ref({ start: '', end: '' })
const trips = ref<{ outbound: Connection[] | null; back: Connection[] | null }>({ outbound: null, back: null })
const loading = ref(false)
const failed = ref(false)
let generation = 0

const endpoint = (i: number): LngLat => [routeStore.geometry.value[i][0], routeStore.geometry.value[i][1]]

watch(() => props.show, async (show) => {
  if (!show) return
  failed.value = false
  trips.value = { outbound: null, back: null }
  try {
    const [start, end] = await Promise.all([fetchStations(endpoint(0)), fetchStations(endpoint(routeStore.geometry.value.length - 1))])
    stations.value = { start, end }
    chosen.value = { start: start[0]?.name ?? '', end: end[0]?.name ?? '' }
  } catch {
    failed.value = true
  }
})

const walkS = (side: 'start' | 'end') => (stations.value[side].find((s) => s.name === chosen.value[side])?.distanceM ?? 0) / WALK_MS
// Présent à l'arrêt de départ avant de partir ; au retour, le temps de finir et de rejoindre l'arrêt.
const arriveBy = computed(() => new Date(sunStore.departure.value.valueOf() - walkS('start') * 1000))
const leaveAfter = computed(() => new Date(sunStore.departure.value.valueOf() + (routeStore.estimatedSeconds.value + walkS('end')) * 1000))

async function search() {
  const from = home.value.trim()
  if (!from) return
  try { localStorage.setItem(HOME_KEY, from) } catch { /* stockage interdit */ }
  const gen = ++generation
  loading.value = true
  failed.value = false
  try {
    const [outbound, back] = await Promise.all([
      chosen.value.start ? fetchConnections(from, chosen.value.start, arriveBy.value, true) : null,
      chosen.value.end ? fetchConnections(chosen.value.end, from, leaveAfter.value, false) : null,
    ])
    if (gen === generation) trips.value = { outbound, back }
  } catch {
    if (gen === generation) failed.value = true
  }
  if (gen === generation) loading.value = false
}

// Une heure ou un arrêt changé périme les horaires affichés.
watch([chosen, sunStore.departure], () => { generation++; loading.value = false; trips.value = { outbound: null, back: null } }, { deep: true })

const clock = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const sections = computed(() => (['start', 'end'] as const).map((side) => ({
  side,
  list: side === 'start' ? trips.value.outbound : trips.value.back,
})))
</script>

<template>
  <BuilderDialog :show="show" :title="t('routes.transit.title')" @close="emit('close')">
    <form class="row g-2 mb-3" @submit.prevent="search">
      <div class="col-sm-6">
        <label class="form-label small mb-1" for="transit-home">{{ t('routes.transit.home') }}</label>
        <input id="transit-home" v-model="home" class="form-control form-control-sm" :placeholder="t('routes.transit.home_placeholder')" />
      </div>
      <div class="col-sm-6"><DepartureField id="transit-departure" /></div>
      <div v-for="side in (['start', 'end'] as const)" :key="side" class="col-sm-6">
        <label class="form-label small mb-1" :for="`transit-${side}`">{{ t(`routes.transit.stop_${side}`) }}</label>
        <select :id="`transit-${side}`" v-model="chosen[side]" class="form-select form-select-sm">
          <option v-for="s in stations[side]" :key="s.name" :value="s.name">{{ s.name }} ({{ formatDistanceShort(s.distanceM) }})</option>
        </select>
      </div>
      <div class="col-12">
        <button type="submit" class="btn btn-sm btn-primary" :disabled="!home.trim() || loading">
          <span v-if="loading" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>{{ t('routes.transit.search') }}
        </button>
      </div>
    </form>
    <p v-if="failed" class="text-danger small">{{ t('routes.transit.failed') }}</p>
    <template v-for="s in sections" :key="s.side">
      <template v-if="s.list">
        <h6>{{ t(`routes.transit.way_${s.side}`, { time: clock(s.side === 'start' ? arriveBy : leaveAfter) }) }}</h6>
        <p v-if="!s.list.length" class="small text-muted">{{ t('routes.transit.none') }}</p>
        <ul v-else class="list-group mb-3">
          <li v-for="(c, i) in s.list" :key="i" class="list-group-item py-1 d-flex flex-wrap gap-2 small">
            <span class="fw-semibold">{{ clock(c.departure) }} → {{ clock(c.arrival) }}</span>
            <span class="text-muted">{{ c.products.join(', ') }}</span>
            <span class="text-muted">{{ t('routes.transit.transfers', { count: c.transfers }) }}</span>
            <span v-if="c.platform" class="text-muted">{{ t('routes.transit.platform', { platform: c.platform }) }}</span>
          </li>
        </ul>
      </template>
    </template>
    <p class="small text-muted mb-0">{{ t('routes.transit.hint') }}</p>
  </BuilderDialog>
</template>
