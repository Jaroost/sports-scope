<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { t } from '../i18n'
import { mapStyleFor } from '../mapStyles'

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
  expires_at: string
}

const POLL_MS = 10_000

const mapEl = useTemplateRef<HTMLDivElement>('mapEl')
const feed = ref<Feed | null>(null)
const status = ref<'loading' | 'live' | 'ended' | 'error'>('loading')
const following = ref(true)
// Rafraîchit « il y a X min » entre deux sondages.
const now = ref(Date.now())

let map: any = null
let marker: any = null
let timer: ReturnType<typeof setInterval> | null = null
let tick: ReturnType<typeof setInterval> | null = null
let mapReady = false
let fittedOnce = false

const hasFix = computed(() => feed.value?.lat != null && feed.value?.lng != null)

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
    const res = await fetch(`/api/live/${encodeURIComponent(props.token)}`, {
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    if (res.status === 404) { status.value = 'ended'; stopPolling(); return }
    if (!res.ok) { status.value = status.value === 'live' ? 'live' : 'error'; return }
    feed.value = (await res.json()) as Feed
    status.value = 'live'
    draw()
  } catch {
    // Réseau coupé : on garde la dernière position affichée, le sondage suivant réessaiera.
    if (status.value === 'loading') status.value = 'error'
  }
}

function stopPolling() {
  if (timer) { clearInterval(timer); timer = null }
}

function draw() {
  const f = feed.value
  if (!map || !mapReady || !f || f.lat == null || f.lng == null) return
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

function recenter() {
  following.value = true
  const f = feed.value
  if (map && f?.lat != null && f?.lng != null) map.easeTo({ center: [f.lng, f.lat], duration: 500 })
}

onMounted(async () => {
  const maplibregl = (await import('maplibre-gl')).default
  await import('maplibre-gl/dist/maplibre-gl.css')
  if (!mapEl.value) return
  map = new maplibregl.Map({
    container: mapEl.value,
    style: mapStyleFor('cyclosm') as any,
    center: [8.2, 46.8],
    zoom: 6,
    attributionControl: { compact: true },
    // Le jeton est dans l'URL de la page : jamais en `Referer` vers les serveurs de tuiles.
    transformRequest: (url: string) => ({ url, referrerPolicy: 'no-referrer' } as any),
  })
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right')

  const el = document.createElement('div')
  el.className = 'live-marker'
  marker = new maplibregl.Marker({ element: el })

  map.on('load', () => {
    map.addSource('trail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    map.addLayer({
      id: 'trail-line', type: 'line', source: 'trail',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#0d6efd', 'line-width': 5, 'line-opacity': 0.8 },
    })
    marker.setLngLat([8.2, 46.8]).addTo(map)
    marker.getElement().style.display = 'none'
    mapReady = true
    draw()
  })
  // Un geste de l'utilisateur détache le suivi (le bouton « Recentrer » le rend).
  map.on('dragstart', () => { following.value = false })

  await poll()
  if (status.value !== 'ended') timer = setInterval(poll, POLL_MS)
  tick = setInterval(() => { now.value = Date.now() }, 15_000)
})

onBeforeUnmount(() => {
  stopPolling()
  if (tick) clearInterval(tick)
  map?.remove()
})
</script>

<template>
  <div class="live-share">
    <div ref="mapEl" class="live-map"></div>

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
          {{ ageLabel }}<template v-if="feed?.speed_kmh != null && !feed?.stale"> · {{ Math.round(feed.speed_kmh) }} km/h</template>
        </div>
        <div v-if="feed?.stale && hasFix" class="small text-warning-emphasis">{{ t('live_share.stale_hint') }}</div>
      </template>
    </div>

    <button v-if="status === 'live' && hasFix && !following" type="button" class="btn btn-light shadow live-recenter" @click="recenter">
      <i class="fa-solid fa-location-crosshairs" aria-hidden="true"></i> {{ t('live_share.recenter') }}
    </button>
  </div>
</template>

<style scoped>
.live-share { position: relative; height: 100dvh; }
.live-map { position: absolute; inset: 0; }
.live-card {
  position: absolute; left: 12px; right: 12px; top: calc(12px + env(safe-area-inset-top));
  max-width: 420px; padding: 10px 14px; border-radius: 12px;
  background: rgba(var(--bs-body-bg-rgb), 0.94); color: var(--bs-body-color);
}
.live-recenter { position: absolute; right: 12px; bottom: calc(24px + env(safe-area-inset-bottom)); }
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
