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
  <div class="departure-field">
    <label :for="props.id" :class="props.compact ? 'visually-hidden' : 'd-block mb-1 text-muted'">{{ t('routes.sun.departure') }}</label>
    <input :id="props.id" type="datetime-local" class="form-control form-control-sm" :value="input" @change="onInput" />
    <div v-if="!props.compact" class="d-flex gap-2 mt-2">
      <button v-for="p in PRESETS" :key="p.key" type="button" class="btn btn-sm btn-outline-secondary flex-fill"
        :class="{ active: isDeparture(p.hour) }" :aria-pressed="isDeparture(p.hour)"
        @click="sunStore.setDeparture(tomorrowAt(p.hour))">
        {{ t(`routes.loop.${p.key}`) }}
      </button>
    </div>
  </div>
</template>
