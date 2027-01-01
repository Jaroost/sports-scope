<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { t } from '../i18n'
import { mapStyleFor, MAP_STYLES } from '../mapStyles'
import MapStyleDropdown from './MapStyleDropdown.vue'
import LiveShareProfile from './LiveShareProfile.vue'
import { NO_PROGRESS, advanceProgress } from '../liveProgress'
import { buildDistancesM } from '../routeHelpers'
import { formatPace } from '../activityHelpers'
import type { Coord, LngLat } from '../routeHelpers'
import type { LiveSample } from '../liveActivity'
import { pisteColor, type SkiReport } from '../skiRuns'

// Chargé seulement si la personne suivie partage ses capteurs (Chart.js et stats d'activité).
const LiveActivityPanel = defineAsyncComponent(() => import('./LiveActivityPanel.vue'))

// Page publique d'un partage de position en direct (LiveSharesController#page). Aucun compte :
// le jeton du lien est le seul secret. Sondage du flux JSON toutes les POLL_MS ; un 404 veut
// dire « terminé » (arrêté, expiré, ou jeton inconnu — on ne distingue pas, exprès).

const props = defineProps<{ token: string }>()

interface Feed {
  name: string | null
  lat: number | null
  lng: number | null
  speed_kmh: number | null
  heading: number | null
  fix_at: string | null
  stale: boolean
  trail: [number, number][]
  route_key: string
  // Absent quand on a déjà ce tracé (`?route=<route_key>`). L'altitude peut manquer.
  route?: number[][]
  expires_at: string
  // Mesures des capteurs, nulles tant qu'elles ne sont pas partagées.
  samples_from: number | null
  samples_at: number | null
  sport: string | null
}

const POLL_MS = 10_000
// Fond choisi par le lecteur : pas de compte ici, on le retient dans son navigateur.
const STYLE_KEY = 'sportsScope.liveMapStyle'

function storedStyle(): string {
  try {
    const id = localStorage.getItem(STYLE_KEY)
    if (id && MAP_STYLES.some((s) => s.id === id)) return id
  } catch {
    // Stockage refusé (navigation privée) : le fond par défaut.
  }
  return 'cyclosm'
}

const mapEl = useTemplateRef<HTMLDivElement>('mapEl')
const feed = ref<Feed | null>(null)
const status = ref<'loading' | 'live' | 'ended' | 'error'>('loading')
const following = ref(true)
const mapStyleId = ref(storedStyle())
// Rafraîchit « il y a X min » entre deux sondages.
const now = ref(Date.now())

let map: any = null
let marker: any = null
let timer: ReturnType<typeof setInterval> | null = null
let tick: ReturnType<typeof setInterval> | null = null
let fittedOnce = false
// L'itinéraire suivi, gardé hors du flux : il n'y revient que lorsqu'il change.
let routeKey = ''
let route: Coord[] = []
let routeDistM: number[] = []
const profileRoute = shallowRef<Coord[]>([])
const hasRoute = computed(() => profileRoute.value.length >= 2)
const doneM = ref(0)
// Avancement au dernier point de traînée traité, pour ne rejouer que les nouveaux.
let progress = NO_PROGRESS
let trailStart = ''
const samples = shallowRef<LiveSample[]>([])
// FTP et seuil cardiaque de la personne suivie, reçus avec la première page de mesures.
const thresholds = shallowRef<{ ftp: number | null; lthr: number | null } | null>(null)
const ski = shallowRef<SkiReport['analysis'] | null>(null)
// Arrivage de mesures déjà analysé : l'analyse porte sur toute la sortie.
let skiKey = ''
const statsOpen = ref(false)
const hasStats = computed(() => status.value !== 'ended' && samples.value.length > 0)
let samplesFrom: number | null = null
let fetchingSamples = false

const hasFix = computed(() => feed.value?.lat != null && feed.value?.lng != null)

