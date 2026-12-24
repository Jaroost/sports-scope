<script lang="ts">
export interface DownhillGroup {
  records: { key: string; unit: string; value: number; activity: { source: string; external_id: string; name: string; started_at: string | null } }[]
  seasons: { season: string; days: number; runs: number; drop: number; distance: number; skiing: number; maxSpeed: number | null }[]
}
</script>

<script setup lang="ts">
// Onglet « Ski » de la page Performances : ce qui se mesure à la descente (ski de piste
// et snowboard), à la journée et par saison.
import { type PropType } from 'vue'
import { t } from '../i18n'
import { formatHMS } from '../activityHelpers'

defineProps({ downhill: { type: Object as PropType<DownhillGroup>, required: true } })

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

function href(a: { source: string; external_id: string }): string {
  return `${localePrefix}${a.source === 'imported' ? '/imported_activities' : '/activities'}/${a.external_id}`
}

const km = (m: number) => `${(m / 1000).toFixed(1)} km`
const meters = (m: number) => `${Math.round(m).toLocaleString()} m`
const kmh = (v: number | null) => (v ? `${(v * 3.6).toFixed(1)} km/h` : '–')

function value(unit: string, v: number): string {
  if (unit === 'elevation') return meters(v)
  if (unit === 'distance') return km(v)
  if (unit === 'speed') return kmh(v)
  return String(Math.round(v))
}
</script>

<template>
  <h2 class="h5 d-flex align-items-center gap-2 mb-3">
    <i class="fa-solid fa-person-skiing text-warning" aria-hidden="true"></i>
    <span>{{ t('performance.downhill.title') }}</span>
  </h2>
  <div class="row g-3 mb-3">
    <div v-for="rec in downhill.records" :key="rec.key" class="col-12 col-md-6 col-xl-3">
      <a :href="href(rec.activity)" class="card shadow-sm border-0 h-100 text-decoration-none text-reset">
        <div class="card-body">
          <div class="text-muted small">{{ t(`performance.downhill.${rec.key}`) }}</div>
          <div class="fs-4 fw-bold">{{ value(rec.unit, rec.value) }}</div>
          <div class="small text-truncate">
            {{ rec.activity.name }}
            <span v-if="rec.activity.started_at" class="text-muted">· {{ new Date(rec.activity.started_at).toLocaleDateString() }}</span>
          </div>
        </div>
      </a>
    </div>
  </div>
  <div class="card shadow-sm border-0 mb-4">
    <div class="table-responsive">
      <table class="table table-sm mb-0 align-middle">
        <thead>
          <tr>
            <th>{{ t('performance.downhill.season') }}</th>
            <th class="text-end">{{ t('performance.downhill.days') }}</th>
            <th class="text-end">{{ t('performance.downhill.runs') }}</th>
            <th class="text-end">{{ t('performance.downhill.drop') }}</th>
            <th class="text-end">{{ t('performance.totals.distance') }}</th>
            <th class="text-end">{{ t('performance.downhill.skiing') }}</th>
            <th class="text-end">{{ t('performance.downhill.top_speed') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in downhill.seasons" :key="s.season">
            <td class="fw-semibold">{{ s.season }}</td>
            <td class="text-end">{{ s.days }}</td>
            <td class="text-end">{{ s.runs }}</td>
            <td class="text-end">{{ meters(s.drop) }}</td>
            <td class="text-end">{{ km(s.distance) }}</td>
            <td class="text-end">{{ formatHMS(s.skiing) }}</td>
            <td class="text-end">{{ kmh(s.maxSpeed) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
