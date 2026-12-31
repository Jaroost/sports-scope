<script setup lang="ts">
import RouteSurfaceBar from './RouteSurfaceBar.vue'
import RouteSupply from './RouteSupply.vue'
import RouteClosures from './RouteClosures.vue'
import { climbPlanStore } from '../stores/climbPlanStore'
import { EFFORTS } from '../climbPlan'
import { speedModelFor } from '../stores/speedModelStore'
import { ref, computed, nextTick } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { placesStore } from '../stores/placesStore'
import { formatKm, formatDistanceShort, formatDuration, displayClimbName as displayClimbNameFor } from '../routeHelpers'
import type { Climb, ClimbLocality } from '../routeHelpers'
import type { Place } from '../stores/placesStore'
import { categoryForType } from '../poiCategories'
import { useAthleteState, speedSuggestionFor } from '../composables/useAthleteState'
import { estimateRouteLoad } from '../routeLoad'
import { formZone, zoneColor, FEAS_COLOR } from '../composables/useTrainingPlan'

const props = defineProps<{
  sidebarWidth: number
}>()

const emit = defineEmits<{
  'select-climb': [climb: Climb]
  'hover-climb': [climb: Climb | null]
  'select-range': [range: { startKm: number; endKm: number }]
  'select-place': [place: Place]
  'hover-place': [place: Place | null]
  'retry-places': []
}>()

// Repliée par défaut : la liste des cols peut être longue et repousser le reste des
// stats hors de vue ; l'en-tête suffit à annoncer combien il y en a.
const climbsExpanded = ref(false)

// ── Nom des cols ─────────────────────────────────────────────────────────────
// Un seul col en édition à la fois (index dans detectedClimbs) — la liste est
// recalculée à chaque changement de géométrie, mais l'index reste stable le temps
// d'une saisie.
const renamingClimbIdx = ref<number | null>(null)
const climbNameDraft = ref('')
const climbNameInputEl = ref<HTMLInputElement | null>(null)

// Localités connues le long du tracé — alimente le nom par défaut d'un col sans
// nom (RouteBuilder.vue force toujours leur recherche, cf. fetchImportantPlaces).
// Partagé avec RouteBuilderMap.vue via nearestLocalityName/displayClimbName
// (routeHelpers.ts) pour rester cohérent entre le panneau et les marqueurs carte.
const climbLocalities = computed<ClimbLocality[]>(() =>
  placesStore.importantPlaces.value.filter((p) => categoryForType(p.type)?.key === 'localities'),
)

// Nom affiché pour un col : celui enregistré, sinon le défaut (lieu d'arrivée) —
// affiché tel quel dans la liste, pas seulement proposé au moment du renommage,
// sinon un col jamais renommé à la main resterait sans nom visible.
function displayClimbName(climb: Climb): string {
  return displayClimbNameFor(climb, climbLocalities.value)
}

// Ref de fonction plutôt que `ref="climbNameInputEl"` : ce champ est un descendant
// d'un élément `v-for`, et Vue transforme alors automatiquement une ref nommée en
// tableau (un slot par itération), même si un seul élément n'est jamais monté à la
// fois ici (l'éditeur est en plus sous v-if). Une ref de fonction reçoit l'élément
// directement, sans cette coercion.
function setClimbNameInputRef(el: Element | null) {
  climbNameInputEl.value = el as HTMLInputElement | null
}

async function startClimbRename(idx: number, climb: Climb) {
  renamingClimbIdx.value = idx
  climbNameDraft.value = displayClimbName(climb)
  await nextTick()
  climbNameInputEl.value?.focus()
  climbNameInputEl.value?.select()
}

function confirmClimbRename(climb: Climb) {
  if (renamingClimbIdx.value === null) return
  routeStore.setClimbName(climb, climbNameDraft.value)
  renamingClimbIdx.value = null
}

function cancelClimbRename() {
  renamingClimbIdx.value = null
}

