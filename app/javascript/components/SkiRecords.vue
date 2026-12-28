<script setup lang="ts">
// Records personnels (saison et tout l'historique) et pistes parcourues.
import { computed, type PropType } from 'vue'
import { t } from '../i18n'
import { formatKm } from '../activityHelpers'
import { activityHref, kmh, pisteColor, pisteLabel, type SkiRecord, type SkiRecordSet, type SkiReport } from '../skiRuns'

const props = defineProps({
  report: { type: Object as PropType<SkiReport>, required: true },
})

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || undefined

const ROWS: { key: keyof SkiRecordSet; label: string; format: (v: number) => string }[] = [
  { key: 'dayDrop', label: 'records_day_drop', format: (v) => `${Math.round(v)} m` },
  { key: 'longestRun', label: 'records_longest_run', format: (v) => formatKm(v) },
  { key: 'maxSpeed', label: 'records_max_speed', format: (v) => `${kmh(v)} km/h` },
]
const rows = computed(() => ROWS.map((r) => ({
  ...r, season: props.report.records.season[r.key], all: props.report.records.all[r.key],
})).filter((r) => r.all))

const date = (r: SkiRecord) => new Date(r.date).toLocaleDateString(lang)
</script>

<template>
  <template v-if="rows.length">
    <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.records_title') }}</h5>
    <div class="table-responsive">
      <table class="table table-sm stats-table align-middle mb-0 text-nowrap">
        <thead>
          <tr>
            <th></th>
            <th>{{ t('strava.stats.records_season') }}</th>
            <th>{{ t('strava.stats.records_all') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in rows" :key="r.key">
            <td>{{ t(`strava.stats.${r.label}`) }}</td>
            <td v-for="(record, i) in [r.season, r.all]" :key="i">
              <template v-if="record">
                <strong>{{ r.format(record.value) }}</strong>
                <a class="small ms-1" :href="activityHref(record)">{{ date(record) }}</a>
              </template>
              <template v-else>–</template>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </template>

  <template v-if="report.domain && report.domain.all">
    <h5 class="h6 mt-3 mb-1">{{ t('strava.stats.domain_title') }}</h5>
    <p class="small mb-1">
      <span class="me-3 text-nowrap">{{ t('strava.stats.domain_today') }} <strong>{{ report.domain.today.length }}</strong></span>
      <span class="me-3 text-nowrap">{{ t('strava.stats.domain_season') }} <strong>{{ report.domain.season }}</strong></span>
      <span class="text-nowrap">{{ t('strava.stats.domain_all') }} <strong>{{ report.domain.all }}</strong></span>
    </p>
    <ul class="list-inline small mb-0">
      <li v-for="(p, i) in report.domain.today" :key="i" class="list-inline-item me-3">
        <span
          class="d-inline-block rounded-circle border me-1"
          :style="{ background: pisteColor(p.difficulty), width: '0.65rem', height: '0.65rem' }"
          :title="p.difficulty ? t(`strava.stats.piste_${p.difficulty}`) : ''"
        ></span>{{ pisteLabel(p) }}
        <span v-if="p.runs > 1" class="text-muted">× {{ p.runs }}</span>
        <span v-if="p.new" class="badge bg-success-subtle text-success-emphasis ms-1">{{ t('strava.stats.domain_new') }}</span>
      </li>
    </ul>
  </template>
</template>
