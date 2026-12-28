<script setup lang="ts">
// ActivityDetail is now a slim coordinator: it owns the data fetches and the
// cross-component state that bridges the three big children below. All UI
// lives in the sub-components.
//
//   ActivityMapCard ── owns the Maplibre instance, markers, route hover
//   ActivityCharts  ── owns chartLayout, Chart.js instances, drag/zoom
//   ActivityStats   ── owns the climb + peak-power tables (presentational)
//   PhotoGallery    ── owns the gallery grid + the Teleport'd lightbox
//
// The parent's job is to glue them together via the shared refs documented
// in the "Cross-component state" block below.

import { ref, shallowRef, markRaw, onMounted, computed, watch } from 'vue'
import { t } from '../i18n'
import { csrfToken } from '../csrf'
import {
  PEAK_POWER_DURATIONS, POWER_CURVE_DURATIONS, peakPowerCurve,
  detectPauses, totalPausedSeconds, aerobicDecoupling,
  efficiencyFactor, gradeAdjustedPace, segmentStats, computeSplits, computeLaps, isRun, paceMinPerKm,
  detectIntervals, dataQualityFlags,
} from '../activityHelpers'
// Même détection de cols et même pente lissée (fenêtre du profil) que le créateur
// d'itinéraire, pour que carte, graphique et tableau de cols soient cohérents.
import { detectClimbs, gradeForIndex } from '../routeHelpers'
import { isDownhillSnow, type SkiReport } from '../skiRuns'
import { isSkiTour, tourMapRuns, type TourReport } from '../tourReport'
import { isSwim, smoothSpeed, type SwimReport } from '../swim'
import PhotoGallery from './PhotoGallery.vue'
import ActivityStats from './ActivityStats.vue'
import { detectRideEfforts } from '../rideEfforts'
import { newGroundKind } from '../newGround'
import { sportType } from '../activityHelpers'
import ActivityMapCard from './ActivityMapCard.vue'
import ActivityCharts from './ActivityCharts.vue'
import ActivityConditions from './ActivityConditions.vue'
import ActivityWeekProgress from './ActivityWeekProgress.vue'
import ActivityDataQuality from './ActivityDataQuality.vue'
import ActivityZones from './ActivityZones.vue'
import ActivityStreamExclusions from './ActivityStreamExclusions.vue'
import ActivitySegments from './ActivitySegments.vue'
import SegmentCompare from './SegmentCompare.vue'
import { overlayTrackStore } from '../stores/overlayTrackStore'
import ActivitySimilar from './ActivitySimilar.vue'
import StravaUploadButton from './StravaUploadButton.vue'

const props = defineProps({
  activityId: { type: [String, Number], required: true },
  source: { type: String, default: 'strava' }, // 'strava' or 'imported'
  // Sortie d'un ami (lecture seule) : id de l'utilisateur ami. `activityId` est alors l'id
  // local de la sortie. Tout ce qui dépend des seuils ou des données du compte courant
  // (zones, segments, rangs, envoi Strava, masque de capteurs) est coupé.
  friendId: { type: [String, Number], default: null },
})
const friendMode = computed(() => props.friendId != null)
// `null` en mode ami : les cartes/graphiques n'interrogent alors pas /zones (seuils du
// compte courant, qui ne valent pas pour la sortie d'un autre).
const ownActivityId = computed(() => (friendMode.value ? null : props.activityId))

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

// ─── Endpoint URLs (Strava vs FIT-imported) ──────────────────────────────
const friendBase = computed(() => `/api/friends/${props.friendId}/activities/${props.source}/${props.activityId}`)
const activityUrl = computed(() => friendMode.value
  ? friendBase.value
  : props.source === 'imported'
    ? `/api/imported_activities/${props.activityId}`
    : `/strava/activities/${props.activityId}`)
const streamsUrl = computed(() => friendMode.value
  ? `${friendBase.value}/streams`
  : props.source === 'imported'
    ? `/api/imported_activities/${props.activityId}/streams`
    : `/strava/activities/${props.activityId}/streams`)
const exclusionsUrl = computed(() => `${streamsUrl.value.replace(/\/streams$/, '')}/stream_exclusions`)
const photosUrl = computed(() => props.source === 'imported' || friendMode.value
  ? null // imported (FIT) has no photos
  : `/strava/activities/${props.activityId}/photos`)
const peakPowerRanksUrl = computed(() => props.source === 'imported'
  ? `/api/imported_activities/${props.activityId}/peak_power_ranks`
  : `/strava/activities/${props.activityId}/peak_power_ranks`)
const bestEffortsUrl = computed(() => props.source === 'imported'
  ? `/api/imported_activities/${props.activityId}/best_efforts`
  : `/strava/activities/${props.activityId}/best_efforts`)

