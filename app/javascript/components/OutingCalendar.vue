<script lang="ts">
export interface Outing {
  source: string
  external_id: string
  name: string
  type: string | null
  sport: string
  started_at: string | null
  distance_m: number | null
  moving_time_s: number | null
}
</script>

<script setup lang="ts">
// Calendrier mensuel des sorties (page Performances), dans l'onglet de sport courant.
import { computed, ref, watch, type PropType } from 'vue'
import { t } from '../i18n'
import { activityIcon, formatHMS } from '../activityHelpers'
import { orderedSports, sportColor } from '../sportColors'

const props = defineProps({ outings: { type: Array as PropType<Outing[]>, required: true } })

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

// Numéro de mois absolu : se compare et s'incrémente sans dates.
const monthIndex = (d: Date) => d.getFullYear() * 12 + d.getMonth()
const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

const byDay = computed(() => {
  const out = new Map<string, Outing[]>()
  const dated = props.outings.filter((o) => o.started_at)
  dated.sort((a, b) => Date.parse(a.started_at!) - Date.parse(b.started_at!))
  for (const o of dated) {
    const key = dayKey(new Date(o.started_at!))
    out.set(key, [...(out.get(key) ?? []), o])
  }
  return out
})

const months = computed(() => props.outings.filter((o) => o.started_at).map((o) => monthIndex(new Date(o.started_at!))))
const now = monthIndex(new Date())
const first = computed(() => months.value.reduce((a, b) => Math.min(a, b), now))
const last = computed(() => months.value.reduce((a, b) => Math.max(a, b), now))

// Mois affiché : le courant ; si la sélection (sport, filtres) n'y a rien, son dernier mois.
const month = ref(now)
watch(() => props.outings, () => {
  if (months.value.length && !months.value.includes(month.value)) month.value = months.value.reduce((a, b) => Math.max(a, b))
}, { immediate: true })

const firstDate = computed(() => new Date(Math.floor(month.value / 12), month.value % 12, 1))
const title = computed(() => firstDate.value.toLocaleDateString(lang || undefined, { month: 'long', year: 'numeric' }))

// Cases du mois, semaines du lundi au dimanche ; null avant le 1er et après le dernier.
const cells = computed(() => {
  const start = firstDate.value
  const lead = (start.getDay() + 6) % 7
  const days = new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate()
  return Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => {
    const day = i - lead + 1
    if (day < 1 || day > days) return null
    const date = new Date(start.getFullYear(), start.getMonth(), day)
    return { day, today: dayKey(date) === dayKey(new Date()), outings: byDay.value.get(dayKey(date)) ?? [] }
  })
})

// 5 janvier 2026 : un lundi.
const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2026, 0, 5 + i).toLocaleDateString(lang || undefined, { weekday: 'short' }))

const summary = computed(() => {
  const list = cells.value.flatMap((c) => c?.outings ?? [])
  return {
    count: list.length,
    distance: list.reduce((sum, o) => sum + (o.distance_m ?? 0), 0),
    time: list.reduce((sum, o) => sum + (o.moving_time_s ?? 0), 0),
  }
})

// Légende : les sports du mois affiché.
const legend = computed(() => orderedSports(cells.value.flatMap((c) => c?.outings.map((o) => o.sport) ?? [])))

const km = (m: number) => `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`
const short = (o: Outing) => (o.distance_m ? km(o.distance_m) : formatHMS(o.moving_time_s ?? 0))

function details(o: Outing): string {
  return [o.name, o.distance_m ? km(o.distance_m) : null, o.moving_time_s ? formatHMS(o.moving_time_s) : null]
    .filter(Boolean).join(' · ')
}

function href(o: Outing): string {
  return `${localePrefix}${o.source === 'imported' ? '/imported_activities' : '/activities'}/${o.external_id}`
}
</script>

<template>
  <h2 class="h5 d-flex align-items-center gap-2 mb-3">
    <i class="fa-solid fa-calendar-days text-warning" aria-hidden="true"></i>
    <span>{{ t('performance.calendar.title') }}</span>
  </h2>
  <div class="card shadow-sm border-0 mb-4">
    <div class="card-body p-2 p-md-3">
      <div class="d-flex align-items-center gap-2 mb-2">
        <button type="button" class="btn btn-sm btn-outline-secondary" :disabled="month <= first" :aria-label="t('performance.calendar.previous')" @click="month--">
          <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn btn-sm btn-outline-secondary" :disabled="month >= last" :aria-label="t('performance.calendar.next')" @click="month++">
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </button>
        <span class="fw-semibold text-capitalize">{{ title }}</span>
        <span class="text-muted small ms-auto text-end">
          {{ t('performance.volume.sessions', { count: summary.count }) }} · {{ km(summary.distance) }} · {{ formatHMS(summary.time) }}
        </span>
      </div>
      <div class="calendar-grid">
        <div v-for="name in weekdays" :key="name" class="small text-muted text-center">{{ name }}</div>
        <div v-for="(cell, i) in cells" :key="`${month}-${i}`" class="calendar-cell" :class="{ 'calendar-empty': !cell, 'border-warning': cell?.today }">
          <template v-if="cell">
            <div class="small text-muted">{{ cell.day }}</div>
            <a v-for="o in cell.outings" :key="`${o.source}-${o.external_id}`" :href="href(o)" class="calendar-outing" :style="{ '--sport': sportColor(o.sport) }" :title="details(o)" :aria-label="details(o)">
              <i :class="`fa-solid ${activityIcon(o.type)}`" aria-hidden="true"></i>
              <span class="d-none d-md-inline">{{ short(o) }}</span>
            </a>
          </template>
        </div>
      </div>
      <div v-if="legend.length" class="d-flex flex-wrap column-gap-3 small mt-2">
        <span v-for="s in legend" :key="s" class="d-inline-flex align-items-center gap-1">
          <span class="calendar-swatch" :style="{ backgroundColor: sportColor(s) }" aria-hidden="true"></span>
          {{ t(`performance.sports.${s}`) }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px;
}
.calendar-cell {
  min-height: 4.5rem;
  padding: 0.25rem;
  border: 1px solid var(--bs-border-color);
  border-radius: 0.25rem;
}
.calendar-empty {
  border-color: transparent;
}
.calendar-outing {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.75rem;
  white-space: nowrap;
  overflow: hidden;
  color: var(--bs-body-color);
  background: color-mix(in srgb, var(--sport) 18%, transparent);
  border-left: 3px solid var(--sport);
  border-radius: 0.25rem;
  padding: 0 0.25rem;
  margin-top: 2px;
  text-decoration: none;
}
.calendar-outing:hover {
  background: color-mix(in srgb, var(--sport) 36%, transparent);
}
.calendar-swatch {
  width: 0.7rem;
  height: 0.7rem;
  border-radius: 2px;
}
</style>
