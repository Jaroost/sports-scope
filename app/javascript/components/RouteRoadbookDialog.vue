<script setup lang="ts">
// Feuille de route de l'itinéraire : cols (avec la puissance à tenir), ravitaillement, trous,
// fermetures, lever et coucher du soleil, localités, chacun au kilomètre et à l'heure où l'on
// y passe, avec la météo prévue. Imprimable (ou « enregistrer en PDF » depuis l'impression).
import { computed, ref, watch } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { placesStore } from '../stores/placesStore'
import { sunStore } from '../stores/sunStore'
import { supplyStore } from '../stores/supplyStore'
import { closureStore } from '../stores/closureStore'
import { climbPlanStore } from '../stores/climbPlanStore'
import { categoryForType } from '../poiCategories'
import { SUPPLY_TYPES } from '../resupply'
import { EFFORTS } from '../climbPlan'
import { buildRoadbook, cumulativeM, sunEvents, thinSupply } from '../roadbook'
import type { RoadbookEvent, RoadbookKind } from '../roadbook'
import { fetchWindField } from '../windExposure'
import { computeWeatherExposure } from '../weatherExposure'
import type { WeatherExposure } from '../weatherExposure'
import { displayClimbName, formatDistanceShort, formatDuration, geometrySignature } from '../routeHelpers'
import DepartureField from './DepartureField.vue'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: []; 'need-places': [] }>()

/** Au-delà, un point d'eau ou un commerce demande un détour : on ne l'annonce pas. */
const SUPPLY_RADIUS_M = 150

const showLocalities = ref(true)
const weather = ref<WeatherExposure | null>(null)

const placesReady = computed(() => placesStore.loadedFor.value === geometrySignature(routeStore.geometry.value))
const climbsPlanned = computed(() => climbPlanStore.targets.value.length > 0)

watch(() => props.show, (open) => {
  // Sur un lien partagé, pas de recherche de lieux : elle demande une session.
  if (open && !routeStore.shareLocked.value && !placesReady.value && !placesStore.isFetchingPlaces.value) emit('need-places')
})

// La prévision ne se charge que feuille ouverte ; absente (date trop lointaine, hors ligne),
// la colonne disparaît.
let generation = 0
watch(
  [() => props.show, sunStore.departure, routeStore.geometry, routeStore.passageSeconds],
  async ([open, departure, geom, times]) => {
    const gen = ++generation
    weather.value = null
    if (!open || geom.length < 2) return
    try {
      const field = await fetchWindField(geom, departure, routeStore.estimatedSeconds.value, new AbortController().signal)
      if (gen !== generation || !field?.points.some((p) => p.series.precip)) return
      weather.value = computeWeatherExposure(geom, departure, routeStore.avgSpeedKmh.value, field, times)
    } catch {
      // Sans météo, la feuille reste utile.
    }
  },
)

