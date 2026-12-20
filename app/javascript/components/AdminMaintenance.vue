<script setup lang="ts">
// Page « Maintenance » de l'administration : recalcul des métriques dérivées, la même action
// que sur la page Performances (POST /admin/maintenance/backfill_derivations).
import { ref } from 'vue'
import { t } from '../i18n'
import { csrfToken } from '../csrf'

const running = ref(false)
const result = ref<{ updated: number; unchanged: number; scanned: number } | null>(null)
const error = ref<string | null>(null)

async function runBackfill() {
  running.value = true
  result.value = null
  error.value = null
  try {
    const res = await fetch('/admin/maintenance/backfill_derivations', {
      method: 'POST',
      headers: { Accept: 'application/json', 'X-CSRF-Token': csrfToken() },
      credentials: 'same-origin',
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    result.value = await res.json()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    running.value = false
  }
}
</script>

<template>
  <div class="mx-auto" style="max-width: 40rem;">
    <h1 class="h3 mb-3">{{ t('admin.maintenance.title') }}</h1>
    <div class="card shadow-sm">
      <div class="card-body">
        <h2 class="h6">{{ t('admin.maintenance.backfill_title') }}</h2>
        <p class="text-body-secondary small">{{ t('performance.load.admin.backfill_hint') }}</p>
        <button type="button" class="btn btn-primary btn-sm" :disabled="running" @click="runBackfill">
          <i class="fa-solid fa-rotate me-1" :class="{ 'fa-spin': running }" aria-hidden="true"></i>
          {{ running ? t('performance.load.admin.backfill_running') : t('performance.load.admin.backfill') }}
        </button>
        <p v-if="result" class="small text-success mb-0 mt-2" role="status">
          {{ t('performance.load.admin.backfill_result', { updated: result.updated, unchanged: result.unchanged, scanned: result.scanned }) }}
        </p>
        <p v-if="error" class="small text-danger mb-0 mt-2" role="alert">{{ error }}</p>
      </div>
    </div>
  </div>
</template>
