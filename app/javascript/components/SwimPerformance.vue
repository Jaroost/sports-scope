<script lang="ts">
export interface SwimGroup {
  bests: { distance: number; seconds: number; activity: { source: string; external_id: string; started_at: string | null } }[]
  css: { s_per_100: number; source: 'manual' | 'recent' | 'alltime' } | null
  weekly: { start: string; distance_m: number; count: number }[]
  monthly: { start: string; distance_m: number; count: number }[]
}
</script>

<script setup lang="ts">
// Onglet « Natation » de la page Performances : CSS (estimée ou saisie), meilleurs temps
// en bassin et volume nagé.
import { computed, ref, type PropType } from 'vue'
import { t } from '../i18n'
import { csrfToken } from '../csrf'
import { formatHMS } from '../activityHelpers'
import { formatPace100, pace100 } from '../swim'

const props = defineProps({ swim: { type: Object as PropType<SwimGroup>, required: true } })
const emit = defineEmits(['css-saved'])

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

const input = ref('')
const error = ref<string | null>(null)

async function save(seconds: number | null) {
  error.value = null
  const res = await fetch('/api/athlete', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
    credentials: 'same-origin',
    body: JSON.stringify({ athlete: { css_manual: seconds ?? '' } }),
  }).catch(() => null)
  if (!res?.ok) {
    error.value = t('swim.perf.css_error')
    return
  }
  input.value = ''
  emit('css-saved')
}

function submit() {
  const match = input.value.trim().match(/^(\d):([0-5]\d)$/)
  const seconds = match ? Number(match[1]) * 60 + Number(match[2]) : null
  if (seconds == null || seconds < 50 || seconds > 300) {
    error.value = t('swim.perf.css_invalid')
    return
  }
  void save(seconds)
}

const charts = computed(() => (['weekly', 'monthly'] as const).map((key) => {
  const rows = props.swim[key]
  const max = Math.max(1, ...rows.map((r) => r.distance_m))
  return {
    key,
    max,
    bars: rows.map((r) => ({
      start: r.start,
      height: (r.distance_m / max) * 100,
      title: `${periodLabel(r.start, key)} · ${(r.distance_m / 1000).toFixed(1)} km · ${t('swim.perf.sessions', { count: r.count })}`,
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

function href(a: { source: string; external_id: string }): string {
  return `${localePrefix}${a.source === 'imported' ? '/imported_activities' : '/activities'}/${a.external_id}`
}
</script>

<template>
  <div class="row g-3 mb-4">
    <div class="col-12 col-lg-6">
      <div class="card shadow-sm border-0 h-100">
        <div class="card-body">
          <h2 class="h5">{{ t('swim.perf.css_title') }}</h2>
          <p class="fs-4 fw-bold mb-0">{{ swim.css ? `${formatPace100(swim.css.s_per_100)} /100 m` : '–' }}</p>
          <p class="text-muted small">{{ swim.css ? t(`swim.css_source.${swim.css.source}`) : t('swim.perf.css_none') }}</p>
          <p class="small">{{ t('swim.perf.css_help') }}</p>
          <form class="d-flex flex-wrap align-items-center gap-2" @submit.prevent="submit">
            <label for="css-input" class="small">{{ t('swim.perf.css_label') }}</label>
            <input id="css-input" v-model="input" class="form-control form-control-sm w-auto" size="5" placeholder="1:45" />
            <button type="submit" class="btn btn-sm btn-warning">{{ t('swim.perf.css_save') }}</button>
            <button v-if="swim.css?.source === 'manual'" type="button" class="btn btn-sm btn-outline-secondary" @click="save(null)">
              {{ t('swim.perf.css_clear') }}
            </button>
          </form>
          <p v-if="error" class="text-danger small mb-0 mt-1">{{ error }}</p>
        </div>
      </div>
    </div>

    <div class="col-12 col-lg-6">
      <div class="card shadow-sm border-0 h-100">
        <div class="card-body">
          <h2 class="h5">{{ t('swim.perf.bests_title') }}</h2>
          <table v-if="swim.bests.length" class="table table-sm mb-0 align-middle">
            <tbody>
              <tr v-for="b in swim.bests" :key="b.distance">
                <td>{{ b.distance }} m</td>
                <td class="fw-semibold"><a :href="href(b.activity)">{{ formatHMS(b.seconds) }}</a></td>
                <td>{{ formatPace100(pace100(b.distance, b.seconds)) }} /100 m</td>
                <td class="text-muted small text-end">{{ b.activity.started_at ? new Date(b.activity.started_at).toLocaleDateString() : '' }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="text-muted small mb-0">{{ t('swim.perf.bests_empty') }}</p>
        </div>
      </div>
    </div>

    <div v-for="chart in charts" :key="chart.key" class="col-12 col-lg-6">
      <div class="card shadow-sm border-0 h-100">
        <div class="card-body">
          <h2 class="h5">{{ t(`swim.perf.${chart.key}_title`) }}</h2>
          <div class="small text-muted">max {{ (chart.max / 1000).toFixed(1) }} km</div>
          <div class="swim-volume">
            <div v-for="b in chart.bars" :key="b.start" class="swim-volume-col" :title="b.title">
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
.swim-volume {
  display: flex;
  gap: 2px;
  height: 7rem;
}
.swim-volume-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
}
</style>