// La vitesse de l'encart : une allure pour qui court.
const speedLabel = computed(() => {
  const kmh = feed.value?.speed_kmh
  if (kmh == null) return null
  const sport = feed.value?.sport
  if (sport !== 'running' && sport !== 'trail') return `${Math.round(kmh)} km/h`
  return kmh >= 1.8 ? `${formatPace(60 / kmh)} /km` : null
})

const ageLabel = computed(() => {
  const at = feed.value?.fix_at
  if (!at) return null
  const s = Math.max(0, Math.round((now.value - Date.parse(at)) / 1000))
  if (s < 45) return t('live_share.just_now')
  const m = Math.round(s / 60)
  if (m < 60) return t('live_share.minutes_ago', { count: m })
  return t('live_share.hours_ago', { count: Math.round((m / 60) * 10) / 10 })
})

async function poll() {
  try {
    // `omit` : pas de cookie, pas de session — le flux est public.
    const res = await fetch(`/api/live/${encodeURIComponent(props.token)}?route=${encodeURIComponent(routeKey)}`, {
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (res.status === 404) { status.value = 'ended'; stopPolling(); return }
    if (!res.ok) { status.value = status.value === 'live' ? 'live' : 'error'; return }
    feed.value = (await res.json()) as Feed
    if (feed.value.route) {
      routeKey = feed.value.route_key
      route = feed.value.route.map(([lng, lat, ele]) => [lng, lat, ele ?? null])
      routeDistM = buildDistancesM(route)
      profileRoute.value = route
      progress = NO_PROGRESS
      trailStart = ''
      drawRoute()
    }
    updateProgress(feed.value)
    status.value = 'live'
    draw()
    void fetchSamples().then(fetchSki)
  } catch {
    // Réseau coupé : on garde la dernière position affichée, le sondage suivant réessaiera.
    if (status.value === 'loading') status.value = 'error'
  }
}

// Seulement ce qui manque : une sortie de plusieurs heures pèserait des centaines de Ko à
// chaque sondage. `samples_from` change quand la série repart de zéro (nouvelle sortie,
// capteurs coupés puis réactivés) ; nul, les mesures ont été effacées.
async function fetchSamples() {
  if (fetchingSamples) return
  const from = feed.value?.samples_from ?? null
  const until = feed.value?.samples_at ?? null
  if (from !== samplesFrom) {
    samplesFrom = from
    samples.value = []
    thresholds.value = null
  }
  if (until == null) return

  fetchingSamples = true
  try {
    let received = samples.value
    for (;;) {
      const since = (received.at(-1)?.[0] as number | undefined) ?? 0
      if (since >= until) break
      const res = await fetch(`/api/live/${encodeURIComponent(props.token)}/samples?since=${since}`, {
        credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      })
      if (!res.ok) break
      const page = (await res.json()) as { from: number | null; points: LiveSample[]; more: boolean; thresholds?: typeof thresholds.value }
      if (page.from !== from || page.points.length === 0) break
      if (page.thresholds) thresholds.value = page.thresholds
      received = received.concat(page.points)
      if (!page.more) break
    }
    if (received !== samples.value && samplesFrom === from) samples.value = received
  } catch {
    // Le sondage suivant réessaiera.
  } finally {
    fetchingSamples = false
  }
}

// Ski alpin / snowboard : le site découpe la sortie en descentes et nomme les pistes.
async function fetchSki() {
  const sport = feed.value?.sport
  if ((sport !== 'alpine_ski' && sport !== 'snowboard') || samples.value.length === 0) {
    skiKey = ''
    if (ski.value) { ski.value = null; drawPistes() }
    return
  }
  const key = `${samplesFrom}-${samples.value.length}`
  if (key === skiKey) return
  try {
    const res = await fetch(`/api/live/${encodeURIComponent(props.token)}/ski`, {
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (res.status !== 200) return
    ski.value = ((await res.json()) as { analysis: SkiReport['analysis'] }).analysis
    skiKey = key
    drawPistes()
  } catch {
    // Le sondage suivant réessaiera.
  }
}

// Les descentes sur la carte, à la couleur de la piste suivie (rose hors piste).
function pisteFeatures() {
  const features = (ski.value?.runs ?? []).flatMap((run) => run.sections.map(([from, to, difficulty]) => ({
    type: 'Feature',
    properties: { color: difficulty ? pisteColor(difficulty) : '#d63384' },
    geometry: {
      type: 'LineString',
      coordinates: samples.value.slice(from, to + 1).filter((s) => s[1] != null).map((s) => [s[2], s[1]]),
    },
  })))
  return { type: 'FeatureCollection', features: features.filter((f) => f.geometry.coordinates.length >= 2) }
}

function drawPistes() {
  map?.getSource('pistes')?.setData(pisteFeatures())
}

// La traînée puis la position actuelle, rejouées sur l'itinéraire.
function updateProgress(f: Feed) {
  if (route.length < 2) { doneM.value = 0; return }
  // La traînée change de début (trajet antérieur reçu) ou est éclaircie : on rejoue tout.
  const start = String(f.trail[0] ?? '')
  let from = 0
  if (start === trailStart && progress.last) {
    const [lng, lat] = progress.last
    for (let i = f.trail.length - 1; i >= 0; i--) {
      if (f.trail[i][0] === lng && f.trail[i][1] === lat) { from = i + 1; break }
    }
  }
  if (from === 0) progress = NO_PROGRESS
  trailStart = start
  const step = (state: typeof progress, pos: LngLat) => advanceProgress(state, pos, route, routeDistM)
  progress = f.trail.slice(from).reduce(step, progress)
  doneM.value = (f.lat != null && f.lng != null ? step(progress, [f.lng, f.lat]) : progress).doneM
}

function stopPolling() {
  if (timer) { clearInterval(timer); timer = null }
}

function draw() {
  const f = feed.value
  if (!map || !f || f.lat == null || f.lng == null) return
  const pos: [number, number] = [f.lng, f.lat]

  const src = map.getSource('trail')
  if (src) {
    src.setData({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: f.trail.length >= 2 ? f.trail : [pos, pos] },
      properties: {},
    })
  }
  marker?.setLngLat(pos)
  const el = marker?.getElement() as HTMLElement | undefined
  // Le marqueur n'est montré qu'avec une première position.
  if (el) { el.style.display = ''; el.classList.toggle('live-stale', f.stale) }

  if (!fittedOnce) {
    fittedOnce = true
    map.jumpTo({ center: pos, zoom: 14 })
  } else if (following.value) {
    map.easeTo({ center: pos, duration: 800 })
  }
}

function line(coordinates: number[][]) {
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }
}

function drawRoute() {
  map?.getSource('route')?.setData(route.length >= 2 ? line(route) : { type: 'FeatureCollection', features: [] })
}

// Sources et couches des tracés : `setStyle` les emporte, il faut les reposer à chaque fond.
// Le marqueur, élément DOM, survit au changement.
function installTrail() {
  if (map.getSource('trail')) return
  // L'itinéraire d'abord, dessous : le trajet parcouru le recouvre à mesure.
  map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  map.addLayer({
    id: 'route-line', type: 'line', source: 'route',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#f97316', 'line-width': 7, 'line-opacity': 0.75 },
  })
  map.addSource('trail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  map.addLayer({
    id: 'trail-line', type: 'line', source: 'trail',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': '#0d6efd', 'line-width': 4, 'line-opacity': 0.9 },
  })
  map.addSource('pistes', { type: 'geojson', data: pisteFeatures() })
  map.addLayer({
    id: 'pistes-line', type: 'line', source: 'pistes',
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 5 },
  })
  drawRoute()
  draw()
}

