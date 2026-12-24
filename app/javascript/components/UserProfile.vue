<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { t } from '../i18n'
import { MAP_STYLES, MAP_STYLE_GROUPS, MAP_STYLE_GROUP_FLAG, mapStyleFor } from '../mapStyles'
import { POI_CATEGORIES } from '../poiCategories'
import { ALL_COUNTRY_CODES, countryName, countryFlag } from '../countries'
import { usePointerSort } from '../composables/usePointerSort'
import RoutingProfileSelect from './RoutingProfileSelect.vue'
import RoutingProfilesManager from './RoutingProfilesManager.vue'
import { profileDescription } from '../routingProfiles'
import { SPORTS, SPORT_SEASONS } from '../userPreferences'
import type { Sport, UserPreferences, MapStyleId } from '../userPreferences'
import { useAthleteState, speedSuggestionFor } from '../composables/useAthleteState'
import { csrfToken } from '../csrf'

// Fonds de secours de la bascule automatique : liste ordonnée (ordre d'essai), sans doublon
// ni le favori.
const nextFallbackCandidate = computed(() =>
  MAP_STYLES.find(s => s.id !== prefs.map_switch.default_style && !(prefs.map_switch.fallback_styles as string[]).includes(s.id))?.id)
function addFallback() {
  if (nextFallbackCandidate.value) prefs.map_switch.fallback_styles.push(nextFallbackCandidate.value as MapStyleId)
}
function moveFallback(i: number, delta: number) {
  const list = prefs.map_switch.fallback_styles
  const j = i + delta
  if (j < 0 || j >= list.length) return
  ;[list[i], list[j]] = [list[j], list[i]]
}

const groupedStyles = computed(() =>
  MAP_STYLE_GROUPS
    .map(group => ({ group, styles: MAP_STYLES.filter(s => s.group === group) }))
    .filter(g => g.styles.length > 0),
)

// Le profil édite l'objet complet des préférences (cf. User::DEFAULT_PREFERENCES). Il
// reprend donc le schéma du front, augmenté de la navbar — la seule section que les
// autres consommateurs n'ont pas à lire.
// Seuils athlète : même schéma que `User::DEFAULT_PREFERENCES["athlete"]`. Le serveur
// les assainit (bornes, tri des pesées, datation des seuils manuels).
interface AthleteForm {
  ftp_manual: number | string | null
  lthr_manual: number | string | null
  weights: { date: string; kg: number | string }[]
  // Poids unique d'avant l'historique des pesées (cf. FtpEstimator.weight_kg).
  weight_kg?: number | string | null
}

interface Preferences extends UserPreferences {
  navbar: {
    // `visible` : présent dans la barre de navigation ; `home` : présent comme bouton
    // sur la page d'accueil. Les deux interrupteurs sont indépendants.
    items: { key: string; visible: boolean; home: boolean }[]
  }
}

const props = defineProps<{
  preferences: Preferences & { athlete?: Partial<AthleteForm> }
  defaults: Preferences
  // Sections à afficher (clés : navbar, poi, map, search, navigation, display, sport,
  // climb). Omis ⇒ profil complet. Permet à ProfileDialog de n'exposer que les réglages
  // pertinents selon la page d'où il est ouvert.
  sections?: string[]
}>()

// Vrai si la section doit être affichée (toutes par défaut quand `sections` est omis).
function showSection(key: string): boolean {
  return !props.sections || props.sections.includes(key)
}

// Émis après chaque sauvegarde réussie : permet à un conteneur (ProfileDialog) de
// savoir qu'il faut recharger la page à la fermeture pour appliquer les nouvelles
// préférences. Sans effet sur la page /profile autonome.
const emit = defineEmits<{ saved: [] }>()

// Copie réactive locale : on n'écrit côté serveur qu'à la sauvegarde explicite.
const prefs = reactive<Preferences>(JSON.parse(JSON.stringify(props.preferences)))

// Restaure les valeurs d'origine (par défaut) dans le formulaire, sans toucher
// au compte Strava. L'utilisateur doit ensuite enregistrer pour persister.
function resetToDefaults() {
  if (!window.confirm(t('profile.reset_confirm'))) return
  Object.assign(prefs, JSON.parse(JSON.stringify(props.defaults)))
}

// Anti-déplacement accidentel des sliders au scroll (mobile). Le profil défile dans
// un conteneur scrollable et contient beaucoup de <input type=range> ; sur tactile,
// poser le doigt sur un slider en modifie déjà la valeur (« tap-to-set » natif), même
// quand on ne veut que faire défiler. touch-action: pan-y (cf. <style>) laisse le
// navigateur prendre la main pour le scroll vertical — il émet alors un `pointercancel`
// sur le slider. On mémorise la valeur au contact et on la restaure à ce moment-là,
// donc un scroll qui démarre sur un slider ne le bouge pas. Un vrai tap ou un
// glissement horizontal ne déclenche pas de pointercancel : la valeur est conservée.
// Délégué sur le <form> ; on ne cible que les range, pour ne pas gêner les poignées
// de tri (qui utilisent aussi pointerdown, cf. usePointerSort).
function onRangePointerDown(e: PointerEvent) {
  const el = e.target as HTMLElement
  if (el instanceof HTMLInputElement && el.type === 'range') {
    el.dataset.valueBeforeScroll = el.value
  }
}

