import { computed, ref, watch } from 'vue'
import { routeStore } from './routeStore'
import type { Sport } from '../userPreferences'
import type { RouteMarker } from '../routeMarkers'
import type { ClimbName } from '../routeHelpers'

// Annuler / rétablir du créateur. On mémorise l'état ÉDITÉ (points d'étape, repères, noms
// de cols, demi-tours assumés, sport et profil), jamais le tracé : il se recalcule, et le
// cache de tronçons rend ce recalcul quasi gratuit.
//
// Un geste = une étape : tant qu'un doigt ou un bouton est enfoncé (glisser d'un point, avec
// son routage en direct), rien n'est mémorisé ; l'état final l'est au relâchement.

export interface RouteSnapshot {
  waypoints: typeof routeStore.waypoints.value
  markers: RouteMarker[]
  climbNames: ClimbName[]
  acceptedUturns: Array<{ lng: number; lat: number }>
  sport: Sport
  profile: string
}

const MAX_STEPS = 100

function capture(): RouteSnapshot {
  return {
    waypoints: routeStore.waypoints.value,
    markers: routeStore.markers.value,
    climbNames: routeStore.climbNames.value,
    acceptedUturns: routeStore.acceptedUturns.value,
    sport: routeStore.sport.value,
    profile: routeStore.profile.value,
  }
}

class RouteHistory {
  private steps: string[] = []
  private readonly index = ref(0)
  private readonly length = ref(0)
  private pointerDown = false
  private stopWatch: (() => void) | null = null

  readonly canUndo = computed(() => this.index.value > 0)
  readonly canRedo = computed(() => this.index.value < this.length.value - 1)

  private readonly onDown = () => { this.pointerDown = true }
  // `mouseup` suit `pointerup` dans la même tâche : on mémorise après, une fois la position
  // finale posée par les gestionnaires de la carte.
  private readonly onUp = () => {
    this.pointerDown = false
    setTimeout(() => this.commit(), 0)
  }

  // Point de départ de l'historique : l'itinéraire tel qu'il vient d'être chargé.
  start() {
    this.stop()
    this.steps = [JSON.stringify(capture())]
    this.index.value = 0
    this.length.value = 1
    window.addEventListener('pointerdown', this.onDown, true)
    window.addEventListener('pointerup', this.onUp, true)
    window.addEventListener('pointercancel', this.onUp, true)
    this.stopWatch = watch(
      [routeStore.waypoints, routeStore.markers, routeStore.climbNames, routeStore.acceptedUturns, routeStore.sport, routeStore.profile],
      () => { if (!this.pointerDown) this.commit() },
      { deep: true },
    )
  }

  stop() {
    this.stopWatch?.()
    this.stopWatch = null
    this.pointerDown = false
    window.removeEventListener('pointerdown', this.onDown, true)
    window.removeEventListener('pointerup', this.onUp, true)
    window.removeEventListener('pointercancel', this.onUp, true)
    this.steps = []
    this.index.value = 0
    this.length.value = 0
  }

  private commit() {
    if (!this.stopWatch) return
    const next = JSON.stringify(capture())
    if (next === this.steps[this.index.value]) return
    this.steps = [...this.steps.slice(0, this.index.value + 1), next].slice(-MAX_STEPS)
    this.index.value = this.steps.length - 1
    this.length.value = this.steps.length
  }

  // Reporte dans l'étape courante une retouche automatique (demi-tour assumé devenu sans
  // objet, adresse d'un repère, nom de col complété à l'enregistrement) : ce n'est pas un geste à annuler. Champ par champ, pour ne
  // pas absorber un glisser en cours.
  amend(field: 'acceptedUturns' | 'markers' | 'climbNames') {
    const current = this.steps[this.index.value]
    if (!current) return
    this.steps[this.index.value] = JSON.stringify({ ...JSON.parse(current), [field]: capture()[field] })
  }

  undo(): RouteSnapshot | null {
    this.commit()
    if (!this.canUndo.value) return null
    this.index.value--
    return JSON.parse(this.steps[this.index.value])
  }

  redo(): RouteSnapshot | null {
    this.commit()
    if (!this.canRedo.value) return null
    this.index.value++
    return JSON.parse(this.steps[this.index.value])
  }
}

export const routeHistory = new RouteHistory()
