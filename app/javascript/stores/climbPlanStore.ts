import { computed, ref, watch } from 'vue'
import { routeStore } from './routeStore'
import { dayOfVertex } from '../trip'
import { useAthleteState } from '../composables/useAthleteState'
import { climbPlan, EFFORTS } from '../climbPlan'
import type { Effort } from '../climbPlan'

// Plan d'effort des cols du tracé du créateur, partagé entre la liste des cols, la feuille de
// route et l'export FIT. L'effort choisi est un réglage d'appareil.

const STORAGE_KEY = 'route-builder-effort'

function storedEffort(): Effort {
  try {
    const v = localStorage.getItem(STORAGE_KEY) as Effort
    return EFFORTS.includes(v) ? v : 'normal'
  } catch {
    return 'normal'
  }
}

class ClimbPlanStore {
  readonly effort = ref<Effort>(storedEffort())
  private readonly athlete = useAthleteState().athlete

  // Vide sans compte, sans FTP ni poids, ou hors vélo.
  // Voyage : chaque col est calculé sur la durée de son jour, avec l'effort de ce jour
  // (à défaut, celui choisi ici).
  readonly targets = computed(() => {
    const climbs = routeStore.detectedClimbs.value
    const days = routeStore.tripDays.value
    const times = routeStore.ridingSeconds.value
    const athlete = {
      sport: routeStore.sport.value,
      ftp: this.athlete.value?.ftp,
      weightKg: this.athlete.value?.weightKg,
    }
    const dayEffort = routeStore.waypoints.value[0]?.stage?.effort
    if (!days || !times.length) {
      return climbPlan(climbs, { ...athlete, rideS: routeStore.estimatedSeconds.value, effort: dayEffort ?? this.effort.value })
    }
    return climbs.flatMap((climb) => {
      const day = dayOfVertex(climb.endIdx, days.cuts)
      const from = day ? days.cuts[day - 1] : 0
      const to = days.cuts[day] ?? times.length - 1
      return climbPlan([climb], { ...athlete, rideS: times[to] - times[from], effort: days.efforts[day] ?? this.effort.value })
    })
  })

  constructor() {
    watch(this.effort, (v) => {
      try { localStorage.setItem(STORAGE_KEY, v) } catch { /* stockage refusé */ }
    })
  }
}

export const climbPlanStore = new ClimbPlanStore()
