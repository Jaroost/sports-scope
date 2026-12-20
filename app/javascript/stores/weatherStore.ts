import { computed, ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { sunStore } from './sunStore'
import { computeWeatherExposure } from '../weatherExposure'
import type { WeatherExposure } from '../weatherExposure'
import { fetchWindField } from '../windExposure'

// Pluie et température le long du tracé du créateur (mode de coloration « météo » et bande
// du graphique). Même départ que le soleil et le vent ; même prévision que le vent (la
// requête est partagée, cf. windExposure.fetchWindField).

const DEBOUNCE_MS = 500

class WeatherStore {
  readonly active = ref(false)
  readonly chartBand = ref(false)
  readonly needed = computed(() => this.active.value || this.chartBand.value)
  readonly loading = ref(false)
  // Prévision indisponible (départ au-delà de l'horizon, hors ligne).
  readonly unavailable = ref(false)
  readonly exposure = shallowRef<WeatherExposure | null>(null)

  readonly states = computed(() => this.exposure.value?.states ?? null)

  private timer: ReturnType<typeof setTimeout> | null = null
  private abort: AbortController | null = null

  constructor() {
    watch(
      [this.needed, routeStore.geometry, sunStore.departure, routeStore.passageSeconds],
      ([active, geom], [, prevGeom]) => {
        if (geom !== prevGeom) this.exposure.value = null
        if (this.timer) clearTimeout(this.timer)
        this.abort?.abort()
        this.unavailable.value = false
        if (!active || geom.length < 2) { this.loading.value = false; return }
        this.loading.value = true
        this.timer = setTimeout(() => this.recompute(), DEBOUNCE_MS)
      },
    )
  }

  private async recompute() {
    const abort = (this.abort = new AbortController())
    const geom = routeStore.geometry.value
    const departure = sunStore.departure.value
    try {
      const field = await fetchWindField(geom, departure, routeStore.estimatedSeconds.value, abort.signal)
      if (abort.signal.aborted) return
      // Une réponse sans pluie ni température (cache d'avant l'ajout) ne dit rien du temps.
      if (!field || !field.points.some((p) => p.series.precip)) {
        this.exposure.value = null
        this.unavailable.value = true
      } else {
        this.exposure.value = computeWeatherExposure(
          geom, departure, routeStore.avgSpeedKmh.value, field, routeStore.passageSeconds.value,
        )
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') throw e
    }
    if (!abort.signal.aborted) this.loading.value = false
  }

  setActive(on: boolean) {
    this.active.value = on
  }
}

export const weatherStore = new WeatherStore()
