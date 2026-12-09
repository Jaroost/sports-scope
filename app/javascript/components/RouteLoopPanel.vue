<script setup lang="ts">
import { ref, computed, onBeforeUnmount, toRaw } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { generateLoops } from '../loopGenerator'
import type { LoopCandidate } from '../loopGenerator'
import { findOwnRoutes, loadOwnRoute } from '../ownRoutes'
import type { OwnRoute } from '../ownRoutes'
import type { Coord, LngLat } from '../routeHelpers'

// Panneau flottant (non modal) : la boucle choisie s'affiche sur la carte du créateur, où
// l'on peut les comparer avant de fermer.

const props = defineProps<{ getStart: () => LngLat | null }>()
const emit = defineEmits<{
  apply: [waypoints: Array<{ lng: number; lat: number }>, geometry: Coord[], profile: string]
  close: []
}>()

const DIRECTIONS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'] as const

const distanceKm = ref(routeStore.sport.value === 'hiking' ? 12 : routeStore.sport.value === 'mtb' ? 25 : 50)
const gainM = ref<number | ''>('')
const direction = ref<'' | (typeof DIRECTIONS)[number]>('')
const favorNew = ref(true)
const windSmart = ref(false)

const running = ref(false)
const progress = ref(0)
const results = ref<LoopCandidate[]>([])
// Les itinéraires enregistrés suivent les boucles dans la numérotation (`chosen`).
const own = ref<OwnRoute[]>([])
const chosen = ref(-1)
const total = computed(() => results.value.length + own.value.length)
const message = ref<string | null>(null)

function snapshot() {
  return {
    waypoints: toRaw(routeStore.waypoints.value).map((w) => ({ ...w })),
    geometry: routeStore.geometry.value,
    profile: routeStore.profile.value,
  }
}

// Le tracé d'avant la boucle posée, pour pouvoir y revenir.
const before = ref(snapshot())
// Le départ est conservé tant que la boucle posée est intacte (son premier point peut
// s'écarter du départ demandé) ; dès qu'on touche aux points, il est relu.
let start: LngLat | null = null
let abort: AbortController | null = null