// ── TSS estimé ───────────────────────────────────────────────────────────────
// Recalculé à chaque changement de tracé, de sport ou de vitesse saisie. `athlete`
// est null tant que la charge n'est pas chargée, et le reste pour un visiteur non
// connecté (lien de partage) ou un compte sans activité → pastille masquée.
const { athlete } = useAthleteState()
const tssExpanded = ref(false)

// Vitesse réellement tenue sur tes sorties (médiane), proposée en un clic quand elle
// s'écarte de celle du profil. SPEED_STEP doit rester le `step` du champ (cf.
// template) : la suggestion y est alignée, sinon le navigateur refuse la valeur.
const SPEED_STEP = 1

const timeHint = computed(() => {
  const model = speedModelFor(routeStore.sport.value)
  return t(model.calibrated ? 'routes.estimated_time_hint' : 'routes.estimated_time_hint_generic', {
    speed: routeStore.avgSpeedKmh.value,
    route: routeStore.effectiveSpeedKmh.value.toFixed(1),
  })
})

const speedSuggestion = computed(() =>
  speedSuggestionFor(athlete.value, routeStore.sport.value, routeStore.avgSpeedKmh.value, SPEED_STEP),
)

function applySpeedSuggestion() {
  if (speedSuggestion.value) routeStore.avgSpeedKmh.value = speedSuggestion.value.speed
}

const routeLoad = computed(() => {
  if (!athlete.value) return null
  return estimateRouteLoad(
    {
      distanceM: routeStore.distanceM.value,
      elevGainM: routeStore.elevGainM.value,
      speedKmh: routeStore.effectiveSpeedKmh.value,
      sport: routeStore.sport.value,
    },
    athlete.value,
  )
})
</script>

