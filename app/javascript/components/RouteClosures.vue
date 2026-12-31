<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { closureStore } from '../stores/closureStore'
import { formatDistanceShort } from '../routeHelpers'
import { closureLabel, type ClosureHit } from '../roadClosures'

// Fermetures saisonnières sur le tracé, à la date de départ du menu Affichage.
const emit = defineEmits<{ 'select-range': [range: { startKm: number; endKm: number }] }>()
const select = (h: ClosureHit) => emit('select-range', { startKm: h.fromM / 1000, endKm: h.toM / 1000 })
const hits = computed(() => closureStore.hits.value ?? [])
const where = (h: ClosureHit) => t('routes.closures.between', { from: Math.round(h.fromM / 1000), to: Math.max(Math.round(h.toM / 1000), Math.round(h.fromM / 1000) + 1) })
const expanded = ref(false)
const worst = computed(() => (hits.value.some((h) => h.level === 'closed' || h.level === 'temporary') ? 'closed' : 'soft'))
</script>

<template>
  <div v-if="hits.length" class="closure-box" :class="`closure-${worst}`">
    <button type="button" class="closure-head" :aria-expanded="expanded" @click="expanded = !expanded">
      <i class="fa-solid fa-road-barrier" aria-hidden="true"></i>
      <strong class="flex-grow-1 text-start">{{ t('routes.closures.title', { count: hits.length }) }}</strong>
      <i :class="expanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down'" aria-hidden="true"></i>
    </button>
    <ul v-if="expanded" class="closure-list">
      <li v-for="h in hits" :key="h.fromM">
        <button type="button" class="closure-item" @click="select(h)">
          <span class="fw-semibold">{{ where(h) }}</span>
          <span class="text-muted"> · {{ formatDistanceShort(h.toM - h.fromM) }}</span>
          <span class="closure-detail d-block">
            {{ closureLabel(h) }}
            <template v-if="h.name"> — {{ h.name }}</template>
          </span>
        </button>
      </li>
    </ul>
    <div v-if="expanded" class="closure-detail">{{ t('routes.closures.hint') }}</div>
  </div>
</template>

<style scoped>
.closure-box { padding: 0.5rem 0.6rem; border-radius: 0.5rem; font-size: 0.8rem; border: 1px solid; }
.closure-closed { background: var(--bs-danger-bg-subtle); color: var(--bs-danger-text-emphasis); border-color: var(--bs-danger-border-subtle); }
.closure-soft { background: var(--bs-warning-bg-subtle); color: var(--bs-warning-text-emphasis); border-color: var(--bs-warning-border-subtle); }
.closure-head { display: flex; align-items: center; gap: 0.4rem; width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; cursor: pointer; }
.closure-list { margin: 0.35rem 0 0.2rem; padding-inline-start: 1.1rem; }
.closure-item { display: block; width: 100%; padding: 0.1rem 0.25rem; border: 0; border-radius: 0.25rem; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.closure-item:hover, .closure-item:focus-visible { background: rgba(var(--bs-body-bg-rgb), 0.6); }
.closure-detail { font-size: 0.72rem; opacity: 0.85; margin-top: 0.1rem; }
</style>
