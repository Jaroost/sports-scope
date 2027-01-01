import { ref, computed, watch } from 'vue'
import { dayStartsIdx, departures, isTrip, normalizeStages, stageCuts, tripPassage, effortSeconds } from '../trip'
import type { TripWaypoint } from '../trip'
import { haversine, detectClimbs, attachClimbNames, CLIMB_NAME_ANCHOR_M, CLIMB_NAME_KM_TOLERANCE, computeGainLoss, buildDistancesM, formatDuration } from '../routeHelpers'
import type { Coord, Climb, ClimbName, VoiceHint } from '../routeHelpers'
import { userPreferences, speedForSport, routeProfileForSport, setActiveSport } from '../userPreferences'
import type { Sport } from '../userPreferences'
import { isProfileValidForSport } from '../brouter'
import type { RouteMarker } from '../routeMarkers'
import { passageSeconds } from '../speedModel'
import { speedModelFor } from './speedModelStore'

// Plafond du nombre de waypoints — doit rester ≤ MAX_WAYPOINTS côté serveur
// (RoutesController = 500), qui tronque silencieusement au-delà à la sauvegarde.
export const MAX_WAYPOINTS = 500

/** Un jour d'un voyage enregistré, tel que le sert RoutesController#serialize_day. */
export interface SavedDay {
  id: number
  name: string
  position: number
  date: string | null
  share_token: string
}

/** Itinéraire d'un seul jour : le voyage dont il est tiré. */
export interface DayInfo {
  position: number
  parent: { id: number; name: string; days: SavedDay[] }
}

class RouteStore {
  // ─── Core route data ────────────────────────────────────────────────────────
  readonly geometry = ref<Coord[]>([])
  // `free` : le tronçon ENTRANT du point est tracé en ligne droite (cf. reverseWaypoints).
  // `uturn_ok` : l'utilisateur assume le demi-tour que ce point provoque (aller-retour
  // délibéré) — purement informatif, n'affecte pas le routage (cf. detectUturnAnomalies).
  // `stage` : jalon d'un voyage de plusieurs jours (cf. trip.ts).
  readonly waypoints = ref<TripWaypoint[]>([])
  // Jours du voyage tel qu'enregistré (vide pour un itinéraire ordinaire).
  readonly savedDays = ref<SavedDay[]>([])
  readonly dayInfo = ref<DayInfo | null>(null)
  // Extrémités d'un jour partagées avec la veille ou le lendemain : elles ne bougent pas.
  readonly lockedStart = ref(false)
  readonly lockedEnd = ref(false)
  private pinnedStart: TripWaypoint | null = null
  private pinnedEnd: TripWaypoint | null = null
  // Demi-tours du tracé assumés par l'auteur mais qui ne tombent PAS sur un point
  // d'étape (ceux-là portent `uturn_ok` sur le waypoint). Ancrés par coordonnée,
  // réappariés au demi-tour détecté par proximité à chaque recalcul du tracé
  // (cf. detectUturnAnomalies) — colonne `routes.accepted_uturns`.
  readonly acceptedUturns = ref<Array<{ lng: number; lat: number }>>([])
  readonly voiceHints = ref<VoiceHint[]>([])
  // Repères posés à la main (départ / arrivée / parking + libellé optionnel),
  // enregistrés avec l'itinéraire (colonne `routes.markers`). Distincts des POI
  // Overpass, cf. routeMarkers.ts.
  readonly markers = ref<RouteMarker[]>([])
  // Noms donnés à la main aux cols détectés (colonne `routes.climb_names`). Ancrés
  // par coordonnées, réappariés aux cols recalculés à chaque affichage — cf.
  // attachClimbNames dans routeHelpers.ts.
  readonly climbNames = ref<ClimbName[]>([])
  readonly distanceM = ref(0)
  readonly elevGainM = ref(0)
  readonly elevLossM = ref(0)
  readonly isFetchingRoute = ref(false)
  readonly isFetchingElevation = ref(false)
  readonly name = ref('')
  readonly error = ref<string | null>(null)
  readonly currentId = ref<number | null>(null)
  // Mode lecture seule : désactive toute édition (ajout/déplacement de points,
  // sauvegarde, renommage). Activé en permanence pour un itinéraire ouvert via un
  // lien de partage (cf. shareLocked), ou basculé manuellement depuis la carte.
  readonly readOnly = ref(false)
  // Verrou permanent : l'itinéraire est ouvert via un lien de partage. Dans ce cas
  // la lecture seule ne peut pas être désactivée, donc le toggle est masqué.
  readonly shareLocked = ref(false)
  // Catégorie d'activité de l'itinéraire — pilote la vitesse moyenne (via le
  // profil) et le fond de cartes de sentiers. Initialisée sur le sport par défaut
  // du profil.
  readonly sport = ref<Sport>(userPreferences().display.default_sport)
  // Vitesse moyenne (km/h) issue du profil pour le sport courant. Reste
  // modifiable ponctuellement dans le créateur, mais change de sport la réaligne
  // sur la valeur du profil.
  readonly avgSpeedKmh = ref(speedForSport(this.sport.value))
  // Profil de routage BRouter courant (cf. brouter.ts / PROFILES_BY_SPORT).
  // Envoyé à BRouter au recalcul et enregistré avec l'itinéraire (Route#profile).
  // Réaligné sur le défaut du sport à chaque changement de sport (setSport).
  readonly profile = ref<string>(routeProfileForSport(this.sport.value))

