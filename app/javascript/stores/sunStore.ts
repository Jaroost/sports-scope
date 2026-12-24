import { computed, ref, shallowRef, watch } from 'vue'
import { routeStore } from './routeStore'
import { haversine } from '../routeHelpers'
import { computeSunExposure } from '../sunExposure'
import type { SunState } from '../sunExposure'

// Soleil / ombre du tracé du créateur, partagé entre la carte (coloration du tracé) et le
// graphique d'altitude (bande sous la courbe). Ne calcule que lorsque le mode de
// coloration « soleil » est actif (`active`, piloté par RouteBuilderMap).

const DEBOUNCE_MS = 500

/** Prochaine heure pleine. */
function defaultDeparture(): Date {
  const d = new Date()
  d.setMinutes(0, 0, 0)
  d.setHours(d.getHours() + 1)
  return d
}

class SunStore {
  // Mode de coloration de la carte.
  readonly active = ref(false)
  // Bande au pied du graphique d'altitude : cumulable avec les autres, indépendante de la carte.
  readonly chartBand = ref(false)
  readonly needed = computed(() => this.active.value || this.chartBand.value)
  readonly departure = ref<Date>(defaultDeparture())
  // Faux tant que l'utilisateur n'a ni réglé ni confirmé l'heure de départ : le créateur
  // la lui demande alors quand il affiche une bande soleil, vent ou météo.
  readonly departureChosen = ref(false)
  // Aligné sur routeStore.geometry (un état par sommet) ; null tant que rien n'est
  // calculé pour la géométrie courante — on ne colore jamais avec un tableau périmé.
  readonly states = shallowRef<SunState[] | null>(null)
  readonly loading = ref(false)
  // Faux quand les tuiles de forêt manquaient au dernier calcul (masque pas encore
  // produit par poi-sync, hors ligne) : seul le relief a alors compté.
  readonly forestAvailable = ref(true)

  // Part de la distance au soleil / à l'ombre / de nuit / indéterminée.
  readonly summary = computed(() => {
    const st = this.states.value
    const geom = routeStore.geometry.value
    if (!st || st.length !== geom.length || geom.length < 2) return null
    const acc: Record<SunState, number> = { sun: 0, forest: 0, shade: 0, night: 0, unknown: 0 }
    let total = 0
    for (let i = 1; i < geom.length; i++) {
      const d = haversine(geom[i - 1], geom[i])
      acc[st[i - 1]] += d
      total += d
    }
    if (total <= 0) return null
    return Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, v / total])) as Record<SunState, number>
  })

  private timer: ReturnType<typeof setTimeout> | null = null
  private generation = 0

  constructor() {
    watch(
      [this.needed, routeStore.geometry, this.departure, routeStore.passageSeconds],
      ([active, geom], [, prevGeom]) => {
        if (geom !== prevGeom) this.states.value = null
        if (this.timer) clearTimeout(this.timer)
        this.generation++
        if (!active || geom.length < 2) { this.loading.value = false; return }
        this.loading.value = true
        this.timer = setTimeout(() => this.recompute(), DEBOUNCE_MS)
      },
    )
  }

  private async recompute() {
    const gen = this.generation
    const geom = routeStore.geometry.value
    try {
      const { states, forestAvailable } = await computeSunExposure(
        geom, this.departure.value, routeStore.avgSpeedKmh.value, routeStore.passageSeconds.value,
      )
      if (gen !== this.generation) return
      this.states.value = states
      this.forestAvailable.value = forestAvailable
    } finally {
      if (gen === this.generation) this.loading.value = false
    }
  }

  setActive(on: boolean) {
    this.active.value = on
  }

  setDeparture(d: Date) {
    if (Number.isNaN(d.valueOf())) return
    this.departure.value = d
    this.departureChosen.value = true
  }
}

export const sunStore = new SunStore()