// ─── Data state ──────────────────────────────────────────────────────────
const loading = ref(true)
const error = ref(null)
const activity = ref(null)
// shallowRef + markRaw : une longue sortie fait ~30 000 points × une dizaine de flux.
// En réactivité profonde, chaque lecture `alt[i]` des boucles d'analyse passerait par
// un Proxy, et chaque paire `[lat, lng]` en recevrait un — plusieurs secondes sur
// téléphone. Les streams ne sont jamais modifiés sur place, seulement remplacés d'un bloc.
const streams = shallowRef(null)
// Données de capteur écartées par l'utilisateur ({ channels, ranges }) — voir
// ActivityStreamExclusions. Les `streams` ci-dessus sont déjà masqués côté serveur.
const streamExclusions = ref({})
// Ce que le masque a retiré (même forme que `streams`), dessiné en fantôme sur les graphiques.
const ignoredStreams = shallowRef({})
const streamsLoading = ref(false)
const streamsError = ref(null)
const photos = ref([])
const peakPowerRanks = ref(null) // { current: {dur: w}, bests: {dur: {avg_watts, …}} } | null
// { sport, year, metrics: { distance|elevation|duration: { unit, value, overall:{rank,count}, year:{rank,count,year} } } } | null
const bestEfforts = ref(null)
// Conditions météo du jour (matériel Strava + vent) — reconstituées via /api/weather
// à partir de la position de départ et de l'heure de l'activité.
const weather = ref(null)
const weatherLoading = ref(false)

// ─── Cross-component state ───────────────────────────────────────────────
// `selection` is the rendezvous between map (segment highlight + A/B handles),
// charts (range band + flags), and stats (active row).
const selection = ref(null) // { startIdx, endIdx } | null
// `hoveredClimbStartIdx` syncs map climb markers ↔ stats table rows.
const hoveredClimbStartIdx = ref(null)
// `lightboxIndex` syncs map photo markers ↔ gallery → lightbox.
const lightboxIndex = ref(null)
// Charts owns the chart-related UI state but lifts these to the parent so
// MapCard can build the same hover tooltip and the parent can persist the
// "collapsed" toggle to localStorage.
const xAxis = ref('distance')
const zoomRange = ref(null) // { xMin, xMax } | null
const visibleStreams = ref([])
// « Couleur des tracés » — possédée par ActivityMapCard (liste déroulante de coloration
// de la carte), remontée ici pour que ActivityCharts colore aussi le profil d'altitude
// par pente. Les modes zone FC/puissance de la carte n'ont pas d'équivalent ici : le
// graphique reçoit alors `false`, comme si la coloration était désactivée.
const showGrade = ref(true)
// `*Collapsed` are persisted across reloads — the children mutate them via
// v-model, we mirror to localStorage in the watchers below.
const galleryCollapsed = ref(
  typeof localStorage !== 'undefined' && localStorage.getItem('sportsScope.galleryCollapsed') === '1',
)
const statsCollapsed = ref(
  typeof localStorage !== 'undefined' && localStorage.getItem('sportsScope.statsCollapsed') === '1',
)
const chartsCollapsed = ref(
  typeof localStorage !== 'undefined' && localStorage.getItem('sportsScope.chartsCollapsed') === '1',
)
// `hoveredPeakDuration` was previously also lifted; the peak-power table is
// the only consumer, so it lives entirely inside ActivityStats. We keep a
// local ref here to bind v-model since the prop API expects it.
const hoveredPeakDuration = ref(null)

// ─── Onglets d'analyse ────────────────────────────────────────────────────
// La carte reste toujours affichée au-dessus ; photos / puissance & cols /
// graphiques basculent dans des onglets pour libérer de la place verticale.
// L'onglet actif est persisté comme les toggles « collapsed » ci-dessus.
const TABS = ['photos', 'power', 'analysis', 'zones', 'segments']
// Onglets qui reposent sur les données du compte courant : absents sur la sortie d'un ami.
const OWN_DATA_TABS = ['zones', 'segments']
const savedTab = (typeof localStorage !== 'undefined' && localStorage.getItem('sportsScope.activityTab')) || ''
const activeTab = ref(TABS.includes(savedTab) ? savedTab : 'analysis')
const hasPhotos = computed(() => photos.value.length > 0)
// L'onglet photos n'existe que s'il y a des photos : si l'onglet demandé est
// « photos » alors qu'il n'y en a pas, on affiche les graphiques à la place.
const effectiveTab = computed(() =>
  (activeTab.value === 'photos' && !hasPhotos.value) || (friendMode.value && OWN_DATA_TABS.includes(activeTab.value))
    ? 'analysis'
    : activeTab.value,
)

// Le tracé superposé se demande depuis l’onglet Segments : il part avec lui.
watch(effectiveTab, (tab) => { if (tab !== 'segments') overlayTrackStore.clear() })
watch(activeTab, (v) => {
  try { localStorage.setItem('sportsScope.activityTab', v) } catch { /* ignore */ }
})

// ─── Computed stats fed into ActivityStats ───────────────────────────────
// elapsed - moving = stopped time (red lights, refueling, etc.).
const movingStats = computed(() => {
  const elapsed = activity.value?.elapsed_time
  const moving = activity.value?.moving_time
  if (!Number.isFinite(elapsed) || !Number.isFinite(moving)) return null
  let stopped = Math.max(0, elapsed - moving)
  // Quand le capteur coupe l'enregistrement au lieu de marquer `moving: false`, le
  // résumé Strava renvoie moving_time == elapsed_time et `stopped` vaut 0 à tort. Les
  // streams sont alors la seule mesure des arrêts (cf. detectPauses). On recale `moving`
  // sur ce qui reste, pour que moving + stopped == elapsed reste vrai.
  if (stopped <= 0) {
    const detected = totalPausedSeconds(
      detectPauses(streams.value?.time?.data, streams.value?.moving?.data),
    )
    if (detected > 0) stopped = Math.min(detected, elapsed)
  }
  const stopPct = elapsed > 0 ? (stopped / elapsed) * 100 : 0
  return { elapsed, moving: Math.max(0, elapsed - stopped), stopped, stopPct }
})

