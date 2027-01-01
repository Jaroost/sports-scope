<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n'

// Choix d'une icône (profil, page, set de commandes, composant) : un bouton qui montre le
// choix en cours, la grille dans une fenêtre — affichée en place, elle noyait l'éditeur.

const props = defineProps<{
  modelValue?: string | null
  icons: string[]
  // Ce que montre « par défaut ».
  defaultIcon: string
  title: string
}>()
const emit = defineEmits<{ 'update:modelValue': [icon: string | undefined] }>()

const open = ref(false)

function choose(icon: string | undefined) {
  emit('update:modelValue', icon)
  open.value = false
}

// En phase de capture : Échap ne doit fermer que cette fenêtre, pas le sélecteur de
// composant qui l'a ouverte.
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  open.value = false
}
watch(open, (v) => {
  if (v) window.addEventListener('keydown', onKeydown, true)
  else window.removeEventListener('keydown', onKeydown, true)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))
</script>

<template>
  <button type="button" class="btn btn-sm btn-outline-secondary d-inline-flex align-items-center gap-2"
          :aria-label="title" aria-haspopup="dialog" @click="open = true">
    <i class="cip-current" :class="modelValue || defaultIcon" aria-hidden="true"></i>
    <span>{{ modelValue ? t('companion.settings.change_icon') : t('companion.settings.default_icon') }}</span>
  </button>

  <Teleport to="body">
    <div v-if="open" class="cip-root" @click.self="open = false">
      <div class="cip-dialog shadow-lg" role="dialog" aria-modal="true" :aria-label="title">
        <div class="cip-head border-bottom">
          <h5 class="mb-0 h6">{{ title }}</h5>
          <button type="button" class="btn-close" :aria-label="t('routes.cancel')" @click="open = false"></button>
        </div>
        <div class="cip-grid">
          <!-- « Par défaut » : un point dans le coin le distingue d'un choix explicite de la
               même icône. -->
          <button type="button" class="cip-icon cip-icon--default" :class="{ 'cip-icon--selected': !modelValue }"
                  :title="t('companion.settings.default_icon')" :aria-label="t('companion.settings.default_icon')"
                  @click="choose(undefined)">
            <i :class="defaultIcon" aria-hidden="true"></i>
          </button>
          <button v-for="icon in icons" :key="icon" type="button" class="cip-icon"
                  :class="{ 'cip-icon--selected': modelValue === icon }" :aria-label="icon"
                  @click="choose(icon)">
            <i :class="icon" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.cip-current { width: 1.25rem; text-align: center; }
/* Au-dessus du sélecteur de composant (2100), qui est lui-même une fenêtre. */
.cip-root { position: fixed; inset: 0; z-index: 2200; display: flex; align-items: center; justify-content: center; padding: 0.75rem; background: rgba(0, 0, 0, 0.5); }
.cip-dialog { width: 100%; max-width: 420px; max-height: 100%; display: flex; flex-direction: column; background: var(--bs-body-bg); color: var(--bs-body-color); border-radius: 0.75rem; overflow: hidden; }
.cip-head { display: flex; justify-content: space-between; align-items: center; gap: 0.75rem; padding: 0.75rem 1rem; }
.cip-grid { overflow: auto; display: grid; grid-template-columns: repeat(auto-fill, minmax(2.75rem, 1fr)); gap: 0.4rem; padding: 0.75rem 1rem 1rem; }
.cip-icon { position: relative; aspect-ratio: 1; display: flex; align-items: center; justify-content: center; border: 1px solid var(--bs-border-color); border-radius: 0.4rem; background: transparent; color: inherit; font-size: 1.15rem; padding: 0; }
.cip-icon--selected { border-color: var(--bs-primary); outline: 2px solid var(--bs-primary); outline-offset: -2px; }
.cip-icon--default::after { content: ""; position: absolute; top: 2px; right: 2px; width: 0.4rem; height: 0.4rem; border-radius: 50%; background: var(--bs-primary); }
</style>
