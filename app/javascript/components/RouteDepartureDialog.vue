<script setup lang="ts">
// « Quand partir ? » : les créneaux des prochains jours, notés sur la prévision du tracé.
import { computed, ref, shallowRef, watch } from 'vue'
import BuilderDialog from './BuilderDialog.vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { fetchWindField } from '../windExposure'
import { departureCandidates, rateWindow, thinTrack, WINDOW_HOURS, type DepartureWindow } from '../departureWindows'

const props = defineProps<{ show: boolean }>()
const emit = defineEmits<{ close: [] }>()

const windows = shallowRef<DepartureWindow[]>([])
const loading = ref(false)
const unavailable = ref(false)
let generation = 0

watch(() => props.show, async (show) => {
  const gen = ++generation
  windows.value = []
  unavailable.value = false
  if (!show) return
  loading.value = true
  const candidates = departureCandidates(new Date())
  const geom = routeStore.geometry.value
  const span = (candidates[candidates.length - 1].valueOf() - candidates[0].valueOf()) / 1000
  const field = await fetchWindField(geom, candidates[0], span + routeStore.estimatedSeconds.value)
  if (gen !== generation) return
  const track = thinTrack(geom, routeStore.passageSeconds.value)
  if (field) {
    windows.value = candidates
      .map((d) => rateWindow(track.geom, track.times, d, routeStore.avgSpeedKmh.value, field))
      .filter((w): w is DepartureWindow => w !== null)
  }
  unavailable.value = windows.value.length === 0
  loading.value = false
})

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

function choose(w: DepartureWindow) {
  sunStore.setDeparture(w.departure)
  emit('close')
}
</script>

<template>
  <BuilderDialog :show="show" :title="t('routes.windows.title')" @close="emit('close')">
    <p v-if="loading" class="text-muted"><span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>{{ t('routes.windows.loading') }}</p>
    <p v-else-if="unavailable" class="text-muted">{{ t('routes.windows.unavailable') }}</p>
    <template v-else>
      <div class="list-group mb-3">
        <button v-for="w in best" :key="w.departure.valueOf()" type="button" class="list-group-item list-group-item-action d-flex align-items-center gap-2" @click="choose(w)">
          <span class="badge" :class="`text-bg-${tone(w.score)}`">{{ w.score }}</span>
          <span><span class="fw-semibold">{{ label(w.departure) }}</span><span class="d-block small text-muted">{{ details(w) }}</span></span>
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
                  :title="details(hours.get(h)!)" :aria-label="`${label(hours.get(h)!.departure)} : ${hours.get(h)!.score}`" @click="choose(hours.get(h)!)">
                  {{ hours.get(h)!.score }}
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="small text-muted mb-0">{{ t('routes.windows.hint') }}</p>
    </template>
  </BuilderDialog>
</template>
