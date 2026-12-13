import { computed, ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { sunStore } from './sunStore'
import { speedModelFor } from './speedModelStore'
import { passageSeconds } from '../speedModel'
import { computeWindExposure, fetchWindField } from '../windExposure'
import type { WindExposure } from '../windExposure'

// Vent le long du tracé du créateur, pour le mode de coloration « vent ». Le départ est
// celui du soleil (`sunStore.departure`) : une seule heure de sortie pour les deux modes.

const DEBOUNCE_MS = 500

class WindStore {
  // Mode de coloration de la carte.
  readonly active = ref(false)
  // Bande au pied du graphique d'altitude : cumulable avec les autres, indépendante de la carte.
  readonly chartBand = ref(false)
  readonly needed = computed(() => this.active.value || this.chartBand.value)
  readonly loading = ref(false)
  // Prévision indisponible (départ au-delà de l'horizon, hors ligne).
  readonly unavailable = ref(false)
  readonly exposure = shallowRef<WindExposure | null>(null)
  // Kilomètres de face épargnés en parcourant le tracé dans l'autre sens (négatif = en plus).
  readonly reverseGainM = ref(0)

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
    const speed = routeStore.avgSpeedKmh.value
    try {
      const duration = routeStore.estimatedSeconds.value
      const field = await fetchWindField(geom, departure, duration, abort.signal)
      if (abort.signal.aborted) return
      if (!field) {
        this.exposure.value = null
        this.unavailable.value = true
      } else {
        const exposure = computeWindExposure(geom, departure, speed, field, routeStore.passageSeconds.value)
        const back = [...geom].reverse()
        const backTimes = passageSeconds(back, speed, speedModelFor(routeStore.sport.value))
        this.reverseGainM.value = exposure.headM - computeWindExposure(back, departure, speed, field, backTimes).headM
        this.exposure.value = exposure
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') throw e
    }
    this.loading.value = false
  }

  setActive(on: boolean) {
    this.active.value = on
  }
}

export const windStore = new WindStore()
