<script setup lang="ts">
// Zones à éviter du compte (cf. avoidZones.ts) : les nommer, régler leur rayon, les retirer.
// On les pose depuis la carte (clic droit / appui long → « Éviter ce secteur »).
import { ref } from 'vue'
import { t } from '../i18n'
import { avoidZones, saveAvoidZones, AVOID_RADII_M } from '../avoidZones'
import type { AvoidZone } from '../avoidZones'

defineProps<{ show: boolean }>()

const emit = defineEmits<{
  close: []
  // La liste a changé : le tracé doit être recalculé.
  changed: []
  'show-zone': [AvoidZone]
}>()

const failed = ref(false)

async function save(zones: AvoidZone[], reroute: boolean) {
  failed.value = !(await saveAvoidZones(zones))
  if (!failed.value && reroute) emit('changed')
}

function patch(zone: AvoidZone, change: Partial<AvoidZone>) {
  save(avoidZones.value.map((z) => (z.id === zone.id ? { ...z, ...change } : z)), change.radius_m != null)
}
</script>

<template>
  <div v-if="show" class="avoid-backdrop" @click.self="emit('close')">
    <div class="avoid-dialog shadow-lg" role="dialog" aria-modal="true" :aria-label="t('routes.avoid.title')">
      <div class="avoid-header">
        <strong>{{ t('routes.avoid.title') }}</strong>
        <button type="button" class="btn-close" :aria-label="t('routes.cancel')" @click="emit('close')"></button>
      </div>
      <div class="avoid-body">
        <p class="small text-muted">{{ t('routes.avoid.hint') }}</p>
        <p v-if="failed" class="small text-danger">{{ t('routes.avoid.save_error') }}</p>
        <p v-if="!avoidZones.length" class="small mb-0">{{ t('routes.avoid.empty') }}</p>
        <div v-for="z in avoidZones" :key="z.id" class="d-flex align-items-center gap-2 mb-2">
          <input type="text" class="form-control form-control-sm" maxlength="60" :value="z.name"
            :placeholder="`${z.lat.toFixed(4)}, ${z.lng.toFixed(4)}`" :aria-label="t('routes.avoid.name')"
            @change="patch(z, { name: ($event.target as HTMLInputElement).value })" />
          <select class="form-select form-select-sm w-auto" :value="z.radius_m" :aria-label="t('routes.avoid.radius')"
            @change="patch(z, { radius_m: Number(($event.target as HTMLSelectElement).value) })">
            <option v-if="!(AVOID_RADII_M as readonly number[]).includes(z.radius_m)" :value="z.radius_m">{{ z.radius_m }} m</option>
            <option v-for="r in AVOID_RADII_M" :key="r" :value="r">{{ r }} m</option>
          </select>
          <button type="button" class="btn btn-sm btn-outline-secondary" :title="t('routes.avoid.show')"
            :aria-label="t('routes.avoid.show')" @click="emit('show-zone', z)">
            <i class="fa-solid fa-location-crosshairs" aria-hidden="true"></i>
          </button>
          <button type="button" class="btn btn-sm btn-outline-danger" :title="t('routes.avoid.remove')"
            :aria-label="t('routes.avoid.remove')" @click="save(avoidZones.filter((o) => o.id !== z.id), true)">
            <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.avoid-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.5);
}
.avoid-dialog {
  width: 100%;
  max-width: 480px;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--bs-body-bg);
  border-radius: 0.75rem;
  overflow: hidden;
}
.avoid-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 1rem 1.25rem 0.75rem;
  border-bottom: 1px solid var(--bs-border-color);
}
.avoid-body { padding: 1.25rem; overflow-y: auto; }
</style>
