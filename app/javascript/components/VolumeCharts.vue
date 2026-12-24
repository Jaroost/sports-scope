<script lang="ts">
export interface VolumePeriod {
  start: string
  distance_m: number
  count: number
  by_sport: Record<string, number>
}

export interface Volume {
  weekly: VolumePeriod[]
  monthly: VolumePeriod[]
}
</script>

<script setup lang="ts">
// Distance par semaine et par mois (page Performances), empilée par sport. Cliquer une
// barre filtre la page sur sa période ; recliquer la barre retenue retire le filtre.
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { orderedSports, sportColor } from '../sportColors'

const props = defineProps({
  volume: { type: Object as PropType<Volume>, required: true },
  // Bornes du filtre de dates de la page (yyyy-mm-dd, '' = aucune).
  from: { type: String, default: '' },
  to: { type: String, default: '' },
})

const emit = defineEmits<{ select: [from: string, to: string] }>()

// Dernier jour (yyyy-mm-dd) de la semaine ou du mois commençant à `start`.
function periodEnd(start: string, key: 'weekly' | 'monthly'): string {
  const [y, m, d] = start.split('-').map(Number)
  const end = key === 'weekly' ? new Date(y, m - 1, d + 6) : new Date(y, m, 0)
  return [end.getFullYear(), end.getMonth() + 1, end.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

function toggle(bar: { start: string; end: string; selected: boolean }) {
  if (bar.selected) emit('select', '', '')
  else emit('select', bar.start, bar.end)
}

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''

const charts = computed(() => (['weekly', 'monthly'] as const).map((key) => {
  const rows = props.volume[key]
  const max = Math.max(1, ...rows.map((r) => r.distance_m))
  // Les sports sans distance (musculation…) n'ont ni segment ni légende.
  const sports = orderedSports(rows.flatMap((r) => Object.keys(r.by_sport).filter((s) => r.by_sport[s] > 0)))
  return {
    key,
    max,
    sports,
    bars: rows.map((r) => {
      const segments = sports.filter((s) => r.by_sport[s] > 0)
      const end = periodEnd(r.start, key)
      const filtered = !!(props.from || props.to)
      const inRange = (!props.from || end >= props.from) && (!props.to || r.start <= props.to)
      return {
        start: r.start,
        end,
        empty: r.distance_m <= 0,
        selected: props.from === r.start && props.to === end,
        dimmed: filtered && !inRange,
        segments: segments.map((s) => ({ sport: s, height: (r.by_sport[s] / max) * 100 })),
        title: [
          `${periodLabel(r.start, key)} · ${km(r.distance_m)} · ${t('performance.volume.sessions', { count: r.count })}`,
          ...(segments.length > 1 ? segments.map((s) => `${t(`performance.sports.${s}`)} : ${km(r.by_sport[s])}`) : []),
        ].join('\n'),
      }
    }),
    first: periodLabel(rows[0]?.start, key),
    last: periodLabel(rows[rows.length - 1]?.start, key),
  }
}))

const km = (m: number) => `${(m / 1000).toFixed(1)} km`

function periodLabel(iso: string | undefined, key: 'weekly' | 'monthly'): string {
  if (!iso) return ''
  const date = new Date(`${iso}T00:00:00`)
  return date.toLocaleDateString(lang || undefined, key === 'weekly' ? { day: 'numeric', month: 'short' } : { month: 'short', year: '2-digit' })
}
</script>

<template>
  <div class="row g-3 mb-4">
    <div v-for="chart in charts" :key="chart.key" class="col-12 col-lg-6">
      <div class="card shadow-sm border-0 h-100">
        <div class="card-body">
          <h2 class="h5">{{ t(`performance.volume.${chart.key}_title`) }}</h2>
          <div class="small text-muted">max {{ (chart.max / 1000).toFixed(1) }} km</div>
          <div class="volume-bars">
            <button
              v-for="b in chart.bars"
              :key="b.start"
              type="button"
              class="volume-col"
              :class="{ dimmed: b.dimmed }"
              :title="b.title"
              :aria-label="b.title"
              :aria-pressed="b.selected"
              :disabled="b.empty"
              @click="toggle(b)"
            >
              <span v-for="s in b.segments" :key="s.sport" class="volume-segment" :style="{ height: `${s.height}%`, backgroundColor: sportColor(s.sport) }"></span>
            </button>
          </div>
          <div class="d-flex justify-content-between small text-muted"><span>{{ chart.first }}</span><span>{{ chart.last }}</span></div>
          <div class="d-flex flex-wrap column-gap-3 small mt-2">
            <span v-for="s in chart.sports" :key="s" class="d-inline-flex align-items-center gap-1">
              <span class="volume-swatch" :style="{ backgroundColor: sportColor(s) }" aria-hidden="true"></span>
              {{ t(`performance.sports.${s}`) }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.volume-bars {
  display: flex;
  gap: 2px;
  height: 7rem;
}
.volume-col {
  flex: 1;
  display: flex;
  flex-direction: column-reverse;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.volume-col:not(:disabled):hover {
  background: var(--bs-tertiary-bg);
}
.volume-col.dimmed {
  opacity: 0.3;
}
.volume-segment {
  display: block;
  flex-shrink: 0;
}
.volume-segment:last-child {
  border-radius: var(--bs-border-radius) var(--bs-border-radius) 0 0;
}
.volume-swatch {
  width: 0.7rem;
  height: 0.7rem;
  border-radius: 2px;
}
</style>
