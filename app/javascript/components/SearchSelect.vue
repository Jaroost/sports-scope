<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { t } from '../i18n'

// Remplaçant d'un <select> à longue liste : un bouton qui s'ouvre sur un champ de
// recherche et la liste filtrée. Même contrat que le <select> (`v-model` = la valeur de
// l'option choisie), les groupes (`optgroup`) deviennent des en-têtes. Le filtre ignore
// casse et accents, et porte aussi sur le nom du groupe : taper « commandes » retrouve
// tout le groupe.
export interface SearchOption {
  value: string
  label: string
  group?: string
  disabled?: boolean
}

const props = defineProps<{
  modelValue: string
  options: SearchOption[]
  // Option « vide » en tête (valeur '') : « Aucune action », « — »…
  emptyLabel?: string
  ariaLabel?: string
  // Rendu atténué du bouton quand rien n'est réglé (comme `.cdb-action-unset`).
  muted?: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const root = ref<HTMLElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)
// Le panneau s'aligne à droite du bouton quand, aligné à gauche, il sortirait de l'écran.
const alignRight = ref(false)
const open = ref(false)
const query = ref('')
const active = ref(0)

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

const currentLabel = computed(() => {
  if (props.modelValue === '') return props.emptyLabel ?? ''
  const found = props.options.find((o) => o.value === props.modelValue)
  return found ? found.label : props.modelValue
})

// Lignes affichées : l'option vide (si aucun filtre), puis les options retenues, groupe
// par groupe dans l'ordre d'apparition.
type Row = { kind: 'header'; label: string } | { kind: 'option'; opt: SearchOption }
const rows = computed<Row[]>(() => {
  const q = normalize(query.value.trim())
  const out: Row[] = []
  if (props.emptyLabel !== undefined && q === '') {
    out.push({ kind: 'option', opt: { value: '', label: props.emptyLabel } })
  }
  const groups: string[] = []
  const byGroup = new Map<string, SearchOption[]>()
  for (const opt of props.options) {
    if (q !== '' && !normalize(opt.label).includes(q) && !(opt.group && normalize(opt.group).includes(q))) continue
    const g = opt.group ?? ''
    if (!byGroup.has(g)) {
      byGroup.set(g, [])
      groups.push(g)
    }
    byGroup.get(g)!.push(opt)
  }
  for (const g of groups) {
    if (g) out.push({ kind: 'header', label: g })
    for (const opt of byGroup.get(g)!) out.push({ kind: 'option', opt })
  }
  return out
})

const selectable = computed(() =>
  rows.value.flatMap((r, i) => (r.kind === 'option' && !r.opt.disabled ? [i] : [])),
)

function resetActive() {
  const idx = rows.value.findIndex((r) => r.kind === 'option' && r.opt.value === props.modelValue)
  active.value = idx >= 0 && selectable.value.includes(idx) ? idx : (selectable.value[0] ?? -1)
}

watch(query, () => {
  active.value = selectable.value[0] ?? -1
})

function scrollActiveIntoView() {
  nextTick(() => {
    listEl.value?.querySelector('.ss-active')?.scrollIntoView({ block: 'nearest' })
  })
}

function openPanel() {
  if (props.disabled) return
  query.value = ''
  alignRight.value = false
  open.value = true
  resetActive()
  document.addEventListener('pointerdown', onOutside, true)
  nextTick(() => {
    const panel = panelEl.value
    alignRight.value = !!panel && panel.getBoundingClientRect().right > document.documentElement.clientWidth
    searchInput.value?.focus({ preventScroll: true })
    scrollActiveIntoView()
  })
}

function closePanel(refocus = false) {
  if (!open.value) return
  open.value = false
  document.removeEventListener('pointerdown', onOutside, true)
  if (refocus) nextTick(() => root.value?.querySelector<HTMLElement>('.ss-btn')?.focus())
}

function onOutside(e: Event) {
  if (root.value && !root.value.contains(e.target as Node)) closePanel()
}

function choose(opt: SearchOption) {
  if (opt.disabled) return
  if (opt.value !== props.modelValue) emit('update:modelValue', opt.value)
  closePanel(true)
}

function move(delta: number) {
  const list = selectable.value
  if (!list.length) return
  const pos = list.indexOf(active.value)
  const next = pos < 0 ? (delta > 0 ? 0 : list.length - 1) : (pos + delta + list.length) % list.length
  active.value = list[next]
  scrollActiveIntoView()
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    move(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    move(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const row = rows.value[active.value]
    if (row?.kind === 'option') choose(row.opt)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation() // ne ferme pas la dialogue qui porte le sélecteur
    closePanel(true)
  } else if (e.key === 'Tab') {
    closePanel()
  }
}

function onButtonKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    openPanel()
  }
}

onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutside, true))
</script>

<template>
  <div ref="root" class="ss-root">
    <button
      type="button"
      class="form-select form-select-sm ss-btn text-start"
      :class="{ 'ss-muted': muted }"
      :disabled="disabled"
      :aria-label="ariaLabel"
      aria-haspopup="listbox"
      :aria-expanded="open"
      @click="open ? closePanel() : openPanel()"
      @keydown="onButtonKeydown"
    >
      <span class="ss-btn-label">{{ currentLabel || ' ' }}</span>
    </button>
    <div v-if="open" ref="panelEl" class="ss-panel" :class="{ 'ss-panel--right': alignRight }" @keydown="onKeydown">
      <input
        ref="searchInput"
        v-model="query"
        type="search"
        class="form-control form-control-sm ss-search"
        :placeholder="t('search_select.placeholder')"
        :aria-label="t('search_select.placeholder')"
        autocomplete="off"
        spellcheck="false"
      />
      <ul ref="listEl" class="ss-list" role="listbox">
        <template v-for="(row, i) in rows" :key="row.kind === 'header' ? `h:${row.label}` : `o:${row.opt.value}`">
          <li v-if="row.kind === 'header'" class="ss-header" role="presentation">{{ row.label }}</li>
          <li
            v-else
            role="option"
            class="ss-option"
            :class="{
              'ss-active': i === active,
              'ss-selected': row.opt.value === modelValue,
              'ss-disabled': row.opt.disabled,
            }"
            :aria-selected="row.opt.value === modelValue"
            :aria-disabled="row.opt.disabled || undefined"
            @click="choose(row.opt)"
            @mousemove="!row.opt.disabled && (active = i)"
          >
            {{ row.opt.label }}
          </li>
        </template>
        <li v-if="!selectable.length" class="ss-empty">{{ t('search_select.no_results') }}</li>
      </ul>
    </div>
  </div>
</template>

<style scoped>
.ss-root {
  position: relative;
  min-width: 0;
}
.ss-btn {
  width: 100%;
  overflow: hidden;
}
.ss-btn-label {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ss-muted {
  border-style: dashed;
  color: var(--bs-secondary-color);
  background-color: var(--bs-tertiary-bg);
  font-style: italic;
}
.ss-panel {
  position: absolute;
  z-index: 1080;
  top: 100%;
  left: 0;
  min-width: 100%;
  width: max-content;
  max-width: min(32rem, 90vw);
  margin-top: 2px;
  padding: 0.4rem;
  background: var(--bs-body-bg);
  color: var(--bs-body-color);
  border: 1px solid var(--bs-border-color);
  border-radius: var(--bs-border-radius);
  box-shadow: 0 0.5rem 1rem rgba(0, 0, 0, 0.25);
}
.ss-panel--right {
  left: auto;
  right: 0;
}
.ss-list {
  list-style: none;
  margin: 0.4rem 0 0;
  padding: 0;
  max-height: 16rem;
  overflow-y: auto;
  font-size: 0.875rem;
}
.ss-header {
  padding: 0.35rem 0.5rem 0.15rem;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  color: var(--bs-secondary-color);
}
.ss-option {
  padding: 0.3rem 0.5rem;
  border-radius: var(--bs-border-radius-sm);
  cursor: pointer;
}
.ss-option.ss-active {
  background: var(--bs-secondary-bg);
}
.ss-option.ss-selected {
  font-weight: 600;
  color: var(--bs-primary-text-emphasis);
}
.ss-option.ss-disabled {
  opacity: 0.5;
  cursor: default;
}
.ss-empty {
  padding: 0.5rem;
  color: var(--bs-secondary-color);
}

/* Téléphone : feuille pleine largeur collée en HAUT de l'écran — le clavier occupe la
   moitié basse, une feuille en bas serait masquée par lui. La liste est bornée pour
   que l'ensemble tienne au-dessus du clavier. */
@media (max-width: 575.98px) {
  .ss-panel {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: auto;
    width: auto;
    max-width: none;
    margin: 0;
    border-width: 0 0 1px;
    border-radius: 0 0 var(--bs-border-radius-lg) var(--bs-border-radius-lg);
    padding: calc(0.5rem + env(safe-area-inset-top)) 0.5rem 0.5rem;
  }
  .ss-search {
    font-size: 1rem; /* 16 px : évite le zoom automatique d'iOS au focus */
  }
  .ss-list {
    max-height: calc(45vh - 4rem);
    max-height: calc(45dvh - 4rem);
  }
  .ss-option {
    padding: 0.55rem 0.6rem;
  }
}
</style>