const rows = computed(() => {
  if (!props.show) return []
  const geom = routeStore.geometry.value
  const times = routeStore.passageSeconds.value
  if (geom.length < 2 || times.length !== geom.length) return []
  const cum = cumulativeM(geom)
  const places = placesReady.value ? placesStore.importantPlaces.value : []
  const localities = places.filter((p) => categoryForType(p.type)?.key === 'localities')
  const events: RoadbookEvent[] = [
    { distM: 0, kind: 'start', label: t('routes.roadbook.start') },
    { distM: cum[cum.length - 1], kind: 'finish', label: t('routes.roadbook.finish') },
  ]

  routeStore.detectedClimbs.value.forEach((climb, i) => {
    const name = displayClimbName(climb, localities) || t('routes.roadbook.climb')
    const target = climbPlanStore.targets.value[i]
    const shape = `${formatDistanceShort(climb.lengthM)} · +${Math.round(climb.gain)} m · ${climb.avgGrade.toFixed(1)} %`
    events.push({
      distM: cum[climb.startIdx], kind: 'climb', label: t('routes.roadbook.climb_foot', { name }),
      detail: target
        ? `${shape} — ${t('routes.effort.target', { watts: target.watts, pct: Math.round(target.intensity * 100), time: formatDuration(target.durationS) })}`
        : shape,
    })
    events.push({ distM: cum[climb.endIdx], kind: 'summit', label: t('routes.roadbook.summit', { name }), detail: geom[climb.endIdx][2] != null ? `${Math.round(geom[climb.endIdx][2] as number)} m` : undefined })
  })

  const stops = places
    .filter((p) => SUPPLY_TYPES.includes(p.type) && p.distFromRouteM <= SUPPLY_RADIUS_M)
    .map((p) => ({ distM: p.distanceM, type: p.type, name: p.name }))
  for (const s of thinSupply(stops)) {
    const type = t(`routes.roadbook.supply_${s.type}`)
    events.push({ distM: s.distM, kind: 'supply', label: s.name || type, detail: s.name ? type : undefined })
  }
  for (const g of supplyStore.analysis.value?.gaps ?? []) {
    events.push({ distM: g.fromM, kind: 'gap', label: t('routes.roadbook.gap', { dist: formatDistanceShort(g.lengthM) }) })
  }
  for (const h of closureStore.hits.value ?? []) {
    const day = (md: [number, number]) => new Date(2000, md[0] - 1, md[1]).toLocaleDateString([], { day: 'numeric', month: 'short' })
    events.push({
      distM: h.fromM, kind: 'closure', label: h.name || t('routes.roadbook.closure'),
      detail: t(`routes.closures.level_${h.level}`, { from: day(h.from), to: day(h.to) }),
    })
  }
  for (const s of sunEvents(geom, cum, times, sunStore.departure.value)) {
    events.push({ distM: s.distM, kind: s.kind, label: t(`routes.roadbook.${s.kind}`) })
  }
  if (showLocalities.value) {
    for (const p of localities) events.push({ distM: p.distanceM, kind: 'locality', label: p.name })
  }
  return buildRoadbook(geom, times, events)
})

const ICONS: Record<RoadbookKind, string> = {
  start: 'fa-play', finish: 'fa-flag-checkered', climb: 'fa-arrow-trend-up', summit: 'fa-mountain',
  supply: 'fa-faucet-drip', gap: 'fa-triangle-exclamation', closure: 'fa-road-barrier',
  locality: 'fa-location-dot', sunrise: 'fa-sun', sunset: 'fa-moon',
}