<template>
  <div
    class="card shadow-sm border-0 route-stats-sidebar"
    :style="{ width: sidebarWidth + 'px', minWidth: sidebarWidth + 'px' }"
  >
    <div class="card-body d-flex flex-column gap-2 p-3">

      <!-- Distance -->
      <span class="stat-pill stat-pill-distance">
        <i class="fa-solid fa-route" aria-hidden="true"></i>
        <strong>{{ formatKm(routeStore.distanceM.value) }}</strong>
      </span>

      <!-- D+ -->
      <span class="stat-pill stat-pill-up">
        <i class="fa-solid fa-arrow-trend-up" aria-hidden="true"></i>
        <strong>+{{ Math.round(routeStore.elevGainM.value) }} m</strong>
      </span>

      <!-- Cols -->
      <template v-if="routeStore.detectedClimbs.value.length">
        <button type="button" class="climbs-section-toggle" @click="climbsExpanded = !climbsExpanded">
          <span class="climbs-section-label">
            <i class="fa-solid fa-mountain" aria-hidden="true"></i>
            {{ climbsExpanded
              ? 'Cols'
              : `${routeStore.detectedClimbs.value.length} col${routeStore.detectedClimbs.value.length > 1 ? 's' : ''}` }}
          </span>
          <i :class="climbsExpanded ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down'" aria-hidden="true"></i>
        </button>
        <template v-if="climbsExpanded">
          <label v-if="climbPlanStore.targets.value.length" class="d-flex align-items-center gap-2 small text-muted" :title="t('routes.effort.hint')">
            {{ t('routes.effort.label') }}
            <select v-model="climbPlanStore.effort.value" class="form-select form-select-sm w-auto">
              <option v-for="e in EFFORTS" :key="e" :value="e">{{ t(`routes.effort.${e}`) }}</option>
            </select>
          </label>
          <div v-for="(climb, idx) in routeStore.detectedClimbs.value" :key="idx" class="climb-item">
            <div
              class="climb-pill"
              role="button"
              tabindex="0"
              @click="emit('select-climb', climb)"
              @keyup.enter="emit('select-climb', climb)"
              @mouseenter="emit('hover-climb', climb)"
              @mouseleave="emit('hover-climb', null)"
            >
              <span class="climb-pill-cat" :class="climb.category ? `climb-cat-${climb.category}` : 'climb-cat-uncat'">
                {{ climb.category || 'HC' }}
              </span>
              <span class="climb-pill-stats">
                <span
                  v-if="displayClimbName(climb)"
                  class="climb-pill-name"
                  :class="{ 'climb-pill-name-default': !climb.name }"
                >{{ displayClimbName(climb) }}</span>
                <span>{{ climb.lengthM >= 1000 ? (climb.lengthM / 1000).toFixed(1) + ' km' : Math.round(climb.lengthM) + ' m' }} · +{{ Math.round(climb.gain) }} m</span>
                <span class="climb-pill-grade">{{ climb.avgGrade.toFixed(1) }}%</span>
                <span v-if="climbPlanStore.targets.value[idx]" class="small text-muted d-block" :title="t('routes.effort.hint')">
                  <i class="fa-solid fa-bolt" aria-hidden="true"></i>
                  {{ t('routes.effort.short', { watts: climbPlanStore.targets.value[idx].watts, time: formatDuration(climbPlanStore.targets.value[idx].durationS) }) }}
                </span>
              </span>
              <button
                v-if="!routeStore.readOnly.value"
                type="button"
                class="climb-pill-rename"
                :title="t('routes.climb_rename_hint')"
                @click.stop="startClimbRename(idx, climb)"
              >
                <i class="fa-solid fa-pen" aria-hidden="true"></i>
              </button>
            </div>
            <div v-if="renamingClimbIdx === idx" class="climb-name-editor">
              <input
                :ref="setClimbNameInputRef"
                v-model="climbNameDraft"
                type="text"
                maxlength="60"
                :placeholder="t('routes.climb_name_placeholder')"
                @click.stop
                @keyup.enter="confirmClimbRename(climb)"
                @keyup.esc="cancelClimbRename"
                @blur="confirmClimbRename(climb)"
              />
            </div>
          </div>
        </template>
      </template>

      <!-- Le type d'activité et le profil de routage sont déplacés dans le menu
           d'actions du bandeau (cf. RouteBuilder.vue). -->

      <!-- Temps estimé -->
      <span class="stat-pill stat-pill-time" :title="timeHint">
        <span class="d-flex align-items-center gap-2">
          <i class="fa-solid fa-clock" aria-hidden="true"></i>
          <strong>{{ formatDuration(routeStore.estimatedSeconds.value) }}</strong>
        </span>
        <span class="speed-input-wrap">
          <input
            v-model.number="routeStore.avgSpeedKmh.value"
            type="number"
            min="3"
            max="80"
            :step="SPEED_STEP"
            class="speed-input"
            :title="t('routes.avg_speed_hint')"
            :aria-label="t('routes.avg_speed_hint')"
          />
          <small>km/h</small>
        </span>
        <!-- Ta vitesse réelle, applicable en un clic — informe le choix sans l'imposer. -->
        <button
          v-if="speedSuggestion"
          type="button"
          class="speed-suggestion"
          :title="t('routes.speed_suggestion_hint', { speed: speedSuggestion.speed, count: speedSuggestion.samples })"
          @click="applySpeedSuggestion"
        >
          <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
          {{ t('routes.speed_suggestion', { speed: speedSuggestion.speed }) }}
        </button>
      </span>

      <!-- TSS estimé — charge de la sortie, situé par rapport à la forme actuelle -->
      <button
        v-if="routeLoad"
        type="button"
        class="stat-pill stat-pill-tss"
        :title="t('routes.tss.hint')"
        @click="tssExpanded = !tssExpanded"
      >
        <span class="tss-head">
          <span class="d-flex align-items-center gap-2">
            <i class="fa-solid fa-bolt" aria-hidden="true"></i>
            <strong>{{ t('routes.tss.label') }} ≈ {{ routeLoad.tss }}</strong>
          </span>
          <span
            v-if="routeLoad.level"
            class="tss-level"
            :style="{ color: FEAS_COLOR[routeLoad.level] }"
            :title="t(`routes.tss.level_${routeLoad.level}_hint`)"
          >
            {{ t(`routes.tss.level_${routeLoad.level}`) }}
          </span>
        </span>
        <span v-if="tssExpanded" class="tss-details">
          <span>
            {{ routeLoad.watts
              ? t('routes.tss.power', { if: routeLoad.intensity.toFixed(2), watts: routeLoad.watts })
              : t('routes.tss.intensity_only', { if: routeLoad.intensity.toFixed(2) }) }}
          </span>
          <span v-if="routeLoad.ctlRatio != null">
            {{ t('routes.tss.ctl_ratio', { ratio: routeLoad.ctlRatio.toFixed(1) }) }}
          </span>
          <span v-if="routeLoad.tsbAfter != null" class="tss-form">
            {{ t('routes.tss.form', { before: routeLoad.tsbNow, after: routeLoad.tsbAfter }) }}
            <i
              class="fa-solid fa-circle tss-form-dot"
              :style="{ color: zoneColor(formZone(routeLoad.tsbAfter)) }"
              :title="t(`performance.load.zone_${formZone(routeLoad.tsbAfter)}`)"
              aria-hidden="true"
            ></i>
          </span>
          <span v-if="routeLoad.source === 'estimated'" class="tss-note">
            {{ t('routes.tss.estimated_note') }}
          </span>
        </span>
      </button>

      <RouteSurfaceBar />
      <RouteClosures @select-range="emit('select-range', $event)" />
      <RouteSupply @select-range="emit('select-range', $event)" />

      <!-- Lieux -->
      <template v-if="placesStore.relevantPlaces.value.length || placesStore.isFetchingPlaces.value || placesStore.placesFetchFailed.value">
        <button
          type="button"
          class="places-section-toggle"
          :title="placesStore.placesFetchFailed.value ? t('routes.places_retry') : undefined"
          @click="placesStore.placesFetchFailed.value
            ? emit('retry-places')
            : (placesStore.placesExpanded.value = !placesStore.placesExpanded.value)"
        >
          <span class="places-section-label">
            <i class="fa-solid fa-location-dot" aria-hidden="true"></i>
            {{ placesStore.placesFetchFailed.value || placesStore.placesExpanded.value
              ? t('routes.places_title')
              : `${placesStore.relevantPlaces.value.length} ${t('routes.places_count')}` }}
          </span>
          <span v-if="placesStore.isFetchingPlaces.value" class="spinner-border spinner-border-sm text-secondary" aria-hidden="true"></span>
          <i v-else-if="placesStore.placesFetchFailed.value" class="fa-solid fa-rotate-right" aria-hidden="true"></i>
          <i v-else :class="placesStore.placesExpanded.value ? 'fa-solid fa-chevron-up' : 'fa-solid fa-chevron-down'" aria-hidden="true"></i>
        </button>
        <div v-if="placesStore.placesFetchFailed.value" class="places-error">
          {{ t('routes.places_error') }}
        </div>
        <template v-if="!placesStore.placesFetchFailed.value && placesStore.placesExpanded.value">
          <div v-if="placesStore.isFetchingPlaces.value && !placesStore.relevantPlaces.value.length" class="places-loading">
            <span class="spinner-border spinner-border-sm" aria-hidden="true"></span>
            <span>{{ t('routes.places_loading') }}</span>
          </div>
          <div class="places-filter-bar">
            <button
              v-for="cat in placesStore.presentCategories.value"
              :key="cat.key"
              type="button"
              class="places-filter-btn"
              :class="{ active: placesStore.show[cat.key] }"
              :style="placesStore.show[cat.key] ? { color: cat.color } : undefined"
              :title="t(`profile.poi.${cat.labelKey}`)"
              @click="placesStore.show[cat.key] = !placesStore.show[cat.key]"
            >
              <i class="fa-solid" :class="cat.icon" aria-hidden="true"></i>
            </button>
          </div>
          <div
            v-for="(place, idx) in placesStore.filteredPlaces.value"
            :key="idx"
            class="place-pill"
            :title="place.name"
            style="cursor: pointer"
            @mouseenter="emit('hover-place', place)"
            @mouseleave="emit('hover-place', null)"
            @click="emit('select-place', place)"
          >
            <span class="place-pill-dist">{{ formatDistanceShort(place.distanceM) }}</span>
            <i
              v-if="categoryForType(place.type)"
              class="fa-solid place-pill-icon"
              :class="categoryForType(place.type)!.icon"
              :style="{ color: categoryForType(place.type)!.color }"
              aria-hidden="true"
            ></i>
            <span class="place-pill-name">{{ place.name }}</span>
            <span v-if="categoryForType(place.type)?.point && place.distFromRouteM > 0" class="place-pill-route-dist">
              {{ formatDistanceShort(place.distFromRouteM) }}
            </span>
          </div>
        </template>
      </template>

    </div>
  </div>