function onRangePointerCancel(e: PointerEvent) {
  const el = e.target as HTMLElement
  if (el instanceof HTMLInputElement && el.type === 'range') {
    const prev = el.dataset.valueBeforeScroll
    if (prev !== undefined && el.value !== prev) {
      el.value = prev
      // Resynchronise le v-model : sans cet événement, la copie réactive garderait
      // la valeur du contact alors que l'input a été remis à sa valeur d'avant.
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
}

const saving = ref(false)
const saved = ref(false)
const error = ref<string | null>(null)
let savedTimer: ReturnType<typeof setTimeout> | undefined

function sportIcon(s: Sport): string {
  return s === 'skitour' || s === 'nordic' ? 'fa-person-skiing-nordic' : s === 'snowshoe' ? 'fa-shoe-prints' : s === 'hiking' ? 'fa-person-hiking' : s === 'mtb' ? 'fa-mountain' : 'fa-bicycle'
}

// ─── Sport en cours d'édition ───────────────────────────────────────────────
// Une bonne partie des réglages dépend de la pratique (vitesse, profil de routage, fond
// de carte, seuils de détection de cols, distances d'annonce des virages). Plutôt que de
// répéter chaque champ trois fois, un sélecteur unique choisit le sport dont on édite les
// réglages ; les sections concernées suivent. Amorcé sur le sport par défaut du compte.
const editedSport = ref<Sport>(prefs.display.default_sport)

// Bloc de réglages du sport en cours d'édition.
const sport = computed(() => prefs.sports[editedSport.value])

// ── Vitesse réellement tenue, proposée en un clic ───────────────────────────
// Médiane des vitesses moyennes de tes sorties, applicable au champ « vitesse
// moyenne » du sport édité — le nombre de sorties derrière la médiane est indiqué
// dans l'infobulle, car une médiane sur 2 sorties ne vaut pas une médiane sur 50.
// Comme le reste du formulaire, ça n'écrit rien tant qu'on n'enregistre pas.
const { athlete } = useAthleteState()

// SPEED_STEP doit rester le `step` du champ (cf. template) : la suggestion y est
// alignée pour que le champ reste valide et n'empêche pas l'envoi du formulaire.
const SPEED_STEP = 0.5

const speedSuggestion = computed(() =>
  speedSuggestionFor(athlete.value, editedSport.value, sport.value.speed, SPEED_STEP),
)

function applySpeedSuggestion() {
  if (speedSuggestion.value) sport.value.speed = speedSuggestion.value.speed
}

// Sections dont le contenu dépend du sport : le sélecteur n'apparaît que si l'une d'elles
// est affichée (ProfileDialog peut n'en ouvrir qu'un sous-ensemble).
const PER_SPORT_SECTIONS = ['sport', 'map', 'climb', 'navigation', 'routing']

const showSportPicker = computed(() => PER_SPORT_SECTIONS.some(showSection))

// ─── Onglets ────────────────────────────────────────────────────────────────
// Chaque carte appartient à un onglet. Tout reste monté (v-show) : les réglages non
// affichés sont quand même enregistrés, et l'aperçu MapLibre n'est pas recréé.
const TABS = [
  { key: 'general', icon: 'fa-sliders', sections: ['navbar', 'display'] },
  { key: 'map', icon: 'fa-map', sections: ['poi', 'map', 'search'] },
  { key: 'sport', icon: 'fa-person-biking', sections: ['navigation', 'climb', 'sport'] },
  { key: 'athlete', icon: 'fa-heart-pulse', sections: ['athlete'] },
  { key: 'routing', icon: 'fa-route', sections: ['routing'] },
  { key: 'privacy', icon: 'fa-user-shield', sections: ['privacy'] },
]
// Un onglet n'existe que si au moins une de ses cartes est affichée (ProfileDialog
// n'en ouvre parfois qu'un sous-ensemble) ; un seul onglet ⇒ pas de barre.
const visibleTabs = computed(() => TABS.filter((tab) => tab.sections.some(showSection)))
const activeTab = ref(TABS[0].key)
const currentTab = computed(() => (visibleTabs.value.some((tab) => tab.key === activeTab.value) ? activeTab.value : visibleTabs.value[0]?.key))
const inTab = (section: string): boolean => TABS.find((tab) => tab.sections.includes(section))?.key === currentTab.value

// ─── Athlète : FTP, seuil FC, pesées ────────────────────────────────────────
// Enregistré à part (PATCH /api/athlete, comme FtpPanel et LthrPanel) et non avec les
// préférences : ces valeurs s'éditent aussi sur la page Performances, et renvoyer ici
// l'état chargé à l'ouverture du profil y écraserait ce qui a été saisi entre-temps.
const todayIso = () => new Date().toISOString().slice(0, 10)
// Un compte d'avant l'historique n'a qu'un `weight_kg` : la page Seuils l'utilise pour
// les W/kg et le propose comme première pesée. Le profil fait pareil, sinon les deux
// écrans montreraient des données différentes ; la pesée est datée d'aujourd'hui, à
// corriger avant d'enregistrer si besoin.
function initialWeights(a: Partial<AthleteForm> | undefined): AthleteForm['weights'] {
  const known = a?.weights ?? []
  if (known.length) return known.map((w) => ({ date: w.date, kg: w.kg }))
  return a?.weight_kg != null ? [{ date: todayIso(), kg: a.weight_kg }] : []
}
const athleteForm = reactive<AthleteForm>({
  ftp_manual: props.preferences.athlete?.ftp_manual ?? null,
  lthr_manual: props.preferences.athlete?.lthr_manual ?? null,
  weights: initialWeights(props.preferences.athlete),
})
const athleteSaving = ref(false)
const athleteSaved = ref(false)
const athleteError = ref<string | null>(null)
let athleteSavedTimer: ReturnType<typeof setTimeout> | undefined
function addWeight() { athleteForm.weights.push({ date: todayIso(), kg: '' }) }
function removeWeight(i: number) { athleteForm.weights.splice(i, 1) }

// Estimations automatiques, affichées sous les champs manuels : sans elles, un champ
// vide ne dit pas sur quelle valeur le calcul retombe. Mêmes endpoints que les panneaux
// FTP / seuil FC de la page Performances (payload mis en cache côté serveur) ; best-effort,
// une erreur masque simplement l'indication.
const autoFtp = ref<number | null>(null)
const autoLthr = ref<number | null>(null)
async function loadAutoThresholds() {
  const get = async (url: string) => {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
      return res.ok ? await res.json() : null
    } catch { return null }
  }
  const [ftp, lthr] = await Promise.all([get('/api/performance/ftp'), get('/api/performance/lthr')])
  autoFtp.value = ftp?.auto?.watts ?? null
  autoLthr.value = lthr?.auto?.bpm ?? null
}
onMounted(() => { if (showSection('athlete')) loadAutoThresholds() })

async function saveAthlete() {
  athleteSaving.value = true
  athleteError.value = null
  try {
    // Chaîne vide = « effacer » (repli sur l'auto) côté serveur. On force en chaîne :
    // v-model sur <input type="number"> peut fournir un number (pas de .trim() dessus).
    const body = {
      athlete: {
        ftp_manual: String(athleteForm.ftp_manual ?? '').trim(),
        lthr_manual: String(athleteForm.lthr_manual ?? '').trim(),
        weights: athleteForm.weights
          .filter((w) => w.date && String(w.kg ?? '').trim() !== '')
          .map((w) => ({ date: w.date, kg: String(w.kg).trim() })),
      },
    }
    const res = await fetch('/api/athlete', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken(),
      },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const { athlete } = await res.json()
    // On se réaligne sur les valeurs assainies (tri, bornes, une pesée par jour).
    athleteForm.ftp_manual = athlete.ftp_manual ?? null
    athleteForm.lthr_manual = athlete.lthr_manual ?? null
    athleteForm.weights = (athlete.weights ?? []).map((w: { date: string; kg: number }) => ({ date: w.date, kg: w.kg }))
    athleteSaved.value = true
    if (athleteSavedTimer) clearTimeout(athleteSavedTimer)
    athleteSavedTimer = setTimeout(() => { athleteSaved.value = false }, 2500)
  } catch (e) {
    athleteError.value = (e as Error).message || 'error'
  } finally {
    athleteSaving.value = false
  }
}

// ─── Barre de navigation : ordre et visibilité des menus ────────────────────
// Liste réordonnable par glisser-déposer ; chaque menu peut être masqué via son
// interrupteur. Les icônes reflètent celles de la navbar (cf. NavbarHelper) et les
// libellés réutilisent les clés i18n `nav.*`.
const NAVBAR_ICONS: Record<string, string> = {
  dashboard: 'fa-gauge-high',
  performance: 'fa-trophy',
  routes: 'fa-route',
  new_route: 'fa-map-location-dot',
  free_navigate: 'fa-location-crosshairs',
  chains: 'fa-link',
  training_programs: 'fa-stopwatch',
  friends: 'fa-user-group',
}

function navIcon(key: string): string {
  return NAVBAR_ICONS[key] ?? 'fa-circle'
}

function navLabel(key: string): string {
  return t(`nav.${key}`)
}

const { dragIndex: dragNavIndex, overIndex: dragOverNavIndex, onDown: onNavSortDown } =
  usePointerSort((from, to) => {
    const arr = prefs.navbar.items
    const [moved] = arr.splice(from, 1)
    arr.splice(to, 0, moved)
  })

// ─── Page d'accueil : ordre des blocs ───────────────────────────────────────
// Même glisser-déposer que la navbar. La visibilité de chaque bloc reste réglée
// ailleurs (interrupteurs de la navbar ci-dessus) : ici, seulement l'ordre.
const HOME_BLOCK_ICONS: Record<string, string> = {
  actions: 'fa-rotate',
  chain: 'fa-link',
  plan: 'fa-heart-pulse',
  friends_feed: 'fa-user-group',
  buttons: 'fa-table-cells-large',
}

const { dragIndex: dragHomeIndex, overIndex: dragOverHomeIndex, onDown: onHomeSortDown } =
  usePointerSort((from, to) => {
    const arr = prefs.display.home_order
    const [moved] = arr.splice(from, 1)
    arr.splice(to, 0, moved)
  })

// Alternative au glisser-déposer (surtout utile au doigt) : monte/descend d'un cran.
function moveHomeBlock(i: number, delta: -1 | 1) {
  const arr = prefs.display.home_order
  const j = i + delta
  if (j < 0 || j >= arr.length) return
  const [moved] = arr.splice(i, 1)
  arr.splice(j, 0, moved)
}

// ─── Recherche de lieux : pays privilégiés (ordre = priorité) ───────────────
// Liste réordonnable par glisser-déposer ; chaque pays peut être retiré, et on
// peut en ajouter depuis le sélecteur (pays absents de la liste, triés par nom).
const countryToAdd = ref('')

// Pays sélectionnables = tous ceux pas encore dans la liste, triés par nom localisé.
const availableCountries = computed(() => {
  const chosen = new Set(prefs.search.country_codes)
  return ALL_COUNTRY_CODES
    .filter((cc) => !chosen.has(cc))
    .map((cc) => ({ cc, name: countryName(cc) }))
    .sort((a, b) => a.name.localeCompare(b.name))
})

function addCountry() {
  const cc = countryToAdd.value
  if (cc && !prefs.search.country_codes.includes(cc)) prefs.search.country_codes.push(cc)
  countryToAdd.value = ''
}

function removeCountry(cc: string) {
  const i = prefs.search.country_codes.indexOf(cc)
  if (i !== -1) prefs.search.country_codes.splice(i, 1)
}

const { dragIndex: dragCountryIndex, overIndex: dragOverCountryIndex, onDown: onCountrySortDown } =
  usePointerSort((from, to) => {
    const arr = prefs.search.country_codes
    const [moved] = arr.splice(from, 1)
    arr.splice(to, 0, moved)
  })

async function save() {
  saving.value = true
  error.value = null
  try {
    const res = await fetch('/api/profile/preferences', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken(),
      },
      credentials: 'same-origin',
      // Sans `athlete` : le serveur garde alors les seuils déjà stockés (cf. saveAthlete).
      body: JSON.stringify({ preferences: { ...prefs, athlete: undefined } }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    // On réaligne sur les valeurs assainies renvoyées par le serveur (clamps).
    const { athlete: _athlete, ...assainies } = payload.preferences
    Object.assign(prefs, assainies)
    saved.value = true
    emit('saved')
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => { saved.value = false }, 2500)
  } catch (e) {
    error.value = (e as Error).message || 'error'
  } finally {
    saving.value = false
  }
}

// ─── Aperçu de la navigation ────────────────────────────────────────────────
// Petite carte MapLibre qui reflète en direct les réglages de la section
// Navigation (style, zoom) et se centre sur la position GPS actuelle (repli
// sur la Suisse si la géoloc échoue ou est refusée).
const SWITZERLAND_CENTER: [number, number] = [8.23, 46.8]
// Même inset haut que la caméra de navigation (cf. RouteNavigation.followPadding) :
// ancre le coureur dans le tiers inférieur pour que le cadrage — donc le ressenti du
// zoom — corresponde à ce que l'écran affichera réellement.
const PREVIEW_TOP_PAD_RATIO = 0.45

// Reporte sur l'aperçu le padding caméra de la navigation. Recalculé sur 'resize'
// (la preview a un ratio fixe façon téléphone, donc sa hauteur varie avec la largeur).
function applyPreviewPadding() {
  if (!previewMap) return
  const h = previewMap.getContainer()?.clientHeight || 0
  previewMap.setPadding({ top: Math.round(h * PREVIEW_TOP_PAD_RATIO), bottom: 0, left: 0, right: 0 })
}

// Tracé de démonstration sur l'aperçu : une courte ligne centrée sur la position,
// rendue avec les mêmes couleurs que la navigation (bordure + tracé violet), pour
// que le réglage de largeur soit représentatif. (Re)pose les couches après un
// setStyle (qui efface sources et layers).
function applyPreviewRoute() {
  if (!previewMap) return
  const data = previewRouteFeature(previewCenter)
  if (previewMap.getSource('preview-route')) {
    previewMap.getSource('preview-route').setData(data)
    return
  }
  previewMap.addSource('preview-route', { type: 'geojson', data })
  const w = sport.value.navigation.line_width
  previewMap.addLayer({ id: 'preview-route-border', type: 'line', source: 'preview-route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': 'rgba(0,0,0,0.28)', 'line-width': w + 4 } })
  previewMap.addLayer({ id: 'preview-route-line', type: 'line', source: 'preview-route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': sport.value.navigation.line_color, 'line-width': w, 'line-opacity': sport.value.navigation.line_opacity } })
  applyPreviewTurnMarker()
}

