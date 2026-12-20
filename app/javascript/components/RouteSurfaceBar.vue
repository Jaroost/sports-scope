<script setup lang="ts">
import { computed, ref } from 'vue'
import { t } from '../i18n'
import { surfaceStore } from '../stores/surfaceStore'
import { SURFACE_COLORS, WAY_COLORS } from '../surfaces'

// Répartition du tracé par revêtement, puis (au clic) par type de voie.
const expanded = ref(false)

const groups = computed(() => {
  const surface = surfaceStore.surfaceShares.value.map((s) => ({
    ...s, color: SURFACE_COLORS[s.key], label: t(`routes.surface.${s.key}`),
  }))
  if (!surface.length) return []
  if (!expanded.value) return [surface]
  const way = surfaceStore.wayShares.value.map((s) => ({
    ...s, color: WAY_COLORS[s.key], label: t(`routes.surface.way_${s.key}`),
  }))
  return [surface, way]
})

const comfort = computed(() => surfaceStore.comfort.value)
const comfortLevel = computed(() => {
  const c = comfort.value
  return c ? (c.score >= 0.7 ? 'high' : c.score >= 0.4 ? 'mid' : 'low') : null
})

const percent = (share: number) => (share < 0.01 ? '< 1' : Math.round(share * 100))
const km = (m: number) => `${(m / 1000).toFixed(1)} km`
</script>

<template>
  <button v-if="groups.length" type="button" class="surface-box" :title="t('routes.surface.hint')"
    :aria-expanded="expanded" @click="expanded = !expanded">
    <span v-for="(items, g) in groups" :key="g" class="surface-group">
      <span class="surface-bar" aria-hidden="true">
        <span v-for="s in items" :key="s.key" :style="{ flexGrow: s.share, background: s.color }"></span>
      </span>
      <span class="surface-legend">
        <span v-for="s in items" :key="s.key" :title="km(s.meters)">
          <span class="surface-dot" :style="{ background: s.color }"></span>{{ s.label }} {{ percent(s.share) }} %
        </span>
      </span>
    </span>
    <span v-if="comfort" class="comfort" :class="`comfort-${comfortLevel}`"
      :title="t('routes.surface.comfort_hint', { calm: percent(comfort.calm), shared: percent(comfort.shared), busy: percent(comfort.busy) })">
      <i class="fa-solid fa-leaf" aria-hidden="true"></i>
      {{ t('routes.surface.comfort', { score: Math.round(comfort.score * 100) }) }}
      <span class="comfort-meter" aria-hidden="true"><span :style="{ width: `${comfort.score * 100}%` }"></span></span>
    </span>
  </button>
</template>

<style scoped>
.surface-box {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  width: 100%;
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--bs-border-color-translucent);
  border-radius: 0.5rem;
  background: transparent;
  color: var(--bs-body-color);
  text-align: start;
  font-size: 0.8rem;
}
.surface-group { display: flex; flex-direction: column; gap: 0.3rem; }
.surface-bar { display: flex; height: 0.5rem; border-radius: 999px; overflow: hidden; gap: 1px; }
.surface-bar > span { flex-basis: 2px; }
.surface-legend { display: flex; flex-wrap: wrap; gap: 0.15rem 0.6rem; }
.surface-dot { display: inline-block; width: 0.55rem; height: 0.55rem; border-radius: 50%; margin-inline-end: 0.25rem; }
.comfort { display: flex; align-items: center; gap: 0.4rem; }
.comfort-meter { flex: 1; height: 0.35rem; border-radius: 999px; background: var(--bs-secondary-bg); overflow: hidden; }
.comfort-meter > span { display: block; height: 100%; border-radius: inherit; }
.comfort-high .comfort-meter > span { background: #22c55e; }
.comfort-mid .comfort-meter > span { background: #f59e0b; }
.comfort-low .comfort-meter > span { background: #ef4444; }
</style>
