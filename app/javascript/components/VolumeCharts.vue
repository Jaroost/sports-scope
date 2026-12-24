<script lang="ts">
export interface Volume {
  weekly: { start: string; distance_m: number; count: number }[]
  monthly: { start: string; distance_m: number; count: number }[]
}
</script>

<script setup lang="ts">
// Distance par semaine et par mois (page Performances).
import { computed, type PropType } from 'vue'
import { t } from '../i18n'

const props = defineProps({ volume: { type: Object as PropType<Volume>, required: true } })

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''

const charts = computed(() => (['weekly', 'monthly'] as const).map((key) => {
  const rows = props.volume[key]
  const max = Math.max(1, ...rows.map((r) => r.distance_m))
  return {
    key,
    max,
    bars: rows.map((r) => ({
      start: r.start,
      height: (r.distance_m / max) * 100,
      title: `${periodLabel(r.start, key)} · ${(r.distance_m / 1000).toFixed(1)} km · ${t('performance.volume.sessions', { count: r.count })}`,
    })),
    first: periodLabel(rows[0]?.start, key),
    last: periodLabel(rows[rows.length - 1]?.start, key),
  }
}))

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
            <div v-for="b in chart.bars" :key="b.start" class="volume-col" :title="b.title">
              <div class="bg-primary rounded-top" :style="{ height: `${b.height}%` }"></div>
            </div>
          </div>
          <div class="d-flex justify-content-between small text-muted"><span>{{ chart.first }}</span><span>{{ chart.last }}</span></div>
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
  flex-direction: column;
  justify-content: flex-end;
}
</style>