const clock = (timeS: number) =>
  new Date(sunStore.departure.value.valueOf() + timeS * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const km = (m: number) => (m / 1000).toFixed(1)
const forecast = (idx: number) => {
  const w = weather.value
  if (!w || w.temps[idx] == null) return ''
  const state = w.states[idx]
  return `${Math.round(w.temps[idx] as number)} °C · ${t(`routes.weather.state_${state}`)}`
}
const dateLabel = computed(() =>
  sunStore.departure.value.toLocaleString([], { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))

const print = () => window.print()
</script>

<template>
  <Teleport to="body">
    <div v-if="show" class="roadbook-root" data-bs-theme="light" @click.self="emit('close')">
      <div class="roadbook-sheet shadow-lg" role="dialog" aria-modal="true" :aria-label="t('routes.roadbook.title')">
        <div class="roadbook-head">
          <div>
            <h5 class="mb-0">{{ routeStore.name.value || t('routes.roadbook.title') }}</h5>
            <div class="small text-muted">
              {{ dateLabel }} · {{ km(routeStore.distanceM.value) }} km · +{{ Math.round(routeStore.elevGainM.value) }} m ·
              {{ formatDuration(routeStore.estimatedSeconds.value) }}
            </div>
          </div>
          <button type="button" class="btn-close roadbook-screen" :aria-label="t('routes.cancel')" @click="emit('close')"></button>
        </div>

        <div class="roadbook-tools roadbook-screen">
          <DepartureField id="roadbook-departure" />
          <div v-if="climbsPlanned" class="d-flex align-items-center gap-2">
            <label class="small text-muted" for="roadbook-effort">{{ t('routes.effort.label') }}</label>
            <select id="roadbook-effort" v-model="climbPlanStore.effort.value" class="form-select form-select-sm w-auto">
              <option v-for="e in EFFORTS" :key="e" :value="e">{{ t(`routes.effort.${e}`) }}</option>
            </select>
          </div>
          <div class="form-check mb-0">
            <input id="roadbook-localities" v-model="showLocalities" type="checkbox" class="form-check-input" />
            <label class="form-check-label small" for="roadbook-localities">{{ t('routes.roadbook.localities') }}</label>
          </div>
          <button type="button" class="btn btn-sm btn-primary ms-auto" @click="print">
            <i class="fa-solid fa-print me-1" aria-hidden="true"></i>{{ t('routes.roadbook.print') }}
          </button>
        </div>

        <div class="roadbook-body">
          <p v-if="!placesReady" class="small text-muted roadbook-screen">
            {{ placesStore.isFetchingPlaces.value ? t('routes.places_loading') : t('routes.roadbook.no_places') }}
          </p>
          <table class="table table-sm roadbook-table">
            <thead>
              <tr>
                <th class="text-end">km</th>
                <th>{{ t('routes.roadbook.time') }}</th>
                <th class="text-end">D+</th>
                <th>{{ t('routes.roadbook.point') }}</th>
                <th v-if="weather">{{ t('routes.roadbook.weather') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in rows" :key="i" :class="`rb-${r.kind}`">
                <td class="text-end">{{ km(r.distM) }}</td>
                <td>{{ clock(r.timeS) }}</td>
                <td class="text-end text-muted">{{ r.gainM }}</td>
                <td>
                  <i class="fa-solid fa-fw me-1" :class="ICONS[r.kind]" aria-hidden="true"></i>{{ r.label }}
                  <div v-if="r.detail" class="rb-detail">{{ r.detail }}</div>
                </td>
                <td v-if="weather" class="text-nowrap small">{{ forecast(r.idx) }}</td>
              </tr>
            </tbody>
          </table>
          <p class="small text-muted mb-0">{{ t('routes.roadbook.footnote') }}</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<!-- Pas `scoped` : l'impression doit masquer le reste de la page. -->
<style>
.roadbook-root {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.5);
}
.roadbook-sheet {
  width: 100%;
  max-width: 760px;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bs-body-bg);
  color: var(--bs-body-color);
  border-radius: 0.75rem;
  overflow: hidden;
}
.roadbook-head, .roadbook-tools { display: flex; gap: 0.75rem; padding: 0.75rem 1.25rem; }
.roadbook-head { justify-content: space-between; align-items: flex-start; border-bottom: 1px solid var(--bs-border-color); }
.roadbook-tools { flex-wrap: wrap; align-items: flex-end; }
.roadbook-body { overflow: auto; padding: 0 1.25rem 1rem; }
.roadbook-table { font-size: 0.85rem; }
.rb-detail { font-size: 0.75rem; color: var(--bs-secondary-color); }
.roadbook-table tr.rb-summit td, .roadbook-table tr.rb-climb td { font-weight: 600; }
.roadbook-table tr.rb-gap td, .roadbook-table tr.rb-closure td { color: var(--bs-danger-text-emphasis); }
.roadbook-table tr.rb-locality td { color: var(--bs-secondary-color); }

@media print {
  body:has(> .roadbook-root) > *:not(.roadbook-root) { display: none !important; }
  body:has(> .roadbook-root) { background: #fff; }
  .roadbook-root { position: static; display: block; padding: 0; background: none; }
  .roadbook-sheet { max-width: none; max-height: none; box-shadow: none !important; overflow: visible; }
  .roadbook-body { overflow: visible; padding: 0; }
  .roadbook-head { padding: 0 0 0.5rem; }
  .roadbook-screen { display: none !important; }
  .roadbook-table tr { break-inside: avoid; }
}
</style>