// Pastille orange de changement de direction posée sur l'aperçu (même rendu que la
// navigation), pour visualiser en direct le réglage de taille. (Re)pose la couche
// après un setStyle. La pose au-dessus du tracé.
function applyPreviewTurnMarker() {
  if (!previewMap) return
  // Décalé vers le haut le long du tracé pour ne pas recouvrir la flèche du coureur,
  // posée pile au centre.
  const turnCenter: [number, number] = [previewCenter[0], previewCenter[1] + 0.0004]
  const data = { type: 'Feature' as const, properties: {}, geometry: { type: 'Point' as const, coordinates: turnCenter } }
  if (previewMap.getSource('preview-turn')) {
    previewMap.getSource('preview-turn').setData(data)
    return
  }
  previewMap.addSource('preview-turn', { type: 'geojson', data })
  previewMap.addLayer({ id: 'preview-turn-dot', type: 'circle', source: 'preview-turn', paint: { 'circle-radius': sport.value.navigation.turn_marker_size, 'circle-color': sport.value.navigation.turn_marker_color, 'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff' } })
  addPreviewArrowLayer()
}

// (Re)pose l'image de la flèche et sa couche symbole. Idempotente : on retire d'abord
// l'image et la couche existantes, ce qui permet de recoloriser la flèche à chaud
// (updateImage ne force pas un re-rendu fiable des symboles déjà placés).
function addPreviewArrowLayer() {
  if (!previewMap || !previewMap.getSource('preview-turn')) return
  // Flèche directionnelle (vers la gauche) par-dessus la pastille — même rendu que la
  // navigation (taille fixe), pour juger de la lisibilité selon la taille du marqueur.
  if (previewMap.getLayer('preview-turn-arrow')) previewMap.removeLayer('preview-turn-arrow')
  if (previewMap.hasImage('preview-turn-arrow')) previewMap.removeImage('preview-turn-arrow')
  previewMap.addImage('preview-turn-arrow', createArrowImage(sport.value.navigation.turn_marker_icon_color), { pixelRatio: ARROW_SCALE })
  previewMap.addLayer({
    id: 'preview-turn-arrow',
    type: 'symbol',
    source: 'preview-turn',
    layout: {
      'icon-image': 'preview-turn-arrow',
      'icon-rotate': -90, // pointe vers la gauche (l'image pointe vers le haut)
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      // Proportionnelle à la pastille, un poil plus petite pour tenir dans le cercle.
      'icon-size': sport.value.navigation.turn_marker_size / 15,
    },
  })
}

// Flèche blanche pointant vers le haut, identique à celle de la navigation
// (RouteNavigation.createArrowImage). Suréchantillonnée (ARROW_SCALE×) et enregistrée
// avec pixelRatio = ARROW_SCALE : taille logique 22 px, bitmap net une fois agrandie.
const ARROW_SCALE = 32

function createArrowImage(color: string): ImageData {
  const base = 22
  const size = base * ARROW_SCALE
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.scale(ARROW_SCALE, ARROW_SCALE)
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(base / 2, 1)
  ctx.lineTo(base - 2, base - 2)
  ctx.lineTo(base / 2, base - 7)
  ctx.lineTo(2, base - 2)
  ctx.closePath()
  ctx.fill()
  return ctx.getImageData(0, 0, size, size)
}

// Met à jour à chaud la largeur du tracé de l'aperçu (bordure = tracé + 4 px).
function applyPreviewRouteWidth(w: number) {
  if (!previewMap?.getLayer('preview-route-line')) return
  previewMap.setPaintProperty('preview-route-line', 'line-width', w)
  previewMap.setPaintProperty('preview-route-border', 'line-width', w + 4)
}

// Courte ligne verticale (~150 m) centrée sur un point, pour visualiser le tracé.
function previewRouteFeature(center: [number, number]) {
  const [lng, lat] = center
  const dLat = 0.0007 // ~78 m de part et d'autre
  return {
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'LineString' as const, coordinates: [[lng, lat - dLat], [lng, lat], [lng, lat + dLat]] },
  }
}

const previewEl = ref<HTMLElement | null>(null)
const previewLocating = ref(true)
const previewLocationError = ref(false)

let previewMap: any = null
let previewMarker: any = null
let previewMaplibre: any = null
let previewCenter: [number, number] = SWITZERLAND_CENTER

onMounted(() => { void initPreview() })
// Le conteneur de l'aperçu est en display:none tant que l'onglet Sport est fermé.
watch(currentTab, (tab) => { if (tab === 'sport') void nextTick(() => previewMap?.resize()) })

onBeforeUnmount(() => {
  if (previewMap) { previewMap.remove(); previewMap = null }
})

async function initPreview() {
  previewMaplibre = (await import('maplibre-gl')).default
  await import('maplibre-gl/dist/maplibre-gl.css')

  previewMap = new previewMaplibre.Map({
    container: previewEl.value,
    style: mapStyleFor(prefs.navigation.default_style) as any,
    center: previewCenter,
    zoom: prefs.navigation.zoom,
    pitch: 0,
    attributionControl: false,
    interactive: false,
  })
  previewMap.on('styleimagemissing', (e: any) => {
    previewMap.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) })
  })
  previewMap.on('load', () => { applyPreviewRoute(); applyPreviewPadding() })
  previewMap.on('resize', applyPreviewPadding)

  // Réagit en direct aux réglages : le zoom et la largeur du tracé s'appliquent à
  // chaud ; le changement de style recharge le fond (et replace le marqueur et le
  // tracé).
  watch(() => prefs.navigation.zoom, (z) => previewMap?.setZoom(z))
  // Ces six réglages sont propres au sport : les sources réactives passent par sport.value,
  // donc l'aperçu se met aussi à jour quand on bascule de sport dans le sélecteur.
  watch(() => sport.value.navigation.line_width, applyPreviewRouteWidth)
  watch(() => sport.value.navigation.line_color, (c) => previewMap?.getLayer('preview-route-line') && previewMap.setPaintProperty('preview-route-line', 'line-color', c))
  watch(() => sport.value.navigation.line_opacity, (o) => previewMap?.getLayer('preview-route-line') && previewMap.setPaintProperty('preview-route-line', 'line-opacity', o))
  watch(() => sport.value.navigation.turn_marker_size, (r) => {
    if (previewMap?.getLayer('preview-turn-dot')) previewMap.setPaintProperty('preview-turn-dot', 'circle-radius', r)
    if (previewMap?.getLayer('preview-turn-arrow')) previewMap.setLayoutProperty('preview-turn-arrow', 'icon-size', r / 13)
  })
  watch(() => sport.value.navigation.turn_marker_color, (c) => {
    if (previewMap?.getLayer('preview-turn-dot')) previewMap.setPaintProperty('preview-turn-dot', 'circle-color', c)
  })
  watch(() => sport.value.navigation.turn_marker_icon_color, () => addPreviewArrowLayer())
  watch(() => prefs.navigation.default_style, (id) => {
    previewMap?.setStyle(mapStyleFor(id), { diff: false })
    previewMap?.once('style.load', () => { applyPreviewRoute() })
  })

  locatePreview()
}

function locatePreview() {
  if (!('geolocation' in navigator)) { previewLocating.value = false; previewLocationError.value = true; return }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      previewLocating.value = false
      previewLocationError.value = false
      previewCenter = [pos.coords.longitude, pos.coords.latitude]
      previewMap?.setCenter(previewCenter)
      placePreviewMarker(previewCenter)
      applyPreviewRoute()
    },
    () => { previewLocating.value = false; previewLocationError.value = true },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
  )
}

function placePreviewMarker(coords: [number, number]) {
  if (!previewMap) return
  if (previewMarker) { previewMarker.setLngLat(coords); return }
  const el = document.createElement('div')
  el.className = 'nav-preview-arrow'
  el.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 2 L20 21 L12 16 L4 21 Z" fill="#4285f4" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
  previewMarker = new previewMaplibre.Marker({ element: el, anchor: 'center' }).setLngLat(coords).addTo(previewMap)
}
</script>