// Une activité sans GPS (squash, tapis, muscu…) n'a pas de déplacement à mesurer :
// son éventuel stream `altitude` n'est que la dérive du baromètre. La VAM globale
// n'a alors aucun sens — même garde que les pastilles D+/D-/VAM d'ActivityCharts.
const hasGps = computed(() => {
  const ll = streams.value?.latlng?.data
  if (Array.isArray(ll) && ll.length > 0) return true
  const dist = streams.value?.distance?.data
  return Array.isArray(dist) && dist.length > 0 && dist[dist.length - 1] > 0
})

// Ski alpin / snowboard : l'analyse porte sur les descentes. Cols (qui seraient les
// remontées), VAM, splits, intervalles et efficience aérobie n'y ont pas de sens.
const downhill = computed(() => isDownhillSnow(activity.value))
// Analyse calculée côté serveur : elle sert aussi au bilan de saison et aux médailles.
const skiReport = shallowRef<SkiReport | null>(null)
async function fetchSki() {
  if (!downhill.value) return
  try {
    const res = await fetch(`${streamsUrl.value.replace(/\/streams$/, '')}/ski`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    skiReport.value = res.ok ? await res.json() : null
  } catch {
    skiReport.value = null
  }
}

// Ski de randonnée : montées, transitions, descentes et progression (`TourReport`).
const tourReport = shallowRef<TourReport | null>(null)
const mapSki = computed(() => skiReport.value?.analysis
  ?? (tourReport.value ? tourMapRuns(tourReport.value) : null))
async function fetchTour() {
  if (!isSkiTour(activity.value)) return
  try {
    const res = await fetch(`${streamsUrl.value.replace(/\/streams$/, '')}/tour`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    tourReport.value = res.ok ? await res.json() : null
  } catch {
    tourReport.value = null
  }
}

// Natation : ni cols, ni VAM, ni efficience vélo ; les séries remplacent les splits au km.
const swimming = computed(() => isSwim(activity.value))
const openWater = computed(() => swimming.value && !!streams.value?.latlng?.data?.length)
// CSS et rang des meilleurs temps (calculés côté serveur sur tout l'historique).
const swimReport = shallowRef<SwimReport | null>(null)
async function fetchSwim() {
  if (!swimming.value || friendMode.value) return
  try {
    const res = await fetch(`${streamsUrl.value.replace(/\/streams$/, '')}/swim`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    swimReport.value = res.ok ? await res.json() : null
  } catch {
    swimReport.value = null
  }
}
// Vitesse lissée pour la carte et les graphiques (flux en escalier en bassin, bruité en
// eau libre). Les streams d'origine restent ceux de tous les calculs.
const displayStreams = computed(() => {
  const s = streams.value
  const speed = s?.velocity_smooth?.data
  const time = s?.time?.data
  if (!swimming.value || !s || !Array.isArray(speed) || !Array.isArray(time)) return s
  return markRaw({ ...s, velocity_smooth: { ...s.velocity_smooth, data: smoothSpeed(speed, time) } })
})

// Global VAM (m/h). Falls back to elapsed_time when moving_time is missing.
const globalVam = computed(() => {
  const gain = activity.value?.total_elevation_gain
  const denomS = movingStats.value?.moving ?? activity.value?.elapsed_time
  if (!hasGps.value || downhill.value || swimming.value) return null
  if (!Number.isFinite(gain) || gain <= 0 || !Number.isFinite(denomS) || denomS <= 0) return null
  return (gain / denomS) * 3600
})

// ─── Métriques d'entraînement de l'activité (NP / IF / TSS / VI) ──────────
// NP, IF et TSS viennent du serveur (dépendent de seuils : FTP/LTHR). VI = NP /
// puissance moyenne se déduit ici. IF n'est montré que quand le TSS est basé sur
// la puissance (le facteur d'intensité est une notion de puissance).
// Part du tracé sur de nouvelles routes (`ExploredDistance`) : { newM, totalM }. Absent
// tant que la distance n'est pas calculée (sans tracé, ou avant le recalcul).
const explored = computed(() => {
  const a = activity.value
  // En bassin il n'y a pas de route à découvrir.
  if (!a || !Number.isFinite(a.new_distance_m) || (swimming.value && !openWater.value)) return null
  return {
    newM: a.new_distance_m,
    totalM: Number.isFinite(a.distance) ? a.distance : null,
    hasRanges: exploredRanges.value.length > 0,
  }
})

// Plages d'indices de stream sur de nouvelles routes — surlignées sur la carte quand on
// clique la carte « Nouvelles routes » des stats.
const showExplored = ref(false)
const exploredRanges = computed(() => (Array.isArray(activity.value?.new_ranges) ? activity.value.new_ranges : []))

const trainingMetrics = computed(() => {
  const a = activity.value
  if (!a) return null
  const np = Number.isFinite(a.normalized_power) ? a.normalized_power : null
  const avgW = Number.isFinite(a.average_watts) ? a.average_watts : null
  const tss = Number.isFinite(a.tss) ? a.tss : null
  const intensity = (a.tss_source === 'power' && Number.isFinite(a.intensity_factor))
    ? a.intensity_factor : null
  const vi = (np != null && avgW != null && avgW > 0) ? np / avgW : null
  if (np == null && tss == null && intensity == null && vi == null) return null
  return { np, intensity, tss, tssSource: a.tss_source, vi }
})

// Découplage aérobie (dérive cardiaque) : efficience 1re vs 2e moitié de la sortie.
// Best-effort — null si l'effort est trop court ou sans FC + puissance/vitesse.
const decoupling = computed(() => (downhill.value || swimming.value ? null : aerobicDecoupling(streams.value)))

// Facteur d'efficience (EF) de la sortie entière : NP÷FC (puissance) ou vitesse÷FC.
// Complète le découplage — l'un mesure le rendement global, l'autre sa dérive.
const efficiency = computed(() => (downhill.value || swimming.value ? null : efficiencyFactor(streams.value)))

// Allure ajustée à la pente (GAP) — course uniquement. On expose aussi l'allure
// réelle moyenne pour afficher l'écart « GAP vs allure vécue ».
const gradeAdjusted = computed(() => {
  if (!isRun(activity.value)) return null
  const gap = gradeAdjustedPace(streams.value)
  if (gap == null) return null
  const spd = activity.value?.average_speed
  const actual = (Number.isFinite(spd) && spd >= 0.5) ? paceMinPerKm(spd) : null
  return { gap, actual }
})

// Splits par km — universel (Strava + .fit), dépend seulement du flux `distance`.
const splits = computed(() => {
  if (downhill.value) return []
  // Eau libre : des tranches de 100 m. En bassin, la section Natation donne les séries.
  if (swimming.value) return openWater.value ? computeSplits(streams.value, activity.value, 100) : []
  return computeSplits(streams.value, activity.value)
})

// Tours enregistrés par l'appareil (bouton « lap » ou auto-lap). Strava les livre
// dans le détail de l'activité, les .fit importés les stockent à l'upload — dans
// les deux cas sous la clé `laps` du payload d'activité.
const laps = computed(() => computeLaps(streams.value, activity.value))

// Récap du segment sélectionné (drague A/B, clic sur un col / une puissance / un split).
// Alimente l'analyseur de segment ; null quand rien n'est sélectionné.
const segmentSummary = computed(() => {
  const s = selection.value
  if (!s || !streams.value) return null
  return segmentStats(streams.value, activity.value, s.startIdx, s.endIdx)
})

// Best average power per standard duration (peak-power curve) — les durées du
// tableau des meilleures puissances moyennes.
// Extraites de la courbe dense ci-dessous plutôt que recalculées : les durées de
// référence en font toutes partie, et chaque durée coûte une passe sur les streams.
const PEAK_DURATION_SET = new Set(PEAK_POWER_DURATIONS)
const peakPowers = computed(() => powerCurve.value.filter((p) => PEAK_DURATION_SET.has(p.duration)))

// Même calcul sur une grille dense : c'est la *courbe* de puissance de la sortie
// (graphique), là où `peakPowers` n'en donne que les 11 durées de référence.
const powerCurve = computed(() => peakPowerCurve(streams.value, POWER_CURVE_DURATIONS))

// Anomalies d'enregistrement (trous de capteur, pics de puissance, pertes du cardio)
// qui peuvent fausser l'analyse. Signalées discrètement sous la carte ; n'altèrent
// aucun calcul.
const qualityFlags = computed(() => dataQualityFlags(streams.value, activity.value))

// Intervalles détectés automatiquement (efforts durs soutenus) — auto-adaptatif à
// partir du signal de la sortie (puissance → FC → vitesse). Complète la courbe de
// pics, qui ne donne qu'un meilleur effort par durée sans en révéler la structure.
const intervals = computed(() => (downhill.value || swimming.value ? [] : detectIntervals(streams.value, activity.value)))
// À vélo, avec les seuils de l'athlète : sprints, seuil… à la place des intervalles.
const rideEfforts = computed(() => detectRideEfforts(
  streams.value, activity.value, peakPowerRanks.value?.thresholds?.reference,
))

// Montées détectées — calculées une fois ici et partagées avec la carte (marqueurs),
// qui les redessine à chaque changement de style sans avoir à les redétecter.
const climbs = computed(() => {
  const alt = streams.value?.altitude?.data
  const dist = streams.value?.distance?.data
  if (downhill.value || swimming.value || !Array.isArray(alt) || !Array.isArray(dist) || alt.length === 0) return []
  return detectClimbs(alt, dist)
})

// Per-climb stats enriched with duration + VAM. detectClimbs already gives
// gain/lengthM/avgGrade/category; we add the per-climb time and VAM.
const climbsWithVam = computed(() => {
  const time = streams.value?.time?.data
  return climbs.value.map((c) => {
    const t0 = Array.isArray(time) ? time[c.startIdx] : null
    const t1 = Array.isArray(time) ? time[c.endIdx] : null
    const duration = (t0 != null && t1 != null) ? Math.max(0, t1 - t0) : null
    const vam = (duration && c.gain > 0) ? (c.gain / duration) * 3600 : null
    return { ...c, duration, vam }
  })
})

// ─── Selection helpers ───────────────────────────────────────────────────
function setSelection(startIdx, endIdx) {
  if (startIdx == null || endIdx == null) {
    selection.value = null
    return
  }
  let s = Math.max(0, Math.min(startIdx, endIdx))
  let e = Math.max(startIdx, endIdx)
  // We don't track which axis is active here (lives in ActivityCharts); fall
  // back to time/distance/latlng for bounds — they share lengths.
  const refLen = streams.value?.time?.data?.length
    || streams.value?.distance?.data?.length
    || streams.value?.latlng?.data?.length
    || 1
  e = Math.min(refLen - 1, e)
  selection.value = { startIdx: s, endIdx: e }
}

// Onglet Segments — deux niveaux, comme les marqueurs de cols sur la carte :
//   survol → prévisualisation (tronçon surligné, aucune sélection committée, pas de
//            zoom), passée à la carte via `preview-range`
//   clic   → sélection committée : la carte zoome dessus et la GARDE surlignée
//            jusqu'à ce qu'on reclique la ligne (ou qu'on sélectionne autre chose).
const hoveredSegmentRange = ref(null)

function hoverSegment(range) {
  hoveredSegmentRange.value = range
}

function selectSegment(range) {
  hoveredSegmentRange.value = null
  if (range) setSelection(range.startIdx, range.endIdx)
  else clearSelection()
}

function clearSelection() {
  // The map's A/B handles snap back to the route ends via ActivityMapCard's
  // own watcher; the chart's overlay clears via ActivityCharts'.
  selection.value = null
}

// ─── Visibilité auprès des amis (mes sorties) ───────────────────────────
// `friends_visible` : null = suit le défaut du compte, true = amis, false = privée.
const friendsVisibility = ref<'default' | 'shared' | 'private'>('default')
const visibilityError = ref(false)

async function saveVisibility() {
  visibilityError.value = false
  try {
    const res = await fetch(`/api/activities/${props.source}/${props.activityId}/friend_visibility`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
      body: JSON.stringify({ visibility: friendsVisibility.value }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
  } catch {
    visibilityError.value = true
  }
}

// ─── Prise en compte de la sortie (Strava) ──────────────────────────────
// Ignorée, elle sort de la charge, des seuils et des records. La page est rechargée :
// TSS, médailles et forme du jour en dépendent tous.
const ignoreError = ref(false)

async function toggleIgnored() {
  ignoreError.value = false
  try {
    const res = await fetch(`/strava/activities/${props.activityId}/ignore`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
      body: JSON.stringify({ ignored: !activity.value.ignored }),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    window.location.reload()
  } catch {
    ignoreError.value = true
  }
}

// ─── Fetches ─────────────────────────────────────────────────────────────
async function fetchActivity() {
  try {
    const res = await fetch(activityUrl.value, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (res.status === 404) {
      error.value = t('strava.activity_not_found')
      return
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    activity.value = payload.activity
    const fv = payload.activity?.friends_visible
    friendsVisibility.value = fv === true ? 'shared' : fv === false ? 'private' : 'default'
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}

// Remplace le stream `grade_smooth` brut de Strava par une pente recalculée depuis
// l'altitude avec la fenêtre de lissage du profil (gradeForIndex). Le graphique, le
// tooltip et les stats de pente reflètent ainsi la même pente que la carte et le
// créateur d'itinéraire. Sans altitude/distance, on laisse les streams intacts.
function withSmoothedGrade(s) {
  const alt = s?.altitude?.data
  const dist = s?.distance?.data
  if (!Array.isArray(alt) || !Array.isArray(dist) || alt.length < 2) return s
  const n = Math.min(alt.length, dist.length)
  const grade = new Array(n)
  for (let i = 0; i < n; i++) grade[i] = gradeForIndex(Math.min(i, n - 2), alt, dist)
  return { ...s, grade_smooth: { ...(s.grade_smooth || {}), data: grade } }
}

async function fetchStreams() {
  streamsLoading.value = true
  streamsError.value = null
  try {
    const res = await fetch(streamsUrl.value, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const payload = await res.json()
    streams.value = markRaw(withSmoothedGrade(payload.streams || {}))
    streamExclusions.value = payload.stream_exclusions || {}
    ignoredStreams.value = markRaw(payload.ignored_streams || {})
    // Une activité sans GPS (squash, tapis, muscu…) n'a pas de flux `distance` :
    // l'axe des abscisses par défaut n'a alors rien à mesurer, on bascule sur le temps.
    if (!streams.value.distance?.data?.length) xAxis.value = 'time'
  } catch (e) {
    streamsError.value = e.message
  } finally {
    streamsLoading.value = false
  }
}

// Les exclusions changent les streams ET tout ce qui en dérive côté serveur (résumé
// de l'activité, courbe de puissance, rangs, zones, TSS) : on remplace les streams
// d'un bloc puis on relit le reste. Les zones se rechargent à la réouverture de l'onglet.
async function onExclusionsUpdated(payload) {
  streams.value = markRaw(withSmoothedGrade(payload.streams || {}))
  ignoredStreams.value = markRaw(payload.ignored_streams || {})
  streamExclusions.value = payload.stream_exclusions || {}
  clearSelection()
  await fetchActivity()
  fetchPeakPowerRanks()
  fetchBestEfforts()
  fetchSki()
  fetchTour()
  fetchSwim()
}

async function fetchPhotos() {
  if (!photosUrl.value) { photos.value = []; return }
  try {
    const res = await fetch(photosUrl.value, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) return
    const payload = await res.json()
    photos.value = Array.isArray(payload.photos) ? payload.photos : []
  } catch {
    photos.value = []
  }
}

// Conditions météo du jour de l'activité. Best-effort : on lit la position de
// départ (start_latlng) et l'heure UTC (start_date) puis on interroge notre proxy
// Open-Meteo. Sans coordonnées ou sans date, on n'affiche rien.
async function fetchWeather() {
  weather.value = null
  const ll = activity.value?.start_latlng
  const at = activity.value?.start_date || activity.value?.start_date_local
  if (!Array.isArray(ll) || ll.length !== 2 || !at) return
  const [lat, lng] = ll
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return

  weatherLoading.value = true
  try {
    const url = `/api/weather?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}&at=${encodeURIComponent(at)}`
    const res = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    if (res.status === 204 || !res.ok) return
    const payload = await res.json()
    weather.value = payload.weather || null
  } catch {
    // Best-effort — le bandeau conditions s'affiche sans la météo (matériel seul).
  } finally {
    weatherLoading.value = false
  }
}

// All-time peak-power ranks — works for both Strava (cached server-side) and
// imported (persisted alongside the FIT data).
async function fetchPeakPowerRanks() {
  peakPowerRanks.value = null
  if (friendMode.value) return
  try {
    const res = await fetch(peakPowerRanksUrl.value, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) return
    peakPowerRanks.value = await res.json()
  } catch {
    // Best-effort — the table still renders without rank badges.
  }
}

// All-time / per-year ranks of this activity (distance, elevation, duration).
// Best-effort — the medals section simply stays hidden without it.
async function fetchBestEfforts() {
  bestEfforts.value = null
  if (friendMode.value) return
  try {
    const res = await fetch(bestEffortsUrl.value, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
    })
    if (!res.ok) return
    const payload = await res.json()
    bestEfforts.value = payload && payload.metrics ? payload : null
  } catch {
    // Best-effort — the rest of the stats render fine without it.
  }
}

// ─── Persistence watchers (children mutate via v-model) ──────────────────
watch(galleryCollapsed, (v) => {
  try { localStorage.setItem('sportsScope.galleryCollapsed', v ? '1' : '0') } catch { /* ignore */ }
})
watch(statsCollapsed, (v) => {
  try { localStorage.setItem('sportsScope.statsCollapsed', v ? '1' : '0') } catch { /* ignore */ }
})
watch(chartsCollapsed, (v) => {
  try { localStorage.setItem('sportsScope.chartsCollapsed', v ? '1' : '0') } catch { /* ignore */ }
})

onMounted(async () => {
  fetchPhotos()
  // Les streams ne dépendent pas du détail : on les demande en même temps. Le détail
  // peut prendre plus d'une seconde (appel Strava quand le cache est froid), et les
  // streams d'une longue sortie pèsent plusieurs Mo — les enchaîner additionnait les deux.
  const streamsDone = fetchStreams()
  await fetchActivity()
  if (!activity.value) return
  // Fire-and-forget — le bandeau conditions se remplit dès que la météo arrive.
  fetchWeather()
  await streamsDone
  // Après les streams : c'est leur première récupération qui les enregistre côté serveur.
  await fetchSki()
  fetchTour()
  fetchSwim()
  // Fire-and-forget — the table renders fine without ranks.
  fetchPeakPowerRanks()
  // Fire-and-forget — the medals section stays hidden until it arrives.
  fetchBestEfforts()
})
</script>

<template>
  <div>
    <div v-if="loading" class="text-muted d-flex align-items-center gap-2">
      <span class="spinner-border spinner-border-sm text-warning" aria-hidden="true"></span>
      <span>Loading…</span>
    </div>
    <div v-else-if="error" class="alert alert-danger d-flex align-items-center gap-2">
      <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
      <span>{{ error }}</span>
    </div>
    <div v-else-if="activity">
      <!-- Onglet Segments : la carte se colle en haut pour rester visible pendant
           qu'on parcourt la liste — c'est là qu'on lit le surlignage du segment
           survolé ou épinglé. -->
      <ActivityMapCard
        :sticky="effectiveTab === 'segments'"
        :activity="activity"
        :activity-id="ownActivityId"
        :source="props.source"
        :streams="displayStreams"
        :climbs="climbs"
        :ski="mapSki"
        :photos="photos"
        :selection="selection"
        :preview-range="hoveredSegmentRange"
        :explored-ranges="showExplored ? exploredRanges : null"
        :new-ranges="exploredRanges"
        :visible-streams="visibleStreams"
        :x-axis="xAxis"
        v-model:hovered-climb-start-idx="hoveredClimbStartIdx"
        v-model:lightbox-index="lightboxIndex"
        :locale-prefix="localePrefix"
        :can-ignore="!friendMode && typeof activity.ignored === 'boolean'"
        :ignore-error="ignoreError"
        @toggle-ignored="toggleIgnored"
        @update:show-grade="showGrade = $event"
        @select-segment="(s, e) => setSelection(s, e)"
        @clear-selection="clearSelection"
      />

      <!-- Matériel Strava + météo du jour (best-effort). -->
      <ActivityConditions
        :activity="activity"
        :weather="weather"
        :weather-loading="weatherLoading"
      />

      <!-- Visibilité de la sortie auprès des amis (défaut du compte, ou forcée dans un sens). -->
      <div v-if="!friendMode" class="d-flex align-items-center gap-2 mb-2">
        <label for="friends-visibility" class="small text-muted mb-0">{{ t('friends.visibility') }}</label>
        <select id="friends-visibility" v-model="friendsVisibility" class="form-select form-select-sm w-auto" @change="saveVisibility">
          <option value="default">{{ t('friends.visibility_default') }}</option>
          <option value="shared">{{ t('friends.visibility_shared') }}</option>
          <option value="private">{{ t('friends.visibility_private') }}</option>
        </select>
        <span v-if="visibilityError" class="text-danger small">{{ t('friends.error') }}</span>
      </div>

      <!-- Envoi de la sortie importée vers Strava (TCX reconstruit côté serveur). -->
      <StravaUploadButton
        v-if="props.source === 'imported' && !friendMode"
        :activity-id="props.activityId"
        :status="activity.strava_upload_status || null"
        :strava-activity-id="activity.strava_activity_id || null"
        :upload-error="activity.strava_upload_error || null"
        :can-upload="!!activity.strava_can_upload"
        :strava-linked="!!activity.strava_linked"
        @refresh="fetchActivity"
      />

      <!-- Signalement discret des anomalies d'enregistrement (n'altère aucun calcul). -->
      <ActivityDataQuality :flags="qualityFlags" />

      <!-- Onglets d'analyse — la carte ci-dessus reste toujours visible. -->
      <div class="btn-group btn-group-sm activity-tabs mt-3" role="group" :aria-label="t('strava.tabs.analysis')">
        <button
          v-if="hasPhotos"
          type="button"
          class="btn d-flex align-items-center gap-2"
          :class="effectiveTab === 'photos' ? 'btn-warning' : 'btn-outline-secondary'"
          :aria-pressed="effectiveTab === 'photos'"
          :title="t('strava.tabs.photos')"
          @click="activeTab = 'photos'"
        >
          <i class="fa-solid fa-images" aria-hidden="true"></i>
          <span class="tab-label">{{ t('strava.tabs.photos') }} ({{ photos.length }})</span>
        </button>
        <button
          type="button"
          class="btn d-flex align-items-center gap-2"
          :class="effectiveTab === 'power' ? 'btn-warning' : 'btn-outline-secondary'"
          :aria-pressed="effectiveTab === 'power'"
          :title="t('strava.tabs.stats')"
          @click="activeTab = 'power'"
        >
          <i class="fa-solid fa-bolt" aria-hidden="true"></i>
          <span class="tab-label">{{ t('strava.tabs.stats') }}</span>
        </button>
        <button
          type="button"
          class="btn d-flex align-items-center gap-2"
          :class="effectiveTab === 'analysis' ? 'btn-warning' : 'btn-outline-secondary'"
          :aria-pressed="effectiveTab === 'analysis'"
          :title="t('strava.tabs.analysis')"
          @click="activeTab = 'analysis'"
        >
          <i class="fa-solid fa-chart-line" aria-hidden="true"></i>
          <span class="tab-label">{{ t('strava.tabs.analysis') }}</span>
        </button>
        <button
          v-if="!friendMode"
          type="button"
          class="btn d-flex align-items-center gap-2"
          :class="effectiveTab === 'zones' ? 'btn-warning' : 'btn-outline-secondary'"
          :aria-pressed="effectiveTab === 'zones'"
          :title="t('strava.tabs.zones')"
          @click="activeTab = 'zones'"
        >
          <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
          <span class="tab-label">{{ t('strava.tabs.zones') }}</span>
        </button>
        <button
          v-if="!friendMode"
          type="button"
          class="btn d-flex align-items-center gap-2"
          :class="effectiveTab === 'segments' ? 'btn-warning' : 'btn-outline-secondary'"
          :aria-pressed="effectiveTab === 'segments'"
          :title="t('strava.tabs.segments')"
          @click="activeTab = 'segments'"
        >
          <i class="fa-solid fa-route" aria-hidden="true"></i>
          <span class="tab-label">{{ t('strava.tabs.segments') }}</span>
        </button>
      </div>

      <!-- PhotoGallery reste toujours monté (même hors onglet) pour que la
           lightbox déclenchée par les marqueurs photo de la carte fonctionne
           quel que soit l'onglet actif ; seule sa grille suit l'onglet. -->
      <PhotoGallery
        :photos="photos"
        :active="effectiveTab === 'photos'"
        v-model:lightbox-index="lightboxIndex"
        v-model:collapsed="galleryCollapsed"
      />

      <ActivityStats
        v-if="effectiveTab === 'power'"
        class="mb-3"
        :moving-stats="downhill ? null : movingStats"
        :explored="explored"
        :ground-kind="newGroundKind(sportType(activity))"
        :explored-active="showExplored"
        @toggle-explored="showExplored = !showExplored"
        :global-vam="globalVam"
        :training-metrics="trainingMetrics"
        :decoupling="decoupling"
        :efficiency="efficiency"
        :grade-adjusted="gradeAdjusted"
        :segment-summary="segmentSummary"
        :splits="splits"
        :ski-report="skiReport"
        :tour-report="tourReport"
        :streams="streams"
        :swim-activity="swimming ? activity : null"
        :swim-open-water="openWater"
        :swim-report="swimReport"
        :laps="laps"
        :climbs-with-vam="climbsWithVam"
        :intervals="intervals"
        :ride-efforts="rideEfforts"
        :peak-powers="peakPowers"
        :power-curve="powerCurve"
        :peak-power-ranks="peakPowerRanks"
        :thresholds="peakPowerRanks?.thresholds || null"
        :avg-watts="activity?.average_watts ?? null"
        :best-efforts="bestEfforts"
        :selection="selection"
        v-model:hovered-climb-start-idx="hoveredClimbStartIdx"
        v-model:hovered-peak-duration="hoveredPeakDuration"
        v-model:collapsed="statsCollapsed"
        @select-segment="(s, e) => setSelection(s, e)"
      />

      <ActivityStreamExclusions
        v-if="effectiveTab === 'analysis' && streams && !friendMode"
        :url="exclusionsUrl"
        :streams="streams"
        :exclusions="streamExclusions"
        :selection="selection"
        @updated="onExclusionsUpdated"
      />

      <ActivityCharts
        v-if="effectiveTab === 'analysis'"
        class="mb-3"
        :activity-id="ownActivityId"
        :source="props.source"
        :streams="displayStreams"
        :activity="activity"
        :streams-loading="streamsLoading"
        :streams-error="streamsError"
        :selection="selection"
        :exclusions="streamExclusions"
        :ignored-streams="ignoredStreams"
        :laps="laps"
        :show-grade="showGrade"
        v-model:x-axis="xAxis"
        v-model:visible-streams="visibleStreams"
        v-model:zoom-range="zoomRange"
        v-model:collapsed="chartsCollapsed"
        @select-segment="(s, e) => setSelection(s, e)"
        @clear-selection="clearSelection"
      />

      <!-- Zones d'intensité de la sortie : chargé paresseusement à l'affichage de
           l'onglet (la logique de zonage + les seuils viennent du serveur). -->
      <ActivityZones
        v-if="effectiveTab === 'zones'"
        class="mb-3"
        :activity-id="props.activityId"
        :source="props.source"
        :active="effectiveTab === 'zones'"
      />

      <!-- Sorties au tracé voisin, avec accès à la comparaison côte à côte. -->
      <ActivitySimilar
        v-if="effectiveTab === 'segments'"
        :activity-id="props.activityId"
        :source="props.source"
        :active="effectiveTab === 'segments'"
      />

      <!-- Comparaison d'un tronçon choisi à la main : même sélection partagée, mais
           la plage vient de l'utilisateur et non de la découverte automatique. -->
      <SegmentCompare
        v-if="effectiveTab === 'segments'"
        :activity-id="props.activityId"
        :source="props.source"
        :is-run="isRun(activity)"
        :is-swim="swimming"
        :selection="selection"
        :activity-date="activity?.start_date_local || activity?.start_date || ''"
      />

      <!-- Portions déjà parcourues lors d'autres sorties : découvertes côté serveur
           (SegmentMatcher), chargées à l'affichage de l'onglet. Le survol d'une ligne
           passe par le `selection` déjà partagé avec la carte et les graphiques. -->
      <ActivitySegments
        v-if="effectiveTab === 'segments'"
        class="mb-3"
        :activity-id="props.activityId"
        :source="props.source"
        :is-run="isRun(activity)"
        :is-swim="swimming"
        :active="effectiveTab === 'segments'"
        :selection="selection"
        :activity-date="activity?.start_date_local || activity?.start_date || ''"
        @hover="hoverSegment"
        @select="selectSegment"
      />

      <!-- Contribution à la cible hebdomadaire — seulement si la sortie tombe dans la
           semaine en cours (silencieux sinon, cf. le composant). En fin de page :
           contexte secondaire, pas une métrique de la sortie elle-même. -->
      <ActivityWeekProgress v-if="!friendMode" :activity-date="activity?.start_date_local || activity?.start_date || ''" />
    </div>
  </div>
</template>

<style scoped>
/* Cinq onglets à libellé ne tiennent pas sur la largeur d'un téléphone : sous 576 px,
   seul l'onglet ACTIF garde son texte (il dit où on est), les autres se réduisent à
   leur icône — leur libellé reste dans `title`/`aria-pressed`. Rien ne déborde et on
   évite une barre à défilement horizontal, où les onglets de droite seraient
   invisibles. */
@media (max-width: 575.98px) {
  .activity-tabs .btn {
    padding-left: 0.6rem;
    padding-right: 0.6rem;
  }
  .activity-tabs .btn:not(.btn-warning) .tab-label {
    display: none;
  }
}
</style>
