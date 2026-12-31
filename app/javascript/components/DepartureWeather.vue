<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { routeStore } from '../stores/routeStore'
import { sunStore } from '../stores/sunStore'
import { sunPosition } from '../sunExposure'
import { fetchPointForecast } from '../windExposure'
import { weatherBucket, weatherLabel, windArrowDeg, windCardinal } from '../weatherHelpers'
import { t } from '../i18n'

// Temps prévu au point de départ, à l'heure choisie (`sunStore.departure`).
// `detailed` : libellé et vent toujours écrits (menu mobile, sans survol possible).
// `point` / `when` : un autre départ que celui du tracé en cours (jour d'un voyage).
const props = defineProps<{ detailed?: boolean; point?: [number, number] | null; when?: Date }>()

const DEBOUNCE_MS = 500

// Arrondi comme le serveur (~1 km) : retoucher le tracé ne redemande pas la prévision.
const start = computed(() => {
  const p = props.point !== undefined ? props.point : routeStore.geometry.value[0]
  return p ? `${p[1].toFixed(2)},${p[0].toFixed(2)}` : null
})

interface Forecast {
  code: number | null
  temp: number
  precip: number
  wind: number | null
  direction: number | null
  night: boolean
}

const forecast = shallowRef<Forecast | null>(null)
const unavailable = ref(false)
let timer: ReturnType<typeof setTimeout> | null = null
let generation = 0

async function load(point: string, departure: Date, gen: number) {
  const series = await fetchPointForecast(point, departure)
  if (gen !== generation) return
  const epoch = departure.valueOf() / 1000
  // Heure de prévision la plus proche du départ.
  const i = series?.times.findIndex((time) => Math.abs(time - epoch) <= 1800) ?? -1
  const temp = i >= 0 ? series!.temp?.[i] : null
  if (temp == null) {
    unavailable.value = true
    return
  }
  const [lat, lng] = point.split(',').map(Number)
  forecast.value = {
    code: series!.code?.[i] ?? null,
    temp,
    precip: series!.precip?.[i] ?? 0,
    wind: series!.speed[i] ?? null,
    direction: series!.direction[i] ?? null,
    night: sunPosition(departure, lng, lat).altitude < 0,
  }
}

// Sans attente à l'ouverture d'un menu ; les changements suivants (−3 h répétés) sont regroupés.
let delay = 0
const at = computed(() => props.when ?? sunStore.departure.value)

watch([start, () => at.value.valueOf()], ([point]) => {
  const departure = at.value
  if (timer) clearTimeout(timer)
  const gen = ++generation
  forecast.value = null
  unavailable.value = false
  if (!point) return
  timer = setTimeout(() => load(point, departure, gen), delay)
  delay = DEBOUNCE_MS
}, { immediate: true })

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  generation++
})

const icon = computed(() => {
  const base = weatherBucket(forecast.value?.code).icon
  if (!forecast.value?.night) return base
  if (base === 'fa-sun') return 'fa-moon'
  return base === 'fa-cloud-sun' ? 'fa-cloud-moon' : base
})

const windText = computed(() => {
  const f = forecast.value
  if (!f || f.wind == null) return null
  return `${windCardinal(f.direction) ?? ''} ${Math.round(f.wind)} km/h`.trim()
})

const description = computed(() => {
  const f = forecast.value
  if (!f) return t('routes.weather.unavailable')
  const parts = [weatherLabel(f.code), `${Math.round(f.temp)} °C`]
  if (f.precip >= 0.1) parts.push(`${f.precip.toFixed(1)} mm/h`)
  if (windText.value) parts.push(`${t('routes.weather.start_wind')} ${windText.value}`)
  return `${t('routes.weather.start')} : ${parts.join(', ')}`
})
</script>

<template>
  <div v-if="forecast || unavailable" class="departure-weather align-items-center gap-2 small" :class="{ 'text-nowrap': !props.detailed }"
    :title="description" role="img" :aria-label="description">
    <template v-if="forecast">
      <span class="d-flex align-items-center gap-1">
        <i class="fa-solid fa-fw" :class="icon" aria-hidden="true"></i>
        <span>{{ Math.round(forecast.temp) }}°</span>
      </span>
      <span v-if="props.detailed">{{ weatherLabel(forecast.code) }}</span>
      <span v-if="windText" class="align-items-center gap-1" :class="props.detailed ? 'd-flex' : 'd-none d-xxl-flex'">
        <i class="fa-solid fa-arrow-up" aria-hidden="true"
          :style="{ transform: `rotate(${windArrowDeg(forecast.direction)}deg)` }"></i>
        <span>{{ Math.round(forecast.wind!) }} km/h</span>
      </span>
    </template>
    <span v-else class="text-muted">
      <i class="fa-solid fa-cloud" aria-hidden="true"></i>
      <span v-if="props.detailed" class="ms-1">{{ t('routes.weather.unavailable') }}</span>
      <template v-else> ?</template>
    </span>
  </div>
</template>

<style scoped>
/* Pas de `d-flex` : son !important l'emporterait sur les `d-none d-xl-flex` du parent. */
.departure-weather { display: flex; }
</style>