<template>
  <form class="user-profile" @submit.prevent="save" @pointerdown="onRangePointerDown" @pointercancel="onRangePointerCancel">
    <ul v-if="visibleTabs.length > 1" class="nav nav-tabs profile-tabs mb-3" role="tablist">
      <li v-for="tab in visibleTabs" :key="tab.key" class="nav-item" role="presentation">
        <button
          type="button"
          class="nav-link"
          :class="{ active: currentTab === tab.key }"
          role="tab"
          :aria-selected="currentTab === tab.key"
          @click="activeTab = tab.key"
        >
          <i :class="`fa-solid ${tab.icon} me-1`" aria-hidden="true"></i>{{ t(`profile.tabs.${tab.key}`) }}
        </button>
      </li>
    </ul>

    <!-- Sport dont on édite les réglages : pilote toutes les sections qui en dépendent -->
    <section v-if="showSportPicker" v-show="currentTab === 'sport' || currentTab === 'routing'" class="card mb-3 shadow-sm sport-picker">
      <div class="card-body py-2">
        <div class="d-flex flex-wrap align-items-center gap-2">
          <span class="text-muted small fw-semibold me-1">{{ t('profile.sport.picker') }}</span>
          <div class="d-flex flex-column gap-1">
            <div v-for="season in SPORT_SEASONS" :key="season.key" class="d-flex align-items-center gap-2">
              <span class="text-muted small season-label">{{ t(`routes.season_${season.key}`) }}</span>
              <div class="btn-group" role="group" :aria-label="t(`routes.season_${season.key}`)">
                <button
                  v-for="s in season.sports"
                  :key="s"
                  type="button"
                  class="btn btn-sm"
                  :class="editedSport === s ? 'btn-primary' : 'btn-outline-secondary'"
                  @click="editedSport = s"
                >
                  <i :class="`fa-solid ${sportIcon(s)} me-1`" aria-hidden="true"></i>
                  {{ t(`profile.display.sport_${s}`) }}
                </button>
              </div>
            </div>
          </div>
        </div>
        <p class="text-muted small mb-0 mt-2">{{ t('profile.sport.picker_help') }}</p>
      </div>
    </section>

    <!-- Page d'accueil : ordre des blocs -->
    <section v-if="showSection('navbar')" v-show="inTab('navbar')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-house text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.home_order.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.home_order.help') }}</p>
        <ul class="navbar-items list-unstyled mb-0">
          <li
            v-for="(key, i) in prefs.display.home_order"
            :key="key"
            class="navbar-item"
            :class="{ dragging: dragHomeIndex === i, dragover: dragOverHomeIndex === i && dragHomeIndex !== i }"
            :data-sort-index="i"
          >
            <i
              class="fa-solid fa-grip-vertical navbar-item-grip"
              aria-hidden="true"
              @pointerdown="onHomeSortDown(i, $event)"
            ></i>
            <i class="fa-solid navbar-item-icon" :class="HOME_BLOCK_ICONS[key] ?? 'fa-circle'" aria-hidden="true"></i>
            <span class="navbar-item-label">{{ t(`profile.home_order.${key}`) }}</span>
            <div class="btn-group btn-group-sm ms-auto">
              <button
                type="button"
                class="btn btn-outline-secondary"
                :disabled="i === 0"
                :title="t('profile.home_order.move_up')"
                :aria-label="t('profile.home_order.move_up')"
                @click="moveHomeBlock(i, -1)"
              ><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
              <button
                type="button"
                class="btn btn-outline-secondary"
                :disabled="i === prefs.display.home_order.length - 1"
                :title="t('profile.home_order.move_down')"
                :aria-label="t('profile.home_order.move_down')"
                @click="moveHomeBlock(i, 1)"
              ><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>
            </div>
          </li>
        </ul>
      </div>
    </section>

    <!-- Barre de navigation : ordre et visibilité des menus -->
    <section v-if="showSection('navbar')" v-show="inTab('navbar')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-bars text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.navbar.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.navbar.help') }}</p>
        <ul class="navbar-items list-unstyled mb-0">
          <li
            v-for="(item, i) in prefs.navbar.items"
            :key="item.key"
            class="navbar-item"
            :class="{
              dragging: dragNavIndex === i,
              dragover: dragOverNavIndex === i && dragNavIndex !== i,
              hidden: !item.visible,
            }"
            :data-sort-index="i"
          >
            <i
              class="fa-solid fa-grip-vertical navbar-item-grip"
              aria-hidden="true"
              @pointerdown="onNavSortDown(i, $event)"
            ></i>
            <i class="fa-solid navbar-item-icon" :class="navIcon(item.key)" aria-hidden="true"></i>
            <span class="navbar-item-label">{{ navLabel(item.key) }}</span>
            <div class="navbar-item-toggles ms-auto">
              <div class="form-check form-switch m-0">
                <input
                  :id="`navbar-${item.key}`"
                  v-model="item.visible"
                  class="form-check-input"
                  type="checkbox"
                  role="switch"
                  :aria-label="t('profile.navbar.toggle')"
                >
                <label class="form-check-label navbar-toggle-label" :for="`navbar-${item.key}`">
                  <i class="fa-solid fa-bars" aria-hidden="true"></i>
                  <span>{{ t('profile.navbar.in_navbar') }}</span>
                </label>
              </div>
              <div class="form-check form-switch m-0">
                <input
                  :id="`navbar-home-${item.key}`"
                  v-model="item.home"
                  class="form-check-input"
                  type="checkbox"
                  role="switch"
                  :aria-label="t('profile.navbar.toggle_home')"
                >
                <label class="form-check-label navbar-toggle-label" :for="`navbar-home-${item.key}`">
                  <i class="fa-solid fa-house" aria-hidden="true"></i>
                  <span>{{ t('profile.navbar.on_home') }}</span>
                </label>
              </div>
              <!-- Le menu « chaînes » porte un réglage de plus : le widget de cirage sur
                   l'accueil, distinct du bouton d'accès à la page (interrupteur ci-dessus). -->
              <div v-if="item.key === 'chains'" class="form-check form-switch m-0">
                <input
                  id="navbar-chain-widget"
                  v-model="prefs.display.show_chain_widget"
                  class="form-check-input"
                  type="checkbox"
                  role="switch"
                  :aria-label="t('profile.display.show_chain_widget')"
                >
                <label
                  class="form-check-label navbar-toggle-label"
                  for="navbar-chain-widget"
                  :title="t('profile.navbar.chain_widget_hint')"
                >
                  <i class="fa-solid fa-link" aria-hidden="true"></i>
                  <span>{{ t('profile.navbar.chain_widget') }}</span>
                </label>
              </div>
              <!-- De même, le menu « performance » porte le widget « plan du jour » sur
                   l'accueil, distinct du bouton d'accès à la page (interrupteur ci-dessus). -->
              <div v-if="item.key === 'performance'" class="form-check form-switch m-0">
                <input
                  id="navbar-performance-widget"
                  v-model="prefs.display.show_performance_widget"
                  class="form-check-input"
                  type="checkbox"
                  role="switch"
                  :aria-label="t('profile.display.show_performance_widget')"
                >
                <label
                  class="form-check-label navbar-toggle-label"
                  for="navbar-performance-widget"
                  :title="t('profile.navbar.performance_widget_hint')"
                >
                  <i class="fa-solid fa-heart-pulse" aria-hidden="true"></i>
                  <span>{{ t('profile.navbar.performance_widget') }}</span>
                </label>
              </div>
              <!-- Idem pour « friends » : les activités des amis sur l'accueil. -->
              <div v-if="item.key === 'friends'" class="form-check form-switch m-0">
                <input
                  id="navbar-friends-feed"
                  v-model="prefs.display.show_friends_feed"
                  class="form-check-input"
                  type="checkbox"
                  role="switch"
                  :aria-label="t('profile.display.show_friends_feed')"
                >
                <label
                  class="form-check-label navbar-toggle-label"
                  for="navbar-friends-feed"
                  :title="t('profile.navbar.friends_feed_hint')"
                >
                  <i class="fa-solid fa-user-group" aria-hidden="true"></i>
                  <span>{{ t('profile.navbar.friends_feed') }}</span>
                </label>
              </div>
            </div>
          </li>
        </ul>
      </div>
    </section>

    <!-- Points d'intérêt -->
    <section v-if="showSection('poi')" v-show="inTab('poi')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-location-dot text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.poi.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.poi.help') }}</p>
        <div
          v-for="cat in POI_CATEGORIES"
          :key="cat.key"
          class="form-check form-switch mb-2"
        >
          <input :id="`poi-${cat.key}`" v-model="prefs.points_of_interest[cat.prefField]" class="form-check-input" type="checkbox">
          <label class="form-check-label" :for="`poi-${cat.key}`">
            <i class="fa-solid me-1" :class="cat.icon" :style="{ color: cat.color }" aria-hidden="true"></i>{{ t(`profile.poi.${cat.labelKey}`) }}
          </label>
        </div>
        <label for="poi-radius" class="form-label mb-1 mt-2">
          {{ t('profile.poi.radius') }} : <strong>{{ prefs.points_of_interest.radius_m }} m</strong>
        </label>
        <input id="poi-radius" v-model.number="prefs.points_of_interest.radius_m" type="range" class="form-range" min="200" max="5000" step="100">
        <label for="poi-alert" class="form-label mb-1 mt-2">
          {{ t('profile.poi.alert') }} : <strong>{{ prefs.points_of_interest.alert_m }} m</strong>
        </label>
        <p class="text-muted small mb-1">{{ t('profile.poi.alert_help') }}</p>
        <input id="poi-alert" v-model.number="prefs.points_of_interest.alert_m" type="range" class="form-range" min="20" max="1000" step="10">
      </div>
    </section>

    <!-- Type de carte -->
    <section v-if="showSection('map')" v-show="inTab('map')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-map text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.map.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.map.help') }}</p>
        <div class="d-flex flex-column gap-3">
          <div v-for="g in groupedStyles" :key="g.group" class="card map-style-group">
            <div class="card-body p-2">
              <h3 class="h6 text-muted text-uppercase small fw-semibold mb-2 px-1">
                {{ t(`profile.map.group_${g.group}`) }}
              </h3>
              <div class="d-flex flex-wrap gap-2">
                <label
                  v-for="style in g.styles"
                  :key="style.id"
                  class="map-style-option"
                  :class="{ active: prefs.map_switch.default_style === style.id }"
                >
                  <input v-model="prefs.map_switch.default_style" class="visually-hidden" type="radio" name="map-style" :value="style.id">
                  <i :class="`fa-solid ${style.icon}`" aria-hidden="true"></i>
                  <span>{{ t(`profile.map.style_${style.id}`) }}</span>
                  <small class="map-style-desc text-body-secondary">{{ t(`strava.map_style_desc_${style.id}`) }}</small>
                </label>
              </div>
            </div>
          </div>
        </div>
        <div class="mt-3">
          <label class="form-label mb-1">{{ t('profile.map.fallback_title') }}</label>
          <p class="text-muted small mb-2">{{ t('profile.map.fallback_help') }}</p>
          <div v-for="(_, i) in prefs.map_switch.fallback_styles" :key="i" class="input-group mb-2">
            <span class="input-group-text">{{ i + 1 }}</span>
            <select v-model="prefs.map_switch.fallback_styles[i]" class="form-select">
              <optgroup v-for="g in groupedStyles" :key="g.group" :label="t(`profile.map.group_${g.group}`)">
                <option v-for="style in g.styles" :key="style.id" :value="style.id"
                  :disabled="style.id === prefs.map_switch.default_style || ((prefs.map_switch.fallback_styles as string[]).includes(style.id) && prefs.map_switch.fallback_styles[i] !== style.id)">
                  {{ MAP_STYLE_GROUP_FLAG[g.group] }} {{ t(`profile.map.group_${g.group}`) }} · {{ t(`profile.map.style_${style.id}`) }}
                </option>
              </optgroup>
            </select>
            <button type="button" class="btn btn-outline-secondary" :disabled="i === 0" :aria-label="t('profile.map.fallback_up')" @click="moveFallback(i, -1)"><i class="fa-solid fa-arrow-up" aria-hidden="true"></i></button>
            <button type="button" class="btn btn-outline-secondary" :disabled="i === prefs.map_switch.fallback_styles.length - 1" :aria-label="t('profile.map.fallback_down')" @click="moveFallback(i, 1)"><i class="fa-solid fa-arrow-down" aria-hidden="true"></i></button>
            <button type="button" class="btn btn-outline-danger" :aria-label="t('profile.map.fallback_remove')" @click="prefs.map_switch.fallback_styles.splice(i, 1)"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
          </div>
          <button type="button" class="btn btn-sm btn-outline-primary" :disabled="!nextFallbackCandidate || prefs.map_switch.fallback_styles.length >= 4" @click="addFallback">
            <i class="fa-solid fa-plus" aria-hidden="true"></i> {{ t('profile.map.fallback_add') }}
          </button>
          <div class="form-check form-switch mt-2">
            <input id="map-auto-switch" v-model="prefs.map_switch.auto_switch" class="form-check-input" type="checkbox" role="switch" :disabled="!prefs.map_switch.fallback_styles.length">
            <label for="map-auto-switch" class="form-check-label">{{ t('profile.map.auto_switch') }}</label>
          </div>
          <p class="text-muted small mb-0">{{ t('profile.map.auto_switch_help') }}</p>
          <div class="form-check form-switch mt-3">
            <input id="nav-auto-map-style" v-model="prefs.navigation.auto_map_style" class="form-check-input" type="checkbox" role="switch">
            <label for="nav-auto-map-style" class="form-check-label">{{ t('profile.map.nav_auto_style') }}</label>
          </div>
          <p class="text-muted small mb-0">{{ t('profile.map.nav_auto_style_help') }}</p>
        </div>
      </div>
    </section>

    <!-- Recherche de lieux : pays privilégiés -->
    <section v-if="showSection('search')" v-show="inTab('search')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-magnifying-glass text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.search.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.search.help') }}</p>

        <ul v-if="prefs.search.country_codes.length" class="country-list list-unstyled mb-3">
          <li
            v-for="(cc, i) in prefs.search.country_codes"
            :key="cc"
            class="country-item"
            :class="{ dragging: dragCountryIndex === i, dragover: dragOverCountryIndex === i && dragCountryIndex !== i }"
            :data-sort-index="i"
          >
            <i
              class="fa-solid fa-grip-vertical country-grip"
              aria-hidden="true"
              @pointerdown="onCountrySortDown(i, $event)"
            ></i>
            <span class="country-rank">{{ i + 1 }}</span>
            <span class="country-flag" aria-hidden="true">{{ countryFlag(cc) }}</span>
            <span class="country-name">{{ countryName(cc) }}</span>
            <button
              type="button"
              class="btn btn-sm btn-link text-danger country-remove p-0"
              :aria-label="t('profile.search.remove')"
              :title="t('profile.search.remove')"
              @click="removeCountry(cc)"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </li>
        </ul>
        <p v-else class="text-muted small fst-italic mb-3">{{ t('profile.search.empty') }}</p>

        <div class="d-flex align-items-center gap-2 mb-3" style="max-width: 360px;">
          <select v-model="countryToAdd" class="form-select form-select-sm" @change="addCountry">
            <option value="">{{ t('profile.search.add_placeholder') }}</option>
            <option v-for="c in availableCountries" :key="c.cc" :value="c.cc">
              {{ countryFlag(c.cc) }} {{ c.name }}
            </option>
          </select>
        </div>

        <div class="form-check form-switch mb-1">
          <input id="search-worldwide" v-model="prefs.search.worldwide_fallback" class="form-check-input" type="checkbox">
          <label class="form-check-label" for="search-worldwide">{{ t('profile.search.worldwide_fallback') }}</label>
        </div>
        <p class="text-muted small mb-0">
          <i class="fa-solid fa-circle-info me-1" aria-hidden="true"></i>{{ t('profile.search.worldwide_help') }}
        </p>
      </div>
    </section>

    <!-- Navigation (mode GPS) -->
    <section v-if="showSection('navigation')" v-show="inTab('navigation')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-location-arrow text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.navigation.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.navigation.help') }}</p>

        <!-- Apparence : tous les réglages que l'aperçu reflète (fond de carte, zoom,
             tracé, indicateurs), gardés à côté de lui. En grand écran l'aperçu occupe
             une colonne collante à droite pour rester visible pendant qu'on les ajuste ;
             en dessous du seuil, il se replace sous les contrôles. -->
        <div class="nav-appearance">
          <div class="nav-appearance-controls">
            <!-- Fond de carte de la navigation -->
            <div class="d-flex flex-column gap-3 mb-3">
              <div v-for="g in groupedStyles" :key="g.group" class="card map-style-group">
                <div class="card-body p-2">
                  <h3 class="h6 text-muted text-uppercase small fw-semibold mb-2 px-1">
                    {{ t(`profile.map.group_${g.group}`) }}
                  </h3>
                  <div class="d-flex flex-wrap gap-2">
                    <label
                      v-for="style in g.styles"
                      :key="style.id"
                      class="map-style-option"
                      :class="{ active: prefs.navigation.default_style === style.id }"
                    >
                      <input v-model="prefs.navigation.default_style" class="visually-hidden" type="radio" name="nav-map-style" :value="style.id">
                      <i :class="`fa-solid ${style.icon}`" aria-hidden="true"></i>
                      <span>{{ t(`profile.map.style_${style.id}`) }}</span>
                      <small class="map-style-desc text-body-secondary">{{ t(`strava.map_style_desc_${style.id}`) }}</small>
                    </label>
                  </div>
                </div>
              </div>
            </div>
            <div class="row g-3">
              <div class="col-sm-6">
                <label for="nav-zoom" class="form-label mb-1">
                  {{ t('profile.navigation.zoom') }} : <strong>{{ prefs.navigation.zoom }}</strong>
                </label>
                <input id="nav-zoom" v-model.number="prefs.navigation.zoom" type="range" class="form-range" min="14" max="40" step="0.5">
              </div>
            </div>

            <hr class="my-3">
            <h3 class="h6 text-muted text-uppercase small fw-semibold mb-2">
              <i class="fa-solid fa-pen-ruler me-1" aria-hidden="true"></i>{{ t('profile.navigation.line_title') }}
            </h3>
            <p class="text-muted small mb-3">{{ t('profile.navigation.line_help') }}</p>
            <div class="row g-3">
              <div class="col-sm-6">
                <label for="nav-line-width" class="form-label mb-1">
                  {{ t('profile.navigation.line_width') }} : <strong>{{ sport.navigation.line_width }} px</strong>
                </label>
                <input id="nav-line-width" v-model.number="sport.navigation.line_width" type="range" class="form-range" min="2" max="200" step="1">
              </div>
              <div class="col-sm-6">
                <label for="nav-line-color" class="form-label mb-1">{{ t('profile.navigation.line_color') }}</label>
                <input id="nav-line-color" v-model="sport.navigation.line_color" type="color" class="form-control form-control-color">
              </div>
              <div class="col-sm-6">
                <label for="nav-line-opacity" class="form-label mb-1">
                  {{ t('profile.navigation.line_opacity') }} : <strong>{{ Math.round(sport.navigation.line_opacity * 100) }} %</strong>
                </label>
                <input id="nav-line-opacity" v-model.number="sport.navigation.line_opacity" type="range" class="form-range" min="0.1" max="1" step="0.1">
              </div>
              <div class="col-sm-6">
                <label for="nav-turn-marker-size" class="form-label mb-1">
                  {{ t('profile.navigation.turn_marker_size') }} : <strong>{{ sport.navigation.turn_marker_size }} px</strong>
                </label>
                <input id="nav-turn-marker-size" v-model.number="sport.navigation.turn_marker_size" type="range" class="form-range" min="5" max="200" step="1">
              </div>
              <div class="col-sm-6">
                <label for="nav-turn-marker-color" class="form-label mb-1">{{ t('profile.navigation.turn_marker_color') }}</label>
                <input id="nav-turn-marker-color" v-model="sport.navigation.turn_marker_color" type="color" class="form-control form-control-color">
              </div>
              <div class="col-sm-6">
                <label for="nav-turn-marker-icon-color" class="form-label mb-1">{{ t('profile.navigation.turn_marker_icon_color') }}</label>
                <input id="nav-turn-marker-icon-color" v-model="sport.navigation.turn_marker_icon_color" type="color" class="form-control form-control-color">
              </div>
            </div>
          </div>

          <!-- Aperçu en direct : reflète tous les réglages de la colonne de gauche -->
          <div class="nav-appearance-preview">
            <label class="form-label mb-1">{{ t('profile.navigation.preview') }}</label>
            <p class="text-muted small mb-2">{{ t('profile.navigation.preview_help') }}</p>
            <div class="nav-preview">
              <div ref="previewEl" class="nav-preview-map"></div>
              <div v-if="previewLocating" class="nav-preview-overlay text-muted">
                <i class="fa-solid fa-spinner fa-spin me-2" aria-hidden="true"></i>{{ t('profile.navigation.locating') }}
              </div>
              <div v-else-if="previewLocationError" class="nav-preview-badge">
                <i class="fa-solid fa-location-crosshairs me-1" aria-hidden="true"></i>{{ t('profile.navigation.location_error') }}
              </div>
            </div>
          </div>
        </div>

        <hr class="my-3">
        <!-- Comportement pendant la navigation : réglages sans effet sur l'aperçu -->
        <div class="row g-3">
          <div class="col-12">
            <div class="form-check form-switch">
              <input id="nav-show-climb-card" v-model="prefs.navigation.show_climb_card" class="form-check-input" type="checkbox" role="switch">
              <label for="nav-show-climb-card" class="form-check-label">{{ t('profile.navigation.show_climb_card') }}</label>
            </div>
            <p class="text-muted small mb-0">{{ t('profile.navigation.show_climb_card_help') }}</p>
          </div>
          <div class="col-12">
            <div class="form-check form-switch">
              <input id="nav-auto-reroute" v-model="prefs.navigation.auto_reroute" class="form-check-input" type="checkbox" role="switch">
              <label for="nav-auto-reroute" class="form-check-label">{{ t('profile.navigation.auto_reroute') }}</label>
            </div>
            <p class="text-muted small mb-0">{{ t('profile.navigation.auto_reroute_help') }}</p>
          </div>
          <div v-if="prefs.navigation.auto_reroute" class="col-sm-6">
            <label for="nav-auto-reroute-cooldown" class="form-label mb-1">
              {{ t('profile.navigation.auto_reroute_cooldown_s') }} : <strong>{{ prefs.navigation.auto_reroute_cooldown_s }} s</strong>
            </label>
            <input id="nav-auto-reroute-cooldown" v-model.number="prefs.navigation.auto_reroute_cooldown_s" type="range" class="form-range" min="3" max="120" step="1">
            <p class="text-muted small mb-0">{{ t('profile.navigation.auto_reroute_cooldown_s_help') }}</p>
          </div>
          <div class="col-sm-6">
            <label for="nav-sound-volume" class="form-label mb-1">
              <i class="fa-solid fa-volume-high me-1" aria-hidden="true"></i>{{ t('profile.navigation.sound_volume') }} : <strong>{{ prefs.navigation.sound_volume }} %</strong>
            </label>
            <input id="nav-sound-volume" v-model.number="prefs.navigation.sound_volume" type="range" class="form-range" min="0" max="200" step="5">
          </div>
          <div class="col-sm-6">
            <label for="nav-fps" class="form-label mb-1">
              {{ t('profile.navigation.nav_fps') }} : <strong>{{ prefs.navigation.nav_fps }} fps</strong>
            </label>
            <input id="nav-fps" v-model.number="prefs.navigation.nav_fps" type="range" class="form-range" min="0.5" max="60" step="0.5">
          </div>
        </div>

        <hr class="my-3">
        <h3 class="h6 text-muted text-uppercase small fw-semibold mb-3">
          <i class="fa-solid fa-turn-right me-1" aria-hidden="true"></i>{{ t('profile.navigation.turns_title') }}
        </h3>
        <p class="text-muted small mb-3">{{ t('profile.navigation.turns_help') }}</p>
        <div class="row g-3">
          <div class="col-sm-6">
            <label for="nav-turn-alert" class="form-label mb-1">
              {{ t('profile.navigation.turn_alert_m') }} : <strong>{{ sport.navigation.turn_alert_m }} m</strong>
            </label>
            <input id="nav-turn-alert" v-model.number="sport.navigation.turn_alert_m" type="range" class="form-range" min="20" max="500" step="10">
          </div>
          <div class="col-sm-6">
            <label for="nav-turn-hint" class="form-label mb-1">
              {{ t('profile.navigation.turn_hint_m') }} : <strong>{{ sport.navigation.turn_hint_m }} m</strong>
            </label>
            <input id="nav-turn-hint" v-model.number="sport.navigation.turn_hint_m" type="range" class="form-range" min="20" max="500" step="10">
          </div>
          <div class="col-sm-6">
            <label for="nav-turn-urgent" class="form-label mb-1">
              {{ t('profile.navigation.turn_urgent_m') }} : <strong>{{ sport.navigation.turn_urgent_m }} m</strong>
            </label>
            <input id="nav-turn-urgent" v-model.number="sport.navigation.turn_urgent_m" type="range" class="form-range" min="5" max="50" step="1">
          </div>
          <div class="col-sm-6">
            <div class="border rounded p-2 h-100">
              <div class="fw-semibold small mb-2">{{ t('profile.navigation.turn_repeat_far_title') }}</div>
              <label for="nav-turn-repeat-count" class="form-label mb-1">
                {{ t('profile.navigation.turn_repeat_count') }} : <strong>{{ sport.navigation.turn_repeat_count }}×</strong>
              </label>
              <input id="nav-turn-repeat-count" v-model.number="sport.navigation.turn_repeat_count" type="range" class="form-range" min="1" max="10" step="1">
              <div class="form-check mt-2 mb-1">
                <input id="nav-turn-repeat-enabled" v-model="sport.navigation.turn_repeat" type="checkbox" class="form-check-input">
                <label for="nav-turn-repeat-enabled" class="form-check-label">{{ t('profile.navigation.turn_repeat_enabled') }}</label>
              </div>
              <label for="nav-turn-repeat" class="form-label mb-1">
                {{ t('profile.navigation.turn_repeat_ms') }} : <strong>{{ (sport.navigation.turn_repeat_ms / 1000).toFixed(1) }} s</strong>
              </label>
              <input id="nav-turn-repeat" v-model.number="sport.navigation.turn_repeat_ms" type="range" class="form-range" min="500" max="10000" step="500" :disabled="!sport.navigation.turn_repeat">
            </div>
          </div>
          <div class="col-sm-6">
            <div class="border rounded p-2 h-100">
              <div class="fw-semibold small mb-2">{{ t('profile.navigation.turn_repeat_near_title') }}</div>
              <label for="nav-turn-repeat-urgent-count" class="form-label mb-1">
                {{ t('profile.navigation.turn_repeat_count') }} : <strong>{{ sport.navigation.turn_repeat_urgent_count }}×</strong>
              </label>
              <input id="nav-turn-repeat-urgent-count" v-model.number="sport.navigation.turn_repeat_urgent_count" type="range" class="form-range" min="1" max="10" step="1">
              <div class="form-check mt-2 mb-1">
                <input id="nav-turn-repeat-urgent-enabled" v-model="sport.navigation.turn_repeat_urgent" type="checkbox" class="form-check-input">
                <label for="nav-turn-repeat-urgent-enabled" class="form-check-label">{{ t('profile.navigation.turn_repeat_enabled') }}</label>
              </div>
              <label for="nav-turn-repeat-urgent" class="form-label mb-1">
                {{ t('profile.navigation.turn_repeat_ms') }} : <strong>{{ (sport.navigation.turn_repeat_urgent_ms / 1000).toFixed(1) }} s</strong>
              </label>
              <input id="nav-turn-repeat-urgent" v-model.number="sport.navigation.turn_repeat_urgent_ms" type="range" class="form-range" min="500" max="10000" step="500" :disabled="!sport.navigation.turn_repeat_urgent">
            </div>
          </div>
          <div class="col-sm-6">
            <label for="nav-turn-now" class="form-label mb-1">
              {{ t('profile.navigation.turn_now_m') }} : <strong>{{ sport.navigation.turn_now_m }} m</strong>
            </label>
            <input id="nav-turn-now" v-model.number="sport.navigation.turn_now_m" type="range" class="form-range" min="0" max="50" step="1">
          </div>
          <div class="col-sm-6">
            <label for="nav-turn-green-hold" class="form-label mb-1">
              {{ t('profile.navigation.turn_green_hold_m') }} : <strong>{{ sport.navigation.turn_green_hold_m }} m</strong>
            </label>
            <input id="nav-turn-green-hold" v-model.number="sport.navigation.turn_green_hold_m" type="range" class="form-range" min="0" max="500" step="10">
          </div>
          <div class="col-sm-6">
            <label for="nav-turn-green-hold-s" class="form-label mb-1">
              {{ t('profile.navigation.turn_green_hold_s') }} : <strong>{{ sport.navigation.turn_green_hold_s }} s</strong>
            </label>
            <input id="nav-turn-green-hold-s" v-model.number="sport.navigation.turn_green_hold_s" type="range" class="form-range" min="2" max="60" step="1">
          </div>
        </div>
      </div>
    </section>

    <!-- Préférences d'affichage -->
    <section v-if="showSection('display')" v-show="inTab('display')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-eye text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.display.title') }}</h2>
      </div>
      <div class="card-body">
        <div class="row g-3 mb-1">
          <div class="col-sm-6">
            <label for="disp-sport" class="form-label">{{ t('profile.display.default_sport') }}</label>
            <select id="disp-sport" v-model="prefs.display.default_sport" class="form-select">
              <option v-for="s in SPORTS" :key="s" :value="s">{{ t(`profile.display.sport_${s}`) }}</option>
            </select>
          </div>
        </div>
        <hr class="my-3">
        <div class="form-check form-switch mb-2">
          <input id="disp-grade" v-model="prefs.display.show_grade_colors" class="form-check-input" type="checkbox">
          <label class="form-check-label" for="disp-grade">{{ t('profile.display.show_grade_colors') }}</label>
        </div>
        <div class="form-check form-switch">
          <input id="disp-elev" v-model="prefs.display.show_elevation_chart" class="form-check-input" type="checkbox">
          <label class="form-check-label" for="disp-elev">{{ t('profile.display.show_elevation_chart') }}</label>
        </div>
      </div>
    </section>

    <!-- Athlète : FTP, seuil FC et pesées -->
    <section v-if="showSection('athlete')" v-show="inTab('athlete')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-heart-pulse text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.athlete.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small">{{ t('profile.athlete.help') }}</p>
        <div class="row g-3 mb-3">
          <div class="col-12 col-sm-6">
            <label for="athlete-ftp" class="form-label">{{ t('profile.athlete.ftp') }}</label>
            <div class="input-group">
              <input id="athlete-ftp" v-model="athleteForm.ftp_manual" type="number" class="form-control" min="50" max="600" step="1" :placeholder="t('profile.athlete.auto')">
              <span class="input-group-text">W</span>
            </div>
            <div class="form-text">
              {{ t('profile.athlete.ftp_hint') }}
              <strong v-if="autoFtp != null">{{ t('profile.athlete.auto_value', { value: `${Math.round(autoFtp)} W` }) }}</strong>
              <span v-else>{{ t('profile.athlete.auto_none') }}</span>
            </div>
          </div>
          <div class="col-12 col-sm-6">
            <label for="athlete-lthr" class="form-label">{{ t('profile.athlete.lthr') }}</label>
            <div class="input-group">
              <input id="athlete-lthr" v-model="athleteForm.lthr_manual" type="number" class="form-control" min="100" max="220" step="1" :placeholder="t('profile.athlete.auto')">
              <span class="input-group-text">bpm</span>
            </div>
            <div class="form-text">
              {{ t('profile.athlete.lthr_hint') }}
              <strong v-if="autoLthr != null">{{ t('profile.athlete.auto_value', { value: `${Math.round(autoLthr)} bpm` }) }}</strong>
              <span v-else>{{ t('profile.athlete.auto_none') }}</span>
            </div>
          </div>
        </div>

        <h3 class="h6 text-muted text-uppercase small fw-semibold mb-2">{{ t('profile.athlete.weights') }}</h3>
        <p v-if="!athleteForm.weights.length" class="text-muted small mb-2">{{ t('profile.athlete.weights_none') }}</p>
        <div v-for="(w, i) in athleteForm.weights" :key="i" class="input-group mb-1 athlete-weight-row">
          <input v-model="w.date" type="date" class="form-control" :aria-label="t('profile.athlete.weight_date')">
          <input v-model="w.kg" type="number" class="form-control" min="30" max="250" step="0.1" :aria-label="t('profile.athlete.weight_kg')">
          <span class="input-group-text">kg</span>
          <button type="button" class="btn btn-outline-secondary" :title="t('profile.athlete.weight_remove')" @click="removeWeight(i)">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </div>
        <button type="button" class="btn btn-sm btn-link px-0" @click="addWeight">
          <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>{{ t('profile.athlete.weight_add') }}
        </button>
        <div class="form-text">{{ t('profile.athlete.weights_hint') }}</div>
        <div class="d-flex align-items-center gap-3 mt-3">
          <button type="button" class="btn btn-primary" :disabled="athleteSaving" @click="saveAthlete">
            <span v-if="athleteSaving" class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>{{ t('profile.athlete.save') }}
          </button>
          <span v-if="athleteSaved" class="text-success small"><i class="fa-solid fa-check me-1" aria-hidden="true"></i>{{ t('profile.athlete.saved') }}</span>
          <span v-if="athleteError" class="text-danger small">{{ athleteError }}</span>
        </div>
      </div>
    </section>

    <!-- Confidentialité -->
    <section v-if="showSection('privacy')" v-show="inTab('privacy')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-user-shield text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.privacy.title') }}</h2>
      </div>
      <div class="card-body">
        <div class="mb-3">
          <label for="friends-visibility" class="form-label">{{ t('friends.default_visibility') }}</label>
          <select id="friends-visibility" v-model="prefs.friends.default_visibility" class="form-select">
            <option value="private">{{ t('friends.default_visibility_private') }}</option>
            <option value="friends">{{ t('friends.default_visibility_friends') }}</option>
          </select>
          <div class="form-text">{{ t('friends.default_visibility_hint') }}</div>
        </div>
        <div class="form-check form-switch">
          <input id="friends-discoverable" v-model="prefs.friends.discoverable" class="form-check-input" type="checkbox" role="switch">
          <label for="friends-discoverable" class="form-check-label">{{ t('friends.discoverable') }}</label>
        </div>
        <div class="form-text">{{ t('friends.discoverable_hint') }}</div>
      </div>
    </section>

    <!-- Détection de cols -->
    <section v-if="showSection('climb')" v-show="inTab('climb')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i class="fa-solid fa-mountain text-primary" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.climb.title') }}</h2>
      </div>
      <div class="card-body">
        <p class="text-muted small mb-3">{{ t('profile.climb.help') }}</p>
        <div class="row g-3">
          <div class="col-sm-4">
            <label for="climb-grade" class="form-label">{{ t('profile.climb.min_grade') }}</label>
            <div class="input-group">
              <input id="climb-grade" v-model.number="sport.climb_detection.min_grade" type="number" class="form-control" min="0" max="15" step="0.5">
              <span class="input-group-text">%</span>
            </div>
          </div>
          <div class="col-sm-4">
            <label for="climb-gain" class="form-label">{{ t('profile.climb.min_gain') }}</label>
            <div class="input-group">
              <input id="climb-gain" v-model.number="sport.climb_detection.min_gain_m" type="number" class="form-control" min="0" max="1000" step="10">
              <span class="input-group-text">m</span>
            </div>
          </div>
          <div class="col-sm-4">
            <label for="climb-length" class="form-label">{{ t('profile.climb.min_length') }}</label>
            <div class="input-group">
              <input id="climb-length" v-model.number="sport.climb_detection.min_length_m" type="number" class="form-control" min="50" max="5000" step="50">
              <span class="input-group-text">m</span>
            </div>
          </div>
          <div class="col-sm-4">
            <label for="climb-merge-gap" class="form-label">{{ t('profile.climb.merge_gap') }}</label>
            <div class="input-group">
              <input id="climb-merge-gap" v-model.number="sport.climb_detection.merge_gap_m" type="number" class="form-control" min="0" max="2000" step="50">
              <span class="input-group-text">m</span>
            </div>
            <div class="form-text">{{ t('profile.climb.merge_gap_help') }}</div>
          </div>
        </div>
        <hr class="my-3">
        <label for="climb-smoothing" class="form-label mb-1">
          {{ t('profile.climb.grade_smoothing') }} : <strong>{{ sport.climb_detection.grade_smoothing_m }} m</strong>
        </label>
        <input id="climb-smoothing" v-model.number="sport.climb_detection.grade_smoothing_m" type="range" class="form-range" min="10" max="200" step="5">
        <p class="text-muted small mb-0">{{ t('profile.climb.grade_smoothing_help') }}</p>
      </div>
    </section>

    <!-- Profils de routage personnalisés du sport sélectionné -->
    <section v-if="showSection('routing')" v-show="inTab('routing')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i :class="`fa-solid ${sportIcon(editedSport)} text-primary`" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.routing.title') }}</h2>
      </div>
      <div class="card-body">
        <div class="row">
          <div class="col-sm-6">
            <label for="sport-route-profile" class="form-label mb-1">{{ t('profile.sport.route_profile') }}</label>
            <RoutingProfileSelect id="sport-route-profile" v-model="sport.route_profile" :sport="editedSport" />
            <p class="form-text mb-0">{{ profileDescription(sport.route_profile) }}</p>
          </div>
        </div>
        <hr class="my-3">
        <RoutingProfilesManager :sport="editedSport" />
      </div>
    </section>

    <!-- Réglages propres au sport sélectionné -->
    <section v-if="showSection('sport')" v-show="inTab('sport')" class="card mb-3 shadow-sm">
      <div class="card-header d-flex align-items-center gap-2">
        <i :class="`fa-solid ${sportIcon(editedSport)} text-primary`" aria-hidden="true"></i>
        <h2 class="h5 mb-0">{{ t('profile.sport.title') }}</h2>
      </div>
      <div class="card-body">
        <div class="row g-3">
          <div class="col-sm-6">
            <label for="sport-speed" class="form-label mb-1">{{ t('profile.sport.speed') }}</label>
            <div class="input-group">
              <input id="sport-speed" v-model.number="sport.speed" type="number" class="form-control" min="3" max="80" :step="SPEED_STEP">
              <span class="input-group-text">km/h</span>
              <!-- Ta vitesse réelle, en un clic. Prise en compte à l'enregistrement,
                   comme le reste du formulaire. -->
              <button
                v-if="speedSuggestion"
                type="button"
                class="btn btn-outline-primary"
                :title="t('routes.speed_suggestion_hint', { speed: speedSuggestion.speed, count: speedSuggestion.samples })"
                @click="applySpeedSuggestion"
              >
                <i class="fa-solid fa-wand-magic-sparkles me-1" aria-hidden="true"></i>
                {{ t('routes.speed_suggestion', { speed: speedSuggestion.speed }) }}
              </button>
            </div>
            <p class="text-muted small mb-0 mt-1">{{ t('profile.sport.speed_help') }}</p>
          </div>
        </div>

        <hr class="my-3">
        <h3 class="h6 text-muted text-uppercase small fw-semibold mb-3">
          <i class="fa-solid fa-pen-ruler me-1" aria-hidden="true"></i>{{ t('profile.sport.route_title') }}
        </h3>
        <div class="row g-3">
          <div class="col-sm-4">
            <label for="sport-route-color" class="form-label mb-1">{{ t('profile.display.route_color') }}</label>
            <input id="sport-route-color" v-model="sport.route.color" type="color" class="form-control form-control-color">
            <p class="text-muted small mb-0 mt-1">{{ t('profile.display.route_color_help') }}</p>
          </div>
          <div class="col-sm-4">
            <label for="sport-route-opacity" class="form-label mb-1">
              {{ t('profile.display.route_opacity') }} : <strong>{{ Math.round(sport.route.opacity * 100) }} %</strong>
            </label>
            <input id="sport-route-opacity" v-model.number="sport.route.opacity" type="range" class="form-range" min="0.1" max="1" step="0.1">
          </div>
          <div class="col-sm-4">
            <label for="sport-route-width" class="form-label mb-1">
              {{ t('profile.display.route_width') }} : <strong>{{ sport.route.width }} px</strong>
            </label>
            <input id="sport-route-width" v-model.number="sport.route.width" type="range" class="form-range" min="2" max="12" step="1">
          </div>
        </div>

        <hr class="my-3">
        <h3 class="h6 text-muted text-uppercase small fw-semibold mb-2">
          <i class="fa-solid fa-triangle-exclamation me-1" aria-hidden="true"></i>{{ t('profile.turn_anomaly.title') }}
        </h3>
        <p class="text-muted small mb-3">{{ t('profile.turn_anomaly.help') }}</p>
        <div class="row g-3">
          <div class="col-sm-4">
            <label for="sport-turn-anomaly" class="form-label mb-1">{{ t('profile.turn_anomaly.diameter') }}</label>
            <div class="input-group">
              <input id="sport-turn-anomaly" v-model.number="sport.turn_anomaly_m" type="number" class="form-control" min="30" max="200" step="5">
              <span class="input-group-text">m</span>
            </div>
          </div>
        </div>

        <hr class="my-3">
        <h3 class="h6 text-muted text-uppercase small fw-semibold mb-2">
          <i class="fa-solid fa-map-pin me-1" aria-hidden="true"></i>{{ t('profile.snap_warn.title') }}
        </h3>
        <p class="text-muted small mb-3">{{ t('profile.snap_warn.help') }}</p>
        <div class="row g-3">
          <div class="col-sm-4">
            <label for="sport-snap-warn" class="form-label mb-1">{{ t('profile.snap_warn.distance') }}</label>
            <div class="input-group">
              <input id="sport-snap-warn" v-model.number="sport.snap_warn_m" type="number" class="form-control" min="10" max="200" step="5">
              <span class="input-group-text">m</span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Barre de sauvegarde -->
    <div class="d-flex align-items-center gap-3 sticky-bottom py-2">
      <button type="submit" class="btn btn-primary" :disabled="saving">
        <i class="fa-solid fa-floppy-disk me-1" aria-hidden="true"></i>
        {{ saving ? t('profile.saving') : t('profile.save') }}
      </button>
      <button type="button" class="btn btn-outline-secondary" :disabled="saving" @click="resetToDefaults">
        <i class="fa-solid fa-rotate-left me-1" aria-hidden="true"></i>{{ t('profile.reset') }}
      </button>
      <span v-if="saved" class="text-success">
        <i class="fa-solid fa-circle-check me-1" aria-hidden="true"></i>{{ t('profile.saved') }}
      </span>
      <span v-if="error" class="text-danger">
        <i class="fa-solid fa-triangle-exclamation me-1" aria-hidden="true"></i>{{ t('profile.save_error') }}
      </span>
    </div>
  </form>
