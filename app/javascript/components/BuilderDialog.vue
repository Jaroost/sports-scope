<script setup lang="ts">
// Fenêtre commune aux outils de préparation du créateur (créneau, train, étapes).
import { t } from '../i18n'

defineProps<{ show: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <Teleport to="body">
    <div v-if="show" class="builder-dialog-root" @click.self="emit('close')" @keydown.esc="emit('close')">
      <div class="builder-dialog shadow-lg" role="dialog" aria-modal="true" :aria-label="title">
        <div class="builder-dialog-head">
          <h5 class="mb-0">{{ title }}</h5>
          <button type="button" class="btn-close" :aria-label="t('routes.cancel')" @click="emit('close')"></button>
        </div>
        <div class="builder-dialog-body"><slot /></div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.builder-dialog-root { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 0.75rem; background: rgba(0, 0, 0, 0.5); }
.builder-dialog { width: 100%; max-width: 760px; max-height: 100%; display: flex; flex-direction: column; background: var(--bs-body-bg); color: var(--bs-body-color); border-radius: 0.75rem; overflow: hidden; }
.builder-dialog-head { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.75rem 1rem; border-bottom: 1px solid var(--bs-border-color); }
.builder-dialog-body { overflow: auto; padding: 0.75rem 1rem 1rem; }
</style>