</template>

<style scoped>
.route-stats-sidebar {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}
.route-stats-sidebar .card-body {
  overflow-y: auto;
  min-height: 0;
}
.stat-pill {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.4rem;
  padding: 0.35rem 0.75rem;
  border-radius: 0.6rem;
  font-size: 0.85rem;
  font-variant-numeric: tabular-nums;
}
.stat-pill-distance { background: rgba(252, 76, 2, 0.12); color: #fc4c02; }
.stat-pill-up       { background: rgba(25, 135, 84, 0.12); color: #15803d; }
.stat-pill-time     { background: rgba(13, 110, 253, 0.10); color: #0d6efd; flex-direction: column; align-items: flex-start; gap: 0.3rem; }
.stat-pill-time .speed-input-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 0.15rem;
}
.stat-pill-time .speed-input-wrap small { font-size: 0.7rem; opacity: 0.75; }
.stat-pill-time .speed-input {
  width: 2.6rem;
  border: 1px solid rgba(13, 110, 253, 0.25);
  background: rgba(var(--bs-body-bg-rgb), 0.6);
  color: inherit;
  border-radius: 4px;
  padding: 0 0.25rem;
  font-size: 0.78rem;
  font-weight: 600;
  text-align: right;
  appearance: textfield;
  -moz-appearance: textfield;
}
.stat-pill-time .speed-input::-webkit-inner-spin-button,
.stat-pill-time .speed-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.stat-pill-time .speed-input:focus { outline: none; border-color: #0d6efd; }
.speed-suggestion {
  border: 1px dashed rgba(13, 110, 253, 0.4);
  background: transparent;
  color: inherit;
  border-radius: 999px;
  padding: 0.05rem 0.4rem;
  font-size: 0.7rem;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.speed-suggestion:hover { background: rgba(13, 110, 253, 0.15); }

.stat-pill-tss {
  background: rgba(111, 66, 193, 0.12);
  color: #6f42c1;
  border: none;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.3rem;
  text-align: left;
  cursor: pointer;
}
.stat-pill-tss:hover { background: rgba(111, 66, 193, 0.2); }
.tss-head {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.tss-level { font-size: 0.72rem; font-weight: 600; }
.tss-details {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  font-size: 0.72rem;
  font-weight: 500;
  opacity: 0.9;
}
.tss-form { display: inline-flex; align-items: center; gap: 0.3rem; }
.tss-form-dot { font-size: 0.5rem; }
.tss-note { opacity: 0.75; font-style: italic; }

.climbs-section-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0.35rem 0.75rem;
  border: none;
  border-radius: 0.6rem;
  background: rgba(25, 135, 84, 0.12);
  cursor: pointer;
  font-size: 0.85rem;
  font-weight: 600;
  color: #15803d;
}
.climbs-section-toggle:hover { background: rgba(25, 135, 84, 0.20); }
.climbs-section-label { display: flex; align-items: center; gap: 0.4rem; }

.climb-pill {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.3rem 0.6rem;
  border: 1px solid var(--bs-border-color-translucent);
  border-radius: 0.5rem;
  background: var(--bs-tertiary-bg);
  cursor: pointer;
  text-align: left;
  font-size: 0.8rem;
  transition: background 0.1s, border-color 0.1s;
}
.climb-pill:hover { background: var(--bs-success-bg-subtle); border-color: #16a34a; }
.climb-pill-cat { font-weight: 700; font-size: 0.72rem; min-width: 1.5rem; text-align: center; flex-shrink: 0; }
.climb-pill-stats { display: flex; flex-direction: column; line-height: 1.25; color: var(--bs-body-color); flex: 1; min-width: 0; }
.climb-pill-name { font-weight: 600; color: #14532d; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.climb-pill-name-default { font-weight: 500; font-style: italic; color: var(--bs-secondary-color); }
.climb-pill-grade { color: var(--bs-secondary-color); font-size: 0.73rem; }
.climb-pill-rename {
  flex-shrink: 0;
  border: none;
  background: transparent;
  color: var(--bs-secondary-color);
  padding: 0.2rem;
  border-radius: 0.3rem;
  font-size: 0.72rem;
  line-height: 1;
}
.climb-pill-rename:hover { color: #16a34a; background: rgba(22, 163, 74, 0.12); }
.climb-name-editor { padding: 0.1rem 0.2rem 0.3rem; }
.climb-name-editor input {
  width: 100%;
  border: 1px solid rgba(22, 163, 74, 0.4);
  border-radius: 0.4rem;
  padding: 0.25rem 0.5rem;
  font-size: 0.8rem;
}
.climb-name-editor input:focus { outline: none; border-color: #16a34a; box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.15); }

.climb-cat-HC    { color: var(--bs-body-color); }
.climb-cat-1     { color: var(--bs-danger-text-emphasis); }
.climb-cat-2     { color: #ea580c; }
.climb-cat-3     { color: #ca8a04; }
.climb-cat-4     { color: #16a34a; }
.climb-cat-uncat { color: var(--bs-secondary-color); }

.places-section-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding: 0.35rem 0.75rem;
  border: none;
  border-radius: 0.6rem;
  background: rgba(13, 110, 253, 0.10);
  cursor: pointer;
  font-size: 0.85rem;
  font-weight: 600;
  color: #1d4ed8;
}
.places-section-toggle:hover { background: rgba(13, 110, 253, 0.18); }
.places-section-label { display: flex; align-items: center; gap: 0.4rem; }

.place-pill {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.3rem 0.6rem;
  border: 1px solid var(--bs-border-color-translucent);
  border-radius: 0.5rem;
  background: var(--bs-tertiary-bg);
  font-size: 0.8rem;
}
.place-pill:hover { background: var(--bs-primary-bg-subtle); border-color: rgba(13,110,253,0.25); }
.place-pill-dist { flex-shrink: 0; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--bs-secondary-color); min-width: 2.5rem; text-align: right; }
.place-pill-name { color: var(--bs-body-color); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.place-pill-icon { font-size: 0.65rem; color: var(--bs-secondary-color); flex-shrink: 0; }
.place-pill-route-dist { flex-shrink: 0; font-size: 0.72rem; color: var(--bs-secondary-color); font-variant-numeric: tabular-nums; white-space: nowrap; }

.places-filter-bar { display: flex; align-items: center; gap: 0.3rem; padding: 0.1rem 0.6rem 0.35rem; }
.places-filter-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.18rem 0.5rem;
  border: 1px solid var(--bs-border-color-translucent);
  border-radius: 999px;
  background: var(--bs-secondary-bg);
  color: var(--bs-secondary-color);
  font-size: 0.68rem;
  cursor: pointer;
  transition: background 0.15s, color 0.15s, border-color 0.15s;
}
.places-filter-btn.active { background: rgba(13, 110, 253, 0.1); border-color: rgba(13, 110, 253, 0.35); color: #0d6efd; }
.places-loading { font-size: 0.78rem; color: var(--bs-secondary-color); display: flex; align-items: center; gap: 0.4rem; padding: 0.2rem 0.4rem; }
.places-error { font-size: 0.75rem; color: #dc3545; padding: 0.1rem 0.6rem 0.3rem; }
</style>