  constructor() {
    // Les réglages par sport lus hors composant (détection de cols dans routeHelpers)
    // suivent le sport du créateur, pas celui du profil.
    setActiveSport(this.sport.value)
    // Synchrone : toute retouche des points passe ici avant que quiconque la lise. Une
    // retouche qui déplacerait une extrémité verrouillée est annulée.
    watch(this.waypoints, (next, prev) => {
      const moved = (pin: TripWaypoint | null, w?: TripWaypoint) => !!pin && (!w || w.lat !== pin.lat || w.lng !== pin.lng)
      if (moved(this.pinnedStart, next[0]) || moved(this.pinnedEnd, next[next.length - 1])) {
        this.waypoints.value = prev
        return
      }
      const fixed = normalizeStages(prev ?? [], next, !!this.dayInfo.value)
      if (fixed !== next) this.waypoints.value = fixed
    }, { flush: 'sync' })
  }

  lockEnds(start: boolean, end: boolean) {
    const wps = this.waypoints.value
    this.lockedStart.value = start
    this.lockedEnd.value = end
    this.pinnedStart = start ? wps[0] ?? null : null
    this.pinnedEnd = end ? wps[wps.length - 1] ?? null : null
  }

  readonly isTrip = computed(() => !this.dayInfo.value && isTrip(this.waypoints.value))

  // Jours du voyage en cours d'édition : jalons sur le tracé et instants de départ.
  readonly tripDays = computed(() => {
    if (!this.isTrip.value) return null
    const wps = this.waypoints.value
    return {
      cuts: stageCuts(wps, this.geometry.value),
      starts: departures(dayStartsIdx(wps).map((i) => wps[i].stage), new Date()),
      efforts: dayStartsIdx(wps).map((i) => wps[i].stage?.effort),
    }
  })

  // ─── Computed ───────────────────────────────────────────────────────────────
  readonly hasGeometry = computed(() => this.geometry.value.length >= 2)
  readonly isEditMode = computed(() => this.currentId.value != null)

  // Secondes depuis le départ à chaque sommet, pente comprise (cf. speedModel.ts) : la
  // référence commune du temps estimé, du soleil, du vent et du profil d'altitude.
  readonly ridingSeconds = computed(() => {
    const v = this.avgSpeedKmh.value
    if (!Number.isFinite(v) || v <= 0) return []
    const times = passageSeconds(this.geometry.value, v, speedModelFor(this.sport.value))
    const days = this.tripDays.value
    return days ? effortSeconds(times, days.cuts, days.efforts) : effortSeconds(times, [], [this.singleDayEffort.value])
  })

  // Vue d'un jour : son effort. Valeur simple, pour ne pas tout recalculer à chaque point retouché.
  private readonly singleDayEffort = computed(() => this.waypoints.value[0]?.stage?.effort)

  // Comme ridingSeconds, mais chaque jour d'un voyage repart à son heure de départ.
  readonly passageSeconds = computed(() => {
    const riding = this.ridingSeconds.value
    const days = this.tripDays.value
    if (!days || !riding.length || days.cuts.length !== days.starts.length - 1) return riding
    return tripPassage(riding, days.cuts, days.starts)
  })

  // Du départ à l'arrivée, nuits comprises : l'horizon des prévisions à demander.
  readonly spanSeconds = computed(() => {
    const times = this.passageSeconds.value
    return this.tripDays.value && times.length ? times[times.length - 1] : this.estimatedSeconds.value
  })

  // Temps roulé.
  readonly estimatedSeconds = computed(() => {
    const d = this.distanceM.value
    const v = this.avgSpeedKmh.value
    if (!d || !Number.isFinite(v) || v <= 0) return 0
    const geom = this.geometry.value
    const times = this.ridingSeconds.value
    let length = 0
    for (let i = 1; i < geom.length; i++) length += haversine(geom[i - 1], geom[i])
    // La distance affichée (BRouter) fait foi : le tracé ne donne que la répartition.
    if (!(length > 0) || times.length !== geom.length) return Math.round(((d / 1000) / v) * 3600)
    return Math.round(times[times.length - 1] * (d / length))
  })

  // Vitesse moyenne réelle de CE tracé, relief compris.
  readonly effectiveSpeedKmh = computed(() => {
    const s = this.estimatedSeconds.value
    return s > 0 ? (this.distanceM.value / s) * 3.6 : this.avgSpeedKmh.value
  })

  readonly detectedClimbs = computed((): Climb[] => {
    const g = this.geometry.value
    if (g.length < 2) return []
    // Les seuils de détection viennent du sport courant (via setActiveSport) : on le lit
    // ici pour que le calcul soit refait au changement de sport, detectClimbs allant
    // chercher les seuils hors du graphe réactif.
    void this.sport.value
    const altitudes = g.map((c) => c[2])
    const distances = buildDistancesM(g)
    return attachClimbNames(detectClimbs(altitudes, distances), g, this.climbNames.value)
  })