function setMapStyle(id: string) {
  if (id === mapStyleId.value) return
  mapStyleId.value = id
  try { localStorage.setItem(STYLE_KEY, id) } catch { /* le choix vaudra pour cette visite */ }
  if (!map) return
  map.setStyle(mapStyleFor(id) as any, { diff: false })
  map.once('style.load', installTrail)
}

function recenter() {
  following.value = true
  const f = feed.value
  if (map && f?.lat != null && f?.lng != null) map.easeTo({ center: [f.lng, f.lat], duration: 500 })
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') statsOpen.value = false
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  const maplibregl = (await import('maplibre-gl')).default
  await import('maplibre-gl/dist/maplibre-gl.css')
  if (!mapEl.value) return
  map = new maplibregl.Map({
    container: mapEl.value,
    style: mapStyleFor(mapStyleId.value) as any,
    center: [8.2, 46.8],
    zoom: 6,
    attributionControl: { compact: true },
    // Le jeton est dans l'URL de la page : jamais en `Referer` vers les serveurs de tuiles.
    transformRequest: (url: string) => ({ url, referrerPolicy: 'no-referrer' } as any),
  })

  const el = document.createElement('div')
  el.className = 'live-marker'
  marker = new maplibregl.Marker({ element: el })

  marker.setLngLat([8.2, 46.8]).addTo(map)
  el.style.display = 'none'
  map.on('load', installTrail)
  // Un geste de l'utilisateur détache le suivi (le bouton « Recentrer » le rend).
  map.on('dragstart', () => { following.value = false })

  await poll()
  if (status.value !== 'ended') timer = setInterval(poll, POLL_MS)
  tick = setInterval(() => { now.value = Date.now() }, 15_000)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  stopPolling()
  if (tick) clearInterval(tick)
  map?.remove()
})
</script>

