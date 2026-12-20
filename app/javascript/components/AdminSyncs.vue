<script setup lang="ts">
// Administration : progression des synchros de données (poi-sync, brouter-sync) et relance.
// Le service écrit son état dans un volume partagé (cf. SyncControl) ; la page le sonde toutes
// les 3 s tant qu'elle est ouverte.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { t } from '../i18n'
import { csrfToken } from '../csrf'

interface Step {
  key: string
  state: 'pending' | 'running' | 'ok' | 'failed' | 'skipped'
  detail: string | null
  started_at: number | null
  finished_at: number | null
}
interface Service {
  service: string
  scopes: string[]
  state: 'running' | 'idle' | 'interrupted' | 'unknown'
  alive: boolean
  requested: string | null
  scope: string | null
  result: 'ok' | 'failed' | null
  started_at: number | null
  finished_at: number | null
  heartbeat_at: number | null
  steps: Step[]
  can_request: boolean
}

const services = ref<Service[]>([])
const loaded = ref(false)
const error = ref<string | null>(null)
const busy = ref<string | null>(null)
const chosen = ref<Record<string, string>>({})
const now = ref(Date.now() / 1000)
let timer: ReturnType<typeof setInterval> | null = null

async function refresh() {
  now.value = Date.now() / 1000
  try {
    const res = await fetch('/admin/syncs/status', { headers: { Accept: 'application/json' }, credentials: 'same-origin' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    services.value = (await res.json()).services
    for (const s of services.value) if (!chosen.value[s.service]) chosen.value[s.service] = 'all'
    error.value = null
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    loaded.value = true
  }
}

async function launch(s: Service) {
  busy.value = s.service
  error.value = null
  try {
    const res = await fetch('/admin/syncs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
      body: JSON.stringify({ service: s.service, scope: chosen.value[s.service] }),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) {
      error.value = t(`admin.syncs.refused.${body.error}`)
      return
    }
    services.value = body.services
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = null
  }
}

function ago(ts: number | null): string {
  if (!ts) return '—'
  const d = Math.max(0, Math.round(now.value - ts))
  if (d < 60) return t('admin.syncs.ago_s', { n: d })
  if (d < 3600) return t('admin.syncs.ago_m', { n: Math.floor(d / 60) })
  if (d < 86400) return t('admin.syncs.ago_h', { n: Math.floor(d / 3600) })
  return t('admin.syncs.ago_d', { n: Math.floor(d / 86400) })
}

function duration(step: Step): string {
  if (!step.started_at) return ''
  const s = Math.max(0, Math.round((step.finished_at ?? now.value) - step.started_at))
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
}

const ICONS: Record<Step['state'], string> = {
  pending: 'fa-regular fa-circle text-body-tertiary',
  running: 'fa-solid fa-spinner fa-spin text-primary',
  ok: 'fa-solid fa-circle-check text-success',
  failed: 'fa-solid fa-circle-xmark text-danger',
  skipped: 'fa-solid fa-circle-minus text-body-tertiary',
}

const done = (s: Service) => s.steps.filter((x) => x.state === 'ok' || x.state === 'skipped').length
const percent = (s: Service) => (s.steps.length ? Math.round((done(s) / s.steps.length) * 100) : 0)
const badge = computed(() => ({
  running: 'text-bg-primary',
  idle: 'text-bg-secondary',
  interrupted: 'text-bg-warning',
  unknown: 'text-bg-light',
}))

onMounted(() => {
  refresh()
  timer = setInterval(refresh, 3000)
})
onBeforeUnmount(() => { if (timer) clearInterval(timer) })
</script>

<template>
  <div class="mx-auto" style="max-width: 48rem;">
    <h1 class="h3 mb-1">{{ t('admin.syncs.title') }}</h1>
    <p class="text-body-secondary small">{{ t('admin.syncs.intro') }}</p>
    <div v-if="error" class="alert alert-danger py-2" role="alert">{{ error }}</div>
    <p v-if="!loaded" class="text-body-secondary">{{ t('admin.syncs.loading') }}</p>

    <div v-for="s in services" :key="s.service" class="card shadow-sm mb-3">
      <div class="card-header d-flex align-items-center gap-2">
        <strong class="me-auto">{{ t(`admin.syncs.service.${s.service}`) }}</strong>
        <span class="badge" :class="badge[s.state]">{{ t(`admin.syncs.state.${s.state}`) }}</span>
        <span v-if="!s.alive" class="badge text-bg-danger">{{ t('admin.syncs.offline') }}</span>
      </div>
      <div class="card-body">
        <p class="small text-body-secondary mb-2">
          <template v-if="s.state === 'running'">
            {{ t('admin.syncs.started', { ago: ago(s.started_at) }) }} · {{ t(`admin.syncs.scope.${s.scope ?? 'all'}`) }}
          </template>
          <template v-else-if="s.finished_at">
            {{ t('admin.syncs.finished', { ago: ago(s.finished_at) }) }}
            <span :class="s.result === 'ok' ? 'text-success' : 'text-danger'">
              — {{ t(`admin.syncs.result.${s.result ?? 'ok'}`) }}
            </span>
            · {{ t(`admin.syncs.scope.${s.scope ?? 'all'}`) }}
          </template>
          <template v-else>{{ t('admin.syncs.never') }}</template>
          <template v-if="s.alive"> · {{ t('admin.syncs.heartbeat', { ago: ago(s.heartbeat_at) }) }}</template>
        </p>
        <p v-if="s.state === 'interrupted'" class="small text-warning-emphasis mb-2">{{ t('admin.syncs.interrupted') }}</p>

        <div v-if="s.state === 'running' && s.steps.length" class="progress mb-3" style="height: 0.5rem;" role="progressbar" :aria-valuenow="percent(s)" aria-valuemin="0" aria-valuemax="100">
          <div class="progress-bar" :style="{ width: percent(s) + '%' }"></div>
        </div>

        <ul v-if="s.steps.length" class="list-unstyled mb-3">
          <li v-for="step in s.steps" :key="step.key" class="d-flex align-items-baseline gap-2 py-1 border-bottom">
            <i :class="ICONS[step.state]" aria-hidden="true"></i>
            <span class="fw-semibold">{{ t(`admin.syncs.step.${step.key}`) }}</span>
            <span v-if="step.detail" class="small text-body-secondary text-truncate">{{ step.detail }}</span>
            <span class="small text-body-tertiary ms-auto text-nowrap">{{ duration(step) }}</span>
          </li>
        </ul>

        <div class="d-flex flex-wrap align-items-center gap-2">
          <select v-model="chosen[s.service]" class="form-select form-select-sm w-auto" :disabled="!s.can_request" :aria-label="t('admin.syncs.scope_label')">
            <option v-for="sc in s.scopes" :key="sc" :value="sc">{{ t(`admin.syncs.scope.${sc}`) }}</option>
          </select>
          <button type="button" class="btn btn-primary btn-sm" :disabled="!s.can_request || busy === s.service" @click="launch(s)">
            <i class="fa-solid fa-rotate me-1" aria-hidden="true"></i>{{ t('admin.syncs.launch') }}
          </button>
          <span v-if="s.requested" class="small text-body-secondary">
            <i class="fa-solid fa-hourglass-half me-1" aria-hidden="true"></i>{{ t('admin.syncs.requested', { scope: t(`admin.syncs.scope.${s.requested}`) }) }}
          </span>
          <span v-else-if="s.state === 'running'" class="small text-body-secondary">{{ t('admin.syncs.running_hint') }}</span>
        </div>
      </div>
    </div>
  </div>
</template>