</template>

<style scoped>
.season-label { min-width: 3.5rem; }
.profile-tabs {
  flex-wrap: nowrap;
  overflow-x: auto;
  /* Le margin-bottom: -1px des onglets Bootstrap déborde de 1px et fait
     apparaître un mini-ascenseur sur desktop : on garde le défilement, sans barre. */
  scrollbar-width: none;
}
.profile-tabs::-webkit-scrollbar {
  display: none;
}
.profile-tabs .nav-link {
  white-space: nowrap;
}
.user-profile {

}

/* Sur mobile, le profil défile dans un conteneur scrollable (fenêtre ou
   .modal-body de ProfileDialog). Sans ceci, un geste vertical démarrant sur un
   slider en modifie la valeur au lieu de faire défiler. pan-y laisse le
   défilement vertical au navigateur ; seul un geste horizontal ajuste le slider. */
.form-range {
  touch-action: pan-y;
}

/* Le formulaire est long et plusieurs sections dépendent du sport sélectionné : le
   sélecteur reste visible pendant qu'on fait défiler, sans quoi on édite les réglages
   d'un sport sans plus voir lequel.

   Le point de collage dépend du conteneur de défilement, et ce composant sert dans
   les deux cas : sur /profile c'est la fenêtre, sous la navbar fixe (hauteur réelle
   `--navbar-h`, mesurée par trackNavbar — la navbar wrappe avec beaucoup de
   menus ; fallback 3.5rem) ; dans ProfileDialog c'est le .modal-body, qui pose sa
   propre origine à 0 via --sport-picker-top. */
