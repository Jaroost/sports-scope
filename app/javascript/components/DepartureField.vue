<script setup lang="ts">
import { computed } from 'vue'
import { sunStore } from '../stores/sunStore'
import { t } from '../i18n'

// Heure de départ partagée (soleil, vent, générateur de boucles) : un seul champ, une
// seule valeur (`sunStore.departure`), les mêmes raccourcis partout.
// `compact` : le seul champ date + heure, sans libellé ni raccourcis (en-tête du créateur).
const props = defineProps<{ id: string; compact?: boolean }>()

const PRESETS = [{ key: 'tomorrow_morning', hour: 9 }, { key: 'tomorrow_afternoon', hour: 13 }]

// Heure locale au format d'un <input type="datetime-local">.
const input = computed(() => {
  const d = sunStore.departure.value
  return new Date(d.valueOf() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
})

function onInput(e: Event) {
  const v = (e.target as HTMLInputElement).value
  if (v) sunStore.setDeparture(new Date(v))
}

function tomorrowAt(hour: number): Date {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(hour, 0, 0, 0)
  return d
}

const isDeparture = (hour: number) => sunStore.departure.value.valueOf() === tomorrowAt(hour).valueOf()
</script>

<template>
  <div class="departure-field" :class="{ 'd-flex align-items-stretch': props.compact }">
    <label :for="props.id" :class="props.compact ? 'visually-hidden' : 'd-block mb-1 text-muted'">{{ t('routes.sun.departure') }}</label>
    <input :id="props.id" type="datetime-local" class="form-control form-control-sm" :class="{ 'departure-compact-input': props.compact }"
      :value="input" @change="onInput" />
    <div class="d-flex" :class="props.compact ? 'departure-compact-presets' : 'gap-2 mt-2'" :role="props.compact ? 'group' : undefined">
      <button v-for="p in PRESETS" :key="p.key" type="button" class="btn btn-sm btn-outline-secondary"
        :class="{ active: isDeparture(p.hour), 'flex-fill': !props.compact }" :aria-pressed="isDeparture(p.hour)"
        @click="sunStore.setDeparture(tomorrowAt(p.hour))">
        {{ t(`routes.loop.${p.key}`) }}
      </button>
    </div>
  </div>
</template>

<style scoped>
/* En-tête : le champ et les deux raccourcis forment un seul bloc collé. */
.departure-compact-input { width: 13.5rem; border-top-right-radius: 0; border-bottom-right-radius: 0; }
.departure-compact-presets .btn { white-space: nowrap; border-radius: 0; margin-left: -1px; }
.departure-compact-presets .btn:last-child { border-top-right-radius: var(--bs-border-radius-sm); border-bottom-right-radius: var(--bs-border-radius-sm); }
</style>
