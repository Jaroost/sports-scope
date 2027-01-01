<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { buildDistancesM, colorForGrade, formatKm, gradeForIndex } from '../routeHelpers'
import type { Coord } from '../routeHelpers'
import { cumulativeGain, valueAt } from '../liveProgress'

// Profil d'altitude de l'itinéraire d'un partage en direct : aplat aux couleurs de pente du
// site, trait bleu pour le fait et orange pour le restant (les couleurs de la carte).
const props = defineProps<{ route: Coord[]; doneM: number }>()

const OPEN_KEY = 'sportsScope.liveProfile'
// Pas de compte sur cette page, donc pas de réglage de lissage ; large, les points partagés
// étant espacés.
const SMOOTHING_M = 150
const W = 1000
const H = 100
const PAD = 4

function storedOpen(): boolean {
  try { return localStorage.getItem(OPEN_KEY) !== '0' } catch { return true }
}
const open = ref(storedOpen())
function toggle() {
  open.value = !open.value
  try { localStorage.setItem(OPEN_KEY, open.value ? '1' : '0') } catch { /* vaudra pour cette visite */ }
}

const cum = computed(() => buildDistancesM(props.route))
const total = computed(() => cum.value[cum.value.length - 1] || 0)
const done = computed(() => Math.max(0, Math.min(props.doneM, total.value)))
const hasElevation = computed(() => props.route.filter((p) => p[2] != null).length >= 2)
const gain = computed(() => cumulativeGain(props.route))
const gainDone = computed(() => Math.round(valueAt(gain.value, cum.value, done.value)))
const gainLeft = computed(() => Math.round(gain.value[gain.value.length - 1] || 0) - gainDone.value)

// Sommets du profil dans le repère du SVG ; un point sans altitude est sauté.
const shape = computed(() => {
  if (!hasElevation.value || total.value <= 0) return null
  const alts = props.route.map((p) => p[2])
  const known = alts.filter((a): a is number => a != null)
  const min = Math.min(...known)
  // Un plancher d'amplitude : sans lui, un parcours plat dessinerait des montagnes.
  const span = Math.max(Math.max(...known) - min, 50)
  const points: { d: number; x: number; y: number; i: number }[] = []
  alts.forEach((a, i) => {
    if (a == null) return
    points.push({ i, d: cum.value[i], x: (cum.value[i] / total.value) * W, y: H - PAD - ((a - min) / span) * (H - 2 * PAD) })
  })
  const areas: { color: string; path: string }[] = []
  let run: typeof points = []
  let color = ''
  const flush = () => {
    if (run.length < 2) return
    const line = run.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' L')
    areas.push({ color, path: `M${run[0].x.toFixed(2)},${H} L${line} L${run[run.length - 1].x.toFixed(2)},${H} Z` })
  }
  for (let k = 0; k < points.length - 1; k++) {
    const next = colorForGrade(gradeForIndex(points[k].i, alts, cum.value, SMOOTHING_M))
    if (next !== color) {
      flush()
      run = [points[k]]
      color = next
    }
    run.push(points[k + 1])
  }
  flush()
  return { points, areas }
})

// Le trait coupé à la position actuelle.
const lines = computed(() => {
  if (!shape.value) return null
  const { points } = shape.value
  const x = (done.value / total.value) * W
  const after = points.findIndex((p) => p.d > done.value)
  const before = after < 0 ? points : points.slice(0, after)
  const rest = after < 0 ? [] : points.slice(after)
  const a = before[before.length - 1]
  const b = rest[0]
  const cut = a && b && b.d > a.d ? [{ x, y: a.y + ((done.value - a.d) / (b.d - a.d)) * (b.y - a.y) }] : []
  const text = (list: { x: number; y: number }[]) => list.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')
  return { x, done: text([...before, ...cut]), left: text([...cut, ...rest]) }
})
</script>

<template>
  <div class="live-profile">
    <button type="button" class="btn btn-sm w-100 live-profile-toggle" :aria-expanded="open" @click="toggle">
      <i class="fa-solid" :class="open ? 'fa-chevron-down' : 'fa-chevron-up'" aria-hidden="true"></i>
      {{ open ? t('live_share.profile_hide') : t('live_share.profile_show') }}
    </button>
    <div v-if="open" class="px-3 pb-2">
      <svg v-if="shape && lines" class="live-profile-chart" :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none"
           role="img" :aria-label="t('live_share.profile')">
        <path v-for="(area, i) in shape.areas" :key="i" :d="area.path" :fill="area.color" fill-opacity="0.45" />
        <polyline :points="lines.left" class="live-profile-line" stroke="#f97316" />
        <polyline :points="lines.done" class="live-profile-line" stroke="#0d6efd" />
        <line :x1="lines.x" :x2="lines.x" y1="0" :y2="H" class="live-profile-cursor" />
      </svg>
      <div class="live-profile-stats small">
        <span></span>
        <span class="text-secondary">{{ t('live_share.done') }}</span>
        <span class="text-secondary">{{ t('live_share.remaining') }}</span>
        <span class="text-secondary">km</span>
        <strong>{{ formatKm(done) }}</strong>
        <strong>{{ formatKm(total - done) }}</strong>
        <template v-if="hasElevation">
          <span class="text-secondary">{{ t('live_share.elevation_gain') }}</span>
          <strong>{{ gainDone }} m</strong>
          <strong>{{ gainLeft }} m</strong>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.live-profile {
  background: var(--bs-body-bg); color: var(--bs-body-color);
  border-top: 1px solid var(--bs-border-color);
  padding-bottom: env(safe-area-inset-bottom);
}
.live-profile-toggle { color: var(--bs-secondary-color); }
.live-profile-chart { display: block; width: 100%; height: clamp(70px, 16dvh, 160px); }
.live-profile-line { fill: none; stroke-width: 2.5px; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
.live-profile-cursor { stroke: var(--bs-body-color); stroke-width: 2px; vector-effect: non-scaling-stroke; }
.live-profile-stats {
  display: grid; grid-template-columns: auto 1fr 1fr; column-gap: 16px; margin-top: 6px;
  max-width: 420px;
}
</style>
