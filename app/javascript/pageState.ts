// Page-level state classes for the two map-heavy pages.
//
// Usage in a component:
//   const state = reactive(new ActivityMapState())
//   onMounted(() => state.load())
//   watch(state, () => state.save(), { deep: true })
//
// Prototype getters work reactively with Vue's reactive() because `this`
// inside the getter refers to the reactive proxy, so Vue tracks the
// dependency on any reactive property the getter reads.

import { sportPreferences, userPreferences } from './userPreferences'
import type { Sport } from './userPreferences'

export type ColorMode = 'grade' | 'sun' | 'wind' | 'explored' | 'surface' | 'way' | 'weather' | 'none'

// Coloration du tracé dans l'analyse d'activité : pente, zones de fréquence cardiaque,
// zones de puissance (les deux dernières seulement si l'activité en possède — cf.
// ActivityMapCard), ou couleur de base du profil.
export type ActivityColorMode = 'grade' | 'hr' | 'power' | 'explored' | 'runs' | 'none'

// Couches que la vue partagée n'hérite pas des préférences du visiteur : « Routes et
// chemins » recouvre la carte de sa propre trame, au détriment du tracé — or c'est
// tout ce qu'un destinataire vient voir. Elle reste proposée dans le menu Affichage.
const SHARED_EXCLUDED_OVERLAYS = ['paths']

// ─── Base ─────────────────────────────────────────────────────────────────

export class MapPageState {
  mapStyleId: string
  is3D = false
  mapExpanded = false
  showClimbs = true

  constructor(defaultMapStyle: string) {
    this.mapStyleId = defaultMapStyle
  }

  // Subclasses override to declare which fields survive a page reload.
  // Public (et non `protected`) à dessein : une instance passée en prop traverse
  // `reactive()`, dont le type `UnwrapNestedRefs` ne conserve que les membres publics.
  // En `protected`, le proxy réactif n'est plus assignable au type de la classe.
  persistedFields(): string[] {
    return ['mapStyleId', 'showClimbs']
  }

  // Subclasses override to use a distinct localStorage key. Public pour la même
  // raison que persistedFields().
  storageKey(): string {
    return 'sportsScope.mapPageState'
  }

  // Vrai quand load() a effectivement trouvé des réglages enregistrés : permet à
  // l'appelant de n'imposer ses valeurs par défaut qu'à la toute première visite,
  // sans écraser les choix déjà faits par l'utilisateur.
  hasStoredState = false

  load(): void {
    try {
      const raw = localStorage.getItem(this.storageKey())
      if (!raw) return
      const saved = JSON.parse(raw) as Record<string, unknown>
      this.hasStoredState = true
      for (const field of this.persistedFields()) {
        if (Object.prototype.hasOwnProperty.call(saved, field)) {
          ;(this as Record<string, unknown>)[field] = saved[field]
        }
      }
    } catch { /* ignore — corrupted or missing */ }
  }

  save(): void {
    try {
      const data: Record<string, unknown> = {}
      for (const field of this.persistedFields()) {
        data[field] = (this as Record<string, unknown>)[field]
      }
      localStorage.setItem(this.storageKey(), JSON.stringify(data))
    } catch { /* ignore */ }
  }
}

// ─── Résumé d'activité ────────────────────────────────────────────────────

export class ActivityMapState extends MapPageState {
  showPhotos = true
  colorMode: ActivityColorMode = 'grade'

  constructor() {
    super('cyclosm')
  }

  override storageKey(): string {
    return 'sportsScope.activityMapState'
  }

  override persistedFields(): string[] {
    return [...super.persistedFields(), 'showPhotos', 'colorMode']
  }
}

// ─── Créateur d'itinéraire ────────────────────────────────────────────────