// Heure locale au format d'un <input type="datetime-local">.
const departureInput = computed(() => {
  const d = sunStore.departure.value
  return new Date(d.valueOf() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
})

function onDeparture(e: Event) {
  const v = (e.target as HTMLInputElement).value
  if (v) sunStore.setDeparture(new Date(v))
}

const PRESETS = [{ key: 'tomorrow_morning', hour: 9 }, { key: 'tomorrow_afternoon', hour: 13 }]

function tomorrowAt(hour: number): Date {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(hour, 0, 0, 0)
  return d
}

const isDeparture = (hour: number) => sunStore.departure.value.valueOf() === tomorrowAt(hour).valueOf()

const replacesRoute = computed(() => before.value.waypoints.length > 1)

const coordsOf = (wps: Array<{ lng: number; lat: number }>) => wps.map((w) => `${w.lng},${w.lat}`).join(';')

// Ce que le panneau a posé en dernier (null : rien, ou tracé précédent rétabli).
let applied: { points: string; profile: string } | null = null
// Profil des boucles : un itinéraire enregistré pose le sien sans que ce soit un choix.
let baseProfile = routeStore.profile.value

// Ce qui a été posé est-il toujours tel quel sur la carte ?
function loopUntouched() {
  return !!applied && applied.points === coordsOf(routeStore.waypoints.value)
}

function apply(waypoints: Array<{ lng: number; lat: number }>, geometry: Coord[], profile: string) {
  emit('apply', waypoints, geometry, profile)
  applied = { points: coordsOf(waypoints), profile: routeStore.profile.value }
}

async function generate() {
  // Un profil changé à la main depuis la dernière pose l'emporte.
  if (!applied || routeStore.profile.value !== applied.profile) baseProfile = routeStore.profile.value
  if (!loopUntouched()) {
    before.value = snapshot()
    start = props.getStart()
  }
  const speedKmh = routeStore.avgSpeedKmh.value
  if (!start || !(distanceKm.value >= 2 && distanceKm.value <= 300) || !(speedKmh > 0)) return
  abort?.abort()
  const current = (abort = new AbortController())
  running.value = true
  progress.value = 0
  results.value = []
  own.value = []
  chosen.value = -1
  message.value = null
  const request = {
    start,
    targetM: distanceKm.value * 1000,
    targetGainM: gainM.value === '' ? null : gainM.value,
    bearing: direction.value ? DIRECTIONS.indexOf(direction.value) * 45 : null,
    sport: routeStore.sport.value,
  }
  try {
    // Les itinéraires enregistrés sont affichés sans attendre le calcul des boucles.
    findOwnRoutes({ ...request, excludeId: routeStore.currentId.value }, current.signal)
      .then((found) => { if (!current.signal.aborted) own.value = found })
      .catch(() => {})
    const found = await generateLoops({
      ...request,
      profile: baseProfile,
      favorNew: favorNew.value,
      windSmart: windSmart.value,
      departure: sunStore.departure.value,
      speedKmh,
    }, current.signal, (p) => { progress.value = p })
    if (current.signal.aborted) return
    // Un itinéraire choisi pendant le calcul reste choisi : son rang recule d'autant.
    if (chosen.value >= 0) chosen.value += found.length
    results.value = found
    if (found.length && chosen.value < 0) choose(0)
    else message.value = t('routes.loop.none')
  } catch (e: any) {
    if (e?.name === 'AbortError') return
    message.value = `${t('routes.error_routing')}: ${e.message}`
  }
  running.value = false
}

// Numéro de la dernière demande : un itinéraire chargé trop tard est ignoré.
let choice = 0

async function choose(i: number) {
  const request = ++choice
  chosen.value = i
  const loop = results.value[i]
  if (loop) return apply(loop.waypoints, loop.geometry, baseProfile)
  const route = await loadOwnRoute(own.value[i - results.value.length].id).catch(() => null)
  if (request !== choice) return
  if (route) apply(route.waypoints, route.geometry, route.profile)
  else message.value = t('routes.loop.own_failed')
}

function restore() {
  choice++
  chosen.value = -1
  emit('apply', before.value.waypoints, before.value.geometry, before.value.profile)
  applied = null
}

// Réduit à une barre : la carte reste visible, paramètres et boucles sont conservés.
const minimized = ref(false)

function step(delta: 1 | -1) {
  const n = total.value
  if (!n) return
  // Aucune boucle posée (tracé précédent rétabli) : on entre par un bout de la liste.
  choose(chosen.value < 0 ? (delta > 0 ? 0 : n - 1) : (chosen.value + delta + n) % n)
}

const current = computed(() => results.value[chosen.value] ?? own.value[chosen.value - results.value.length] ?? null)

defineExpose({ expand: () => { minimized.value = false } })

onBeforeUnmount(() => abort?.abort())
</script>

<template>
  <div class="loop-panel card shadow">
    <div class="card-header d-flex align-items-center gap-2 py-2">
      <i class="fa-solid fa-rotate" aria-hidden="true"></i>
      <span v-if="!minimized" class="fw-semibold">{{ t('routes.loop.title') }}</span>
      <template v-else-if="total">
        <button type="button" class="btn btn-sm btn-outline-secondary" :aria-label="t('routes.loop.previous')"
          :title="t('routes.loop.previous')" @click="step(-1)">
          <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
        </button>
        <div class="small text-center flex-grow-1">
          <div class="fw-semibold">{{ chosen < 0 ? '–' : chosen + 1 }} / {{ total }}</div>
          <div v-if="current">{{ (current.distanceM / 1000).toFixed(1) }} km · {{ Math.round(current.gainM) }} m D+</div>
        </div>
        <button type="button" class="btn btn-sm btn-outline-secondary" :aria-label="t('routes.loop.next')"
          :title="t('routes.loop.next')" @click="step(1)">
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </button>
      </template>
      <span v-else class="small">{{ running ? `${Math.round(progress * 100)} %` : t('routes.loop.title') }}</span>
      <button type="button" class="btn btn-sm btn-link text-body ms-auto p-1" :aria-expanded="!minimized"
        :aria-label="t(minimized ? 'routes.loop.expand' : 'routes.loop.minimize')"
        :title="t(minimized ? 'routes.loop.expand' : 'routes.loop.minimize')" @click="minimized = !minimized">
        <i class="fa-solid" :class="minimized ? 'fa-window-maximize' : 'fa-window-minimize'" aria-hidden="true"></i>
      </button>
      <button type="button" class="btn-close" :aria-label="t('routes.loop.close')" @click="emit('close')"></button>
    </div>
    <form v-show="!minimized" class="card-body overflow-auto small" @submit.prevent="generate">
      <p class="text-muted mb-2">{{ t('routes.loop.start_hint') }}</p>
      <div class="row g-2 mb-2">
        <label class="col-6">{{ t('routes.loop.distance') }}
          <input v-model.number="distanceKm" type="number" min="2" max="300" step="1" required class="form-control form-control-sm" />
        </label>
        <label class="col-6">{{ t('routes.loop.gain') }}
          <input v-model.number="gainM" type="number" min="0" step="50" class="form-control form-control-sm" :placeholder="t('routes.loop.any')" />
        </label>
        <label class="col-12">{{ t('routes.loop.direction') }}
          <select v-model="direction" class="form-select form-select-sm">
            <option value="">{{ t('routes.loop.any') }}</option>
            <option v-for="d in DIRECTIONS" :key="d" :value="d">{{ t(`routes.loop.dir_${d}`) }}</option>
          </select>
        </label>
      </div>
      <div class="form-check">
        <input id="loop-new" v-model="favorNew" type="checkbox" class="form-check-input" />
        <label for="loop-new" class="form-check-label">{{ t('routes.loop.favor_new') }}</label>
      </div>
      <div class="form-check mb-2">
        <input id="loop-wind" v-model="windSmart" type="checkbox" class="form-check-input" />
        <label for="loop-wind" class="form-check-label">{{ t('routes.loop.wind_smart') }}</label>
      </div>
      <label class="d-block mb-2">{{ t('routes.sun.departure') }}
        <input type="datetime-local" class="form-control form-control-sm" :value="departureInput" @change="onDeparture" />
      </label>
      <div class="d-flex gap-2 mb-2">
        <button v-for="p in PRESETS" :key="p.key" type="button" class="btn btn-sm btn-outline-secondary flex-fill"
          :class="{ active: isDeparture(p.hour) }" :aria-pressed="isDeparture(p.hour)"
          @click="sunStore.setDeparture(tomorrowAt(p.hour))">
          {{ t(`routes.loop.${p.key}`) }}
        </button>
      </div>
      <div v-if="replacesRoute" class="text-warning-emphasis mb-2">{{ t('routes.loop.replaces') }}</div>

      <button type="submit" class="btn btn-sm btn-warning w-100" :disabled="running">
        <span v-if="running" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>
        {{ running ? `${Math.round(progress * 100)} %` : t('routes.loop.generate') }}
      </button>
      <div v-if="message" class="text-danger-emphasis mt-2">{{ message }}</div>

      <div v-if="results.length" class="list-group mt-2">
        <button v-for="(r, i) in results" :key="i" type="button" class="list-group-item list-group-item-action py-2"
          :class="{ active: chosen === i }" @click="choose(i)">
          <div class="fw-semibold">{{ (r.distanceM / 1000).toFixed(1) }} km · {{ Math.round(r.gainM) }} m D+</div>
          <div v-if="r.newShare != null">{{ t('routes.loop.new_share', { pct: Math.round(r.newShare * 100) }) }}</div>
          <div v-if="r.wind">{{ t('routes.loop.wind', { out: Math.round(r.wind.first), back: Math.round(r.wind.second) }) }}</div>
        </button>
      </div>
      <template v-if="own.length">
        <div class="fw-semibold mt-2 mb-1">{{ t('routes.loop.own') }}</div>
        <div class="list-group">
          <button v-for="(r, i) in own" :key="r.id" type="button" class="list-group-item list-group-item-action py-2"
            :class="{ active: chosen === results.length + i }" @click="choose(results.length + i)">
            <div class="fw-semibold text-truncate">{{ r.name }}</div>
            <div>{{ (r.distanceM / 1000).toFixed(1) }} km · {{ Math.round(r.gainM) }} m D+</div>
            <div>{{ t('routes.loop.own_away', { km: (r.awayM / 1000).toFixed(1) }) }}</div>
          </button>
        </div>
      </template>
      <button v-if="chosen >= 0" type="button" class="btn btn-sm btn-outline-secondary w-100 mt-2" @click="restore">
        {{ t('routes.loop.restore') }}
      </button>
    </form>
  </div>
</template>

<style scoped>
.loop-panel {
  position: fixed;
  right: 12px;
  bottom: 12px;
  width: 20rem;
  max-width: calc(100vw - 24px);
  max-height: 75vh;
  z-index: 1040;
}
</style>