<template>
  <div class="live-share">
    <div class="live-map-wrap">
      <div ref="mapEl" class="live-map"></div>

      <div class="live-top">
        <div class="live-card shadow">
          <template v-if="status === 'loading'">
            <span class="text-secondary">{{ t('live_share.loading') }}</span>
          </template>
          <template v-else-if="status === 'ended'">
            <strong>{{ t('live_share.ended_title') }}</strong>
            <div class="text-secondary small">{{ t('live_share.ended_hint') }}</div>
          </template>
          <template v-else-if="status === 'error'">
            <strong>{{ t('live_share.error_title') }}</strong>
            <div class="text-secondary small">{{ t('live_share.error_hint') }}</div>
          </template>
          <template v-else>
            <div class="d-flex align-items-center gap-2">
              <span class="live-dot" :class="{ 'live-dot-stale': feed?.stale || !hasFix }"></span>
              <strong>{{ feed?.name ? t('live_share.title_named', { name: feed.name }) : t('live_share.title') }}</strong>
            </div>
            <div v-if="!hasFix" class="text-secondary small">{{ t('live_share.waiting_fix') }}</div>
            <div v-else class="small" :class="feed?.stale ? 'text-warning-emphasis' : 'text-secondary'">
              {{ ageLabel }}<template v-if="speedLabel && !feed?.stale"> · {{ speedLabel }}</template>
            </div>
            <div v-if="feed?.stale && hasFix" class="small text-warning-emphasis">{{ t('live_share.stale_hint') }}</div>
            <div class="d-flex flex-wrap column-gap-3 small text-secondary">
              <span><span class="live-key live-key-trail"></span>{{ t('live_share.legend_trail') }}</span>
              <span v-if="hasRoute"><span class="live-key live-key-route"></span>{{ t('live_share.legend_route') }}</span>
            </div>
            <button v-if="hasStats" type="button" class="btn btn-sm btn-primary mt-2" @click="statsOpen = true">
              <i class="fa-solid fa-chart-line me-1" aria-hidden="true"></i>{{ t('live_share.sensors.open') }}
            </button>
          </template>
        </div>
        <MapStyleDropdown :model-value="mapStyleId" @update:model-value="setMapStyle" />
      </div>

      <button v-if="status === 'live' && hasFix && !following" type="button" class="btn btn-light shadow live-recenter" @click="recenter">
        <i class="fa-solid fa-location-crosshairs" aria-hidden="true"></i> {{ t('live_share.recenter') }}
      </button>
    </div>
    <LiveShareProfile v-if="status !== 'ended' && hasRoute" :route="profileRoute" :done-m="doneM" />

    <div v-if="statsOpen && hasStats" class="live-stats" role="dialog" aria-modal="true" :aria-label="t('live_share.sensors.open')">
      <div class="live-stats-header border-bottom">
        <strong>{{ feed?.name ? t('live_share.title_named', { name: feed.name }) : t('live_share.title') }}</strong>
        <span class="small text-secondary">{{ ageLabel }}</span>
        <button type="button" class="btn-close ms-auto" :aria-label="t('live_share.sensors.close')" @click="statsOpen = false"></button>
      </div>
      <div class="live-stats-body">
        <LiveActivityPanel :samples="samples" :thresholds="thresholds" :sport="feed?.sport" :ski="ski" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.live-share { display: flex; flex-direction: column; height: 100dvh; }
