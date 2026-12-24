<script lang="ts">
export interface SwimGroup {
  bests: { distance: number; seconds: number; activity: { source: string; external_id: string; started_at: string | null } }[]
  css: { s_per_100: number; source: 'manual' | 'recent' | 'alltime' } | null
}
</script>

<script setup lang="ts">
// Onglet « Natation » de la page Performances : CSS (estimée ou saisie), meilleurs temps
// en bassin.
import { ref, type PropType } from 'vue'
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

  </div>
</template>