.sport-picker {
  position: sticky;
  top: var(--sport-picker-top, var(--navbar-h, 3.5rem));
  z-index: 3;
}

.map-style-option {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  width: 128px;
  padding: 0.75rem 0.5rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.5rem;
  cursor: pointer;
  font-size: 0.85rem;
  transition: border-color 0.15s, background-color 0.15s;
}

.map-style-option i {
  font-size: 1.25rem;
}

.map-style-desc {
  font-size: 0.7em;
  text-align: center;
  line-height: 1.2;
}

.map-style-option:hover {
  background-color: var(--bs-tertiary-bg);
}

.map-style-option.active {
  border-color: var(--bs-primary);
  background-color: var(--bs-primary-bg-subtle);
  color: var(--bs-primary);
}

.sticky-bottom {
  background: var(--bs-body-bg);
}

/* Liste réordonnable des pays privilégiés (recherche de lieux) */
.country-list {
  max-width: 360px;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.country-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.4rem;
  background: var(--bs-body-bg);
  transition: border-color 0.15s, background-color 0.15s, opacity 0.15s;
}

.country-item { user-select: none; -webkit-user-select: none; }
.country-item.dragging { opacity: 0.45; }
.country-item.dragover { border-color: var(--bs-primary); background: var(--bs-primary-bg-subtle); }