.live-map-wrap { position: relative; flex: 1; min-height: 0; }
.live-map { position: absolute; inset: 0; }
/* Sous les infobulles de Bootstrap (1070+), au-dessus de la carte et du profil. */
.live-stats {
  position: fixed; inset: 0; z-index: 1050; display: flex; flex-direction: column;
  background: var(--bs-body-bg); color: var(--bs-body-color);
}
.live-stats-header {
  display: flex; align-items: center; gap: 10px;
  padding: calc(10px + env(safe-area-inset-top)) 16px 10px;
}
.live-stats-body { flex: 1; min-height: 0; overflow-y: auto; }
/* Pas de barre de navigation ici : l'en-tête des graphiques colle au haut de la fenêtre. */
.live-stats-body :deep(.charts-sticky-header) { top: 0; }
.live-top {
  position: absolute; left: 12px; right: 12px; top: calc(12px + env(safe-area-inset-top)); z-index: 3;
  display: flex; flex-direction: column; align-items: flex-start; gap: 8px;
  /* La colonne ne doit pas prendre les gestes destinés à la carte à côté du bouton. */
  pointer-events: none;
}
.live-top > * { pointer-events: auto; }
.live-card {
  align-self: stretch; max-width: 420px; padding: 10px 14px; border-radius: 12px;
  background: rgba(var(--bs-body-bg-rgb), 0.94); color: var(--bs-body-color);
}
.live-key { display: inline-block; width: 14px; height: 4px; border-radius: 2px; margin-right: 6px; vertical-align: middle; }
.live-key-trail { background: #0d6efd; }
.live-key-route { background: #f97316; }
.live-recenter { position: absolute; right: 12px; bottom: 40px; }
.live-dot { width: 10px; height: 10px; border-radius: 50%; background: #198754; box-shadow: 0 0 0 0 rgba(25, 135, 84, .6); animation: live-pulse 1.8s infinite; }
.live-dot-stale { background: #ffc107; animation: none; }
@keyframes live-pulse { 70% { box-shadow: 0 0 0 10px rgba(25, 135, 84, 0); } 100% { box-shadow: 0 0 0 0 rgba(25, 135, 84, 0); } }
</style>

<style>
.live-marker {
  width: 22px; height: 22px; border-radius: 50%;
  background: #0d6efd; border: 3px solid #fff; box-shadow: 0 0 0 2px rgba(13, 110, 253, .35), 0 2px 6px rgba(0, 0, 0, .4);
}
.live-marker.live-stale { background: #adb5bd; box-shadow: 0 2px 6px rgba(0, 0, 0, .4); }
</style>
