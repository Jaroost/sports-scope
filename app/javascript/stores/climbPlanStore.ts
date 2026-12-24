import { computed, ref, watch } from 'vue'
import { routeStore } from './routeStore'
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
  readonly targets = computed(() => climbPlan(routeStore.detectedClimbs.value, {
    sport: routeStore.sport.value,
    ftp: this.athlete.value?.ftp,
    weightKg: this.athlete.value?.weightKg,
    rideS: routeStore.estimatedSeconds.value,
    effort: this.effort.value,
  }))

  constructor() {
    watch(this.effort, (v) => {
      try { localStorage.setItem(STORAGE_KEY, v) } catch { /* stockage refusé */ }
    })
  }
}

export const climbPlanStore = new ClimbPlanStore()