/* `touch-action: none` : la poignée capte le geste tactile sans que le défilement
   de la page ne l'intercepte (indispensable pour le tri au doigt sur mobile). */
.country-grip {
  color: var(--bs-secondary-color);
  cursor: grab;
  touch-action: none;
  padding: 0.25rem;
  margin: -0.25rem;
}
.country-grip:active { cursor: grabbing; }

.country-rank {
  min-width: 1.4rem;
  text-align: center;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--bs-secondary-color);
}

.country-flag { font-size: 1.1rem; line-height: 1; }
.country-name { flex: 1; font-size: 0.9rem; }
.country-remove { line-height: 1; }

/* Liste réordonnable des menus de la barre de navigation */
.navbar-items {
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.navbar-item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.5rem 0.65rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.4rem;
  background: var(--bs-body-bg);
  transition: border-color 0.15s, background-color 0.15s, opacity 0.15s;
  user-select: none;
  -webkit-user-select: none;
}

.navbar-item.dragging { opacity: 0.45; }
.navbar-item.dragover { border-color: var(--bs-primary); background: var(--bs-primary-bg-subtle); }
.navbar-item.hidden .navbar-item-icon,
.navbar-item.hidden .navbar-item-label { opacity: 0.4; }

.navbar-item-grip {
  color: var(--bs-secondary-color);
  cursor: grab;
  touch-action: none;
  padding: 0.25rem;
  margin: -0.25rem;
}
.navbar-item-grip:active { cursor: grabbing; }
.navbar-item-icon { width: 1.2rem; text-align: center; color: var(--bs-primary); }
.navbar-item-label { font-size: 0.95rem; }

