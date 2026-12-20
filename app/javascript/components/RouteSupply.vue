<script setup lang="ts">
import { computed } from 'vue'
import { t } from '../i18n'
import { supplyStore } from '../stores/supplyStore'
import { formatDistanceShort } from '../routeHelpers'

// Trous de ravitaillement : tronçons sans eau, commerce ni restauration à portée du tracé.
const analysis = computed(() => supplyStore.analysis.value)
const km = (m: number) => `${Math.round(m / 1000)} km`
const where = (g: NonNullable<typeof analysis.value>['gaps'][number]) =>
  t('routes.supply.between', { from: km(g.fromM), to: km(g.toM) })
</script>

<template>
  <div v-if="analysis" class="supply-box" :class="analysis.gaps.length ? 'supply-warn' : 'supply-ok'">
    <div class="supply-head">
      <i class="fa-solid" :class="analysis.gaps.length ? 'fa-triangle-exclamation' : 'fa-faucet-drip'" aria-hidden="true"></i>
      <strong v-if="analysis.longest">
        {{ t('routes.supply.longest', { dist: formatDistanceShort(analysis.longest.lengthM) }) }}
      </strong>
      <strong v-else>{{ t('routes.supply.none', { dist: formatDistanceShort(analysis.thresholdM) }) }}</strong>
    </div>
    <ul v-if="analysis.gaps.length" class="supply-gaps">
      <li v-for="g in analysis.gaps" :key="g.fromM">
        <span>{{ where(g) }}</span>
        <span class="text-muted"> · {{ formatDistanceShort(g.lengthM) }}</span>
        <div v-if="g.after || g.before" class="supply-hint">
          <template v-if="g.after">{{ t('routes.supply.last', { name: g.after.name || t(`routes.supply.type_${g.after.type}`) }) }}</template>
          <template v-if="g.after && g.before"> · </template>
          <template v-if="g.before">{{ t('routes.supply.next', { name: g.before.name || t(`routes.supply.type_${g.before.type}`) }) }}</template>
        </div>
      </li>
    </ul>
    <div class="supply-hint">{{ t('routes.supply.hint', { dist: formatDistanceShort(analysis.thresholdM) }) }}</div>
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
.supply-head { display: flex; align-items: center; gap: 0.4rem; }
.supply-gaps { margin: 0.35rem 0 0.2rem; padding-inline-start: 1.1rem; }
.supply-hint { font-size: 0.72rem; opacity: 0.8; margin-top: 0.15rem; }
</style>
