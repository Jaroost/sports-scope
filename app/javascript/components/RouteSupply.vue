<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { supplyStore } from '../stores/supplyStore'
import { formatDistanceShort } from '../routeHelpers'

// Trous de ravitaillement : tronçons sans eau, commerce ni restauration à portée du tracé.
const analysis = computed(() => supplyStore.analysis.value)
const emit = defineEmits<{ 'select-range': [range: { startKm: number; endKm: number }] }>()
const expanded = ref(false)
const km = (m: number) => `${Math.round(m / 1000)} km`
type Gap = NonNullable<typeof analysis.value>['gaps'][number]
const select = (g: Gap) => emit('select-range', { startKm: g.fromM / 1000, endKm: g.toM / 1000 })
const where = (g: Gap) =>
  t('routes.supply.between', { from: km(g.fromM), to: km(g.toM) })
</script>

<template>
  <div v-if="analysis" class="supply-box" :class="analysis.gaps.length ? 'supply-warn' : 'supply-ok'">
    <component
      :is="analysis.gaps.length ? 'button' : 'div'"
      :type="analysis.gaps.length ? 'button' : undefined"
      :aria-expanded="analysis.gaps.length ? expanded : undefined"
      class="supply-head"
      @click="expanded = !expanded"
    >
      <i class="fa-solid" :class="analysis.gaps.length ? 'fa-triangle-exclamation' : 'fa-faucet-drip'" aria-hidden="true"></i>
      <strong class="flex-grow-1 text-start">
        <template v-if="analysis.longest">{{ t('routes.supply.longest', { dist: formatDistanceShort(analysis.longest.lengthM) }) }}</template>
        <template v-else>{{ t('routes.supply.none', { dist: formatDistanceShort(analysis.thresholdM) }) }}</template>
      </strong>
      <i v-if="analysis.gaps.length" :class="expanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down'" aria-hidden="true"></i>
    </component>
    <ul v-if="expanded && analysis.gaps.length" class="supply-gaps">
      <li v-for="g in analysis.gaps" :key="g.fromM">
        <button type="button" class="supply-item" @click="select(g)">
          <span>{{ where(g) }}</span>
          <span class="text-muted"> · {{ formatDistanceShort(g.lengthM) }}</span>
          <span v-if="g.after || g.before" class="supply-hint d-block">
            <template v-if="g.after">{{ t('routes.supply.last', { name: g.after.name || t(`routes.supply.type_${g.after.type}`) }) }}</template>
            <template v-if="g.after && g.before"> · </template>
            <template v-if="g.before">{{ t('routes.supply.next', { name: g.before.name || t(`routes.supply.type_${g.before.type}`) }) }}</template>
          </span>
        </button>
      </li>
    </ul>
    <div v-if="expanded || !analysis.gaps.length" class="supply-hint">{{ t('routes.supply.hint', { dist: formatDistanceShort(analysis.thresholdM) }) }}</div>
  </div>
</template>

<style scoped>
.supply-box {
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--bs-border-color-translucent);
  border-radius: 0.5rem;
  font-size: 0.8rem;
}
.supply-warn { background: var(--bs-warning-bg-subtle); color: var(--bs-warning-text-emphasis); border-color: var(--bs-warning-border-subtle); }
.supply-ok { background: var(--bs-success-bg-subtle); color: var(--bs-success-text-emphasis); border-color: var(--bs-success-border-subtle); }
.supply-head { display: flex; align-items: center; gap: 0.4rem; width: 100%; padding: 0; border: 0; background: none; color: inherit; font: inherit; }
button.supply-head { cursor: pointer; }
.supply-gaps { margin: 0.35rem 0 0.2rem; padding-inline-start: 1.1rem; }
.supply-item { display: block; width: 100%; padding: 0.1rem 0.25rem; border: 0; border-radius: 0.25rem; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer; }
.supply-item:hover, .supply-item:focus-visible { background: rgba(var(--bs-body-bg-rgb), 0.6); }
.supply-hint { font-size: 0.72rem; opacity: 0.8; margin-top: 0.15rem; }
</style>