/* Deux interrupteurs par menu : présence dans la navbar et sur la page d'accueil. */
.navbar-item-toggles {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.navbar-toggle-label {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  font-size: 0.78rem;
  color: var(--bs-secondary-color);
}

.navbar-toggle-label i { width: 0.9rem; text-align: center; }

/* Section Navigation : les réglages reflétés par l'aperçu (fond de carte, zoom,
   tracé, indicateurs) d'un côté, l'aperçu de l'autre. En grand écran, deux colonnes —
   contrôles à gauche, aperçu collant à droite — pour que l'aperçu reste visible pendant
   qu'on ajuste ces réglages, quel que soit celui qu'on regarde. Sous le seuil, tout
   s'empile (aperçu après les contrôles). */
.nav-appearance {
  display: grid;
  gap: 1.25rem;
}

@media (min-width: 768px) {
  .nav-appearance {
    grid-template-columns: minmax(0, 1fr) 240px;
    align-items: start;
  }

  .nav-appearance-preview {
    position: sticky;
    /* Se colle juste sous le sélecteur de sport (lui aussi collant, ≈ 5rem de haut) :
       son origine dépend du conteneur de défilement — fenêtre sous la navbar sur
       /profile, .modal-body dans ProfileDialog — d'où la même base --sport-picker-top /
       --navbar-h que .sport-picker, augmentée de la hauteur du sélecteur. */
    top: calc(var(--sport-picker-top, var(--navbar-h, 3.5rem)) + 5rem);
  }
}

/* Cadre façon téléphone en portrait : même proportions que l'écran de navigation,
   pour que le réglage du zoom soit représentatif du rendu réel. */
.nav-preview {
  position: relative;
  width: 100%;
  max-width: 240px;
  margin-inline: auto;
  aspect-ratio: 9 / 18;
  border-radius: 1.25rem;
  overflow: hidden;
  border: 1px solid var(--bs-border-color);
}

.nav-preview-map {
  position: absolute;
  inset: 0;
}

.nav-preview-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(var(--bs-body-bg-rgb), 0.7);
  font-weight: 500;
  z-index: 1;
}

.nav-preview-badge {
  position: absolute;
  left: 0.5rem;
  bottom: 0.5rem;
  z-index: 1;
  background: rgba(var(--bs-body-bg-rgb), 0.92);
  border-radius: 0.5rem;
  padding: 0.25rem 0.6rem;
  font-size: 0.75rem;
  color: var(--bs-secondary-color);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.15);
}
</style>

<style>
.nav-preview-arrow {
  pointer-events: none;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.4));
}
</style>