  // Enregistre (ou efface, si `name` est vide) le nom d'un col. Réancre sur son
  // sommet courant (geometry[climb.endIdx]) : réutilise l'entrée existante la plus
  // proche si le col était déjà nommé (renommage), sinon en crée une nouvelle.
  setClimbName(climb: Climb, name: string) {
    const summit = this.geometry.value[climb.endIdx]
    if (!summit) return
    const trimmed = name.trim()
    let bestIdx = -1
    let bestDist = Infinity
    this.climbNames.value.forEach((n, i) => {
      // Même double contrainte que attachClimbNames : sur un aller-retour ou une
      // boucle, un sommet déjà nommé peut se trouver à quelques mètres d'un AUTRE
      // col, à des dizaines de km sur le tracé — la seule proximité spatiale
      // renommerait alors le mauvais col.
      if (Math.abs(climb.endKm - n.km) > CLIMB_NAME_KM_TOLERANCE) return
      const d = haversine(summit, [n.lng, n.lat])
      if (d < bestDist) { bestDist = d; bestIdx = i }
    })
    const matched = bestIdx >= 0 && bestDist <= CLIMB_NAME_ANCHOR_M
    if (!trimmed) {
      if (matched) this.climbNames.value = this.climbNames.value.filter((_, i) => i !== bestIdx)
      return
    }
    if (matched) {
      this.climbNames.value = this.climbNames.value.map((n, i) =>
        i === bestIdx ? { ...n, name: trimmed, km: climb.endKm } : n,
      )
    } else {
      this.climbNames.value = [...this.climbNames.value, { lng: summit[0], lat: summit[1], km: climb.endKm, name: trimmed }]
    }
  }

  // Change la catégorie d'activité et réaligne sur les réglages du profil pour ce
  // sport : vitesse moyenne, profil de routage, et tout ce que lisent les modules
  // hors composants (seuils de détection de cols) via le sport courant.
  setSport(sport: Sport) {
    if (sport === this.sport.value) return
    this.sport.value = sport
    setActiveSport(sport)
    this.avgSpeedKmh.value = speedForSport(sport)
    // Le profil de routage est filtré par sport : on retombe sur le défaut du
    // nouveau sport (préférence compte ou défaut catalogue).
    this.profile.value = routeProfileForSport(sport)
  }

  // Vitesse à enregistrer avec l'itinéraire : `null` tant qu'elle vaut le réglage du
  // profil pour ce sport. Ainsi un itinéraire ne fige sa vitesse que si on l'a
  // délibérément ajustée pour lui ; les autres continuent de suivre le profil (et donc
  // le curseur de vitesse de la liste des itinéraires).
  readonly avgSpeedOverride = computed(() =>
    this.avgSpeedKmh.value === speedForSport(this.sport.value) ? null : this.avgSpeedKmh.value,
  )

  // Applique la vitesse moyenne enregistrée avec un itinéraire. Ignore silencieusement
  // une valeur hors bornes (même plage que speedForSport) : le défaut du sport, déjà en
  // place, est alors conservé. À appeler APRÈS setSport, qui la réaligne sur le profil.
  setAvgSpeedKmh(speed: unknown) {
    const v = Number(speed)
    if (!Number.isFinite(v) || v < 3 || v > 80) return
    this.avgSpeedKmh.value = v
  }

  // Applique la vitesse moyenne du créateur (médiane de ses sorties réelles) comme
  // défaut du créateur d'itinéraire, mais UNIQUEMENT tant qu'aucune vitesse n'a été
  // décidée pour l'itinéraire — c.-à-d. qu'elle vaut encore le défaut du profil
  // (avgSpeedOverride === null). Ne recouvre donc jamais une valeur saisie à la main
  // ni celle chargée avec un itinéraire enregistré. Mêmes bornes que setAvgSpeedKmh.
  setCreatorDefaultSpeed(speed: unknown) {
    if (this.avgSpeedOverride.value !== null) return
    this.setAvgSpeedKmh(speed)
  }

  // Change le profil de routage BRouter. Ignore silencieusement un profil non
  // proposé pour le sport courant (ex. valeur héritée d'un ancien itinéraire) :
  // le défaut du sport, déjà en place, est alors conservé.
  setProfile(profile: string) {
    if (!isProfileValidForSport(profile, this.sport.value)) return
    this.profile.value = profile
  }

  reset() {
    this.lockEnds(false, false)
    this.dayInfo.value = null
    this.savedDays.value = []
    this.geometry.value = []
    this.waypoints.value = []
    this.acceptedUturns.value = []
    this.voiceHints.value = []
    this.markers.value = []
    this.climbNames.value = []
    this.distanceM.value = 0
    this.elevGainM.value = 0
    this.elevLossM.value = 0
  }

  recomputeGain() {
    const { gain, loss } = computeGainLoss(this.geometry.value)
    this.elevGainM.value = gain
    this.elevLossM.value = loss
  }
}

export const routeStore = new RouteStore()