export class RouteBuilderState extends MapPageState {
  colorMode: ColorMode = 'grade'
  showWaypoints = true
  showPois = true
  // Repères posés à la main (départ / arrivée / parking). Affichés par défaut.
  showMarkers = true
  // Opacité (0.05–1) des couches superposées swisstopo/SuisseMobile sélectionnées.
  overlayOpacity = 0.9
  // Opacité (0.1–1) du tracé lui-même. Part de la préférence du sport courant et suit
  // les changements de sport ; l'ajuster ne vaut que pour la session en cours.
  routeOpacity = 1
  showStatsSidebar = true
  showElevationChart = true
  overlays: string[] = []
  // Centre et zoom de la vue courante de la carte, tenus à jour par RouteBuilderMap
  // (moveend) — servent à juger si le fond sélectionné couvre ce qui est réellement
  // affiché, pas seulement le tracé (cf. styleCoverageWarn, RouteBuilder.vue). `null`
  // avant le premier rendu de la carte. Jamais persistés : un instantané de la session.
  viewCenter: { lng: number; lat: number } | null = null
  viewZoom: number | null = null
  // Vrai quand l'utilisateur a choisi à la main un fond autre que son favori alors que la
  // bascule automatique favori ↔ secours est active : elle se met en pause (sinon elle
  // ramènerait aussitôt le favori) jusqu'au retour sur le favori ou au changement de sport.
  autoSwitchPaused = false
  // Bascule automatique active pour le sport courant : copie réactive de
  // `map.auto_switch` (les préférences ne le sont pas), réalignée au changement de sport.
  autoSwitch = false
  // Dessine sur la carte les zones où le fond affiché distribue des tuiles au zoom courant
  // (table styleCoverage.json). Purement visuel, jamais persisté.
  showCoverage = false
  // Marqueurs des intersections annoncées (BRouter, swisstopo). Jamais persisté.
  showTurns = false
  // Incrémenté quand le favori change dans les préférences (non réactives) : les computed qui
  // lisent `sportPreferences().map` le lisent pour se réévaluer.
  prefsRev = 0
  // Emprise visible, pour échantillonner les tuiles du fond (cf. styleUsableForView).
  viewBounds: { west: number; south: number; east: number; north: number } | null = null

  // Vue en lecture seule (lien de partage) : les calques y sont forcés à un rendu
  // « invité » (repères + pentes seuls). Ces réglages ne doivent PAS atterrir dans la
  // configuration du créateur — sinon ouvrir un lien partagé éteint durablement les
  // points d'étape, les POI et les cols de sa propre session d'édition.
  readonly shared: boolean

  constructor(shared = false) {
    super(userPreferences().map_switch.default_style)
    this.shared = shared
    const prefs = userPreferences()
    this.colorMode = prefs.display.show_grade_colors ? 'grade' : 'none'
    this.showElevationChart = prefs.display.show_elevation_chart
    this.overlays = this.defaultOverlays()
    this.routeOpacity = sportPreferences().route.opacity
    this.autoSwitch = userPreferences().map_switch.auto_switch
  }

  // Couches actives par défaut pour un sport : celles du profil, moins ce que la vue
  // partagée écarte. Appelée à la construction et à chaque changement de sport (qui
  // réaligne la carte sur les préférences de la pratique, cf. RouteBuilderMap).
  defaultOverlays(sport?: Sport): string[] {
    const ids = [...sportPreferences(sport).map.overlays]
    return this.shared ? ids.filter((id) => !SHARED_EXCLUDED_OVERLAYS.includes(id)) : ids
  }

  // Derived from colorMode — reactive because `this` is the reactive proxy
  // when accessed through state.showGrade, so Vue tracks state.colorMode.
  get showGrade(): boolean {
    return this.colorMode === 'grade'
  }

  override storageKey(): string {
    return this.shared ? 'sportsScope.sharedRouteViewState' : 'sportsScope.routeBuilderState'
  }

  // mapStyleId, colorMode, showElevationChart, overlays et routeOpacity sont gouvernés
  // par les préférences du profil (cf. constructeur) : on ne les persiste pas en localStorage,
  // sinon une ancienne valeur de session écraserait silencieusement le profil. Les autres
  // réglages de vue (épingles, panneau, cols) restent locaux à la session.
  override persistedFields(): string[] {
    return ['showClimbs', 'showWaypoints', 'showPois', 'showMarkers', 'showStatsSidebar', 'overlayOpacity']
  }
}
