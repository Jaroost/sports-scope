// Préréglages d'affichage du créateur : un geste au lieu de six interrupteurs. « Préparer » montre
// le terrain (pentes, revêtement, voies), « Jour J » les conditions (vent, météo, soleil).
import { surfaceStore } from './stores/surfaceStore'
import { sunStore } from './stores/sunStore'
import { windStore } from './stores/windStore'
import { weatherStore } from './stores/weatherStore'
import type { ColorMode } from './pageState'

export type ViewPreset = 'prepare' | 'ride'

export function applyViewPreset(state: { colorMode: ColorMode; showElevationChart: boolean }, preset: ViewPreset) {
  const ride = preset === 'ride'
  state.colorMode = ride ? 'wind' : 'grade'
  state.showElevationChart = true
  surfaceStore.chartBand.value = !ride
  surfaceStore.wayBand.value = !ride
  sunStore.chartBand.value = ride
  windStore.chartBand.value = ride
  weatherStore.chartBand.value = ride
}
