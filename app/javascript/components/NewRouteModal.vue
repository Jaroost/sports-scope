<script setup lang="ts">
import { ref, watch, nextTick } from 'vue'
import { t } from '../i18n'
import { userPreferences, routeProfileForSport, SPORT_SEASONS } from '../userPreferences'
import type { Sport } from '../userPreferences'
import RoutingProfileSelect from './RoutingProfileSelect.vue'
import { profileDescription } from '../routingProfiles'

// Modale réutilisable demandée à la création d'un itinéraire (page home, liste,
// import GPX) : récupère le nom et le type d'activité avant d'ouvrir le créateur.
const props = defineProps<{
  show: boolean
  // Nom pré-rempli (ex. nom de fichier GPX sans extension).
  initialName?: string
  initialSport?: Sport
}>()

const emit = defineEmits<{
  confirm: [payload: { name: string; sport: Sport; profile: string }]
  close: []
}>()


function sportIcon(s: Sport) {
  return s === 'skitour' || s === 'nordic' ? 'fa-person-skiing-nordic' : s === 'snowshoe' ? 'fa-shoe-prints' : s === 'hiking' ? 'fa-person-hiking' : s === 'mtb' ? 'fa-mountain' : 'fa-bicycle'
}

const name = ref('')
const sport = ref<Sport>(userPreferences().display.default_sport)
const profile = ref<string>(routeProfileForSport(sport.value))
const nameInputEl = ref<HTMLInputElement | null>(null)

// Le profil de routage est filtré par sport : changer de sport réaligne sur le
// défaut du nouveau sport (préférence compte ou défaut catalogue).
function selectSport(s: Sport) {
  if (s === sport.value) return
  sport.value = s
  profile.value = routeProfileForSport(s)
}

// À chaque ouverture, on réinitialise le formulaire à partir des valeurs
// pré-remplies et on place le focus sur le champ nom.
watch(() => props.show, (open) => {
  if (!open) return
  name.value = props.initialName ?? ''
  sport.value = props.initialSport ?? userPreferences().display.default_sport
  profile.value = routeProfileForSport(sport.value)
  nextTick(() => {
    nameInputEl.value?.focus()
    nameInputEl.value?.select()
  })
})

function submit() {
  const trimmed = name.value.trim().slice(0, 80)
  if (!trimmed) return
  emit('confirm', { name: trimmed, sport: sport.value, profile: profile.value })
}
</script>

<template>
  <Transition name="modal">
    <div v-if="show" class="modal-backdrop-newroute" @click.self="emit('close')">
      <div class="modal-dialog-newroute shadow-lg">
        <div class="modal-header-newroute">
          <strong>{{ t('routes.new') }}</strong>
          <button type="button" class="btn-close" @click="emit('close')" :aria-label="t('routes.cancel')"></button>
        </div>
        <div class="modal-body-newroute d-flex flex-column gap-3">
          <div>
            <label for="new-route-name" class="form-label small fw-semibold mb-1">
              {{ t('routes.name_label') }}
            </label>
            <input
              id="new-route-name"
              ref="nameInputEl"
              v-model="name"
              type="text"
              class="form-control"
              :placeholder="t('routes.name_placeholder')"
              :maxlength="80"
              @keydown.enter.prevent="submit"
            />
          </div>
          <div>
            <label class="form-label small fw-semibold mb-1 d-block">
              {{ t('routes.wt_sport') }}
            </label>
            <div v-for="season in SPORT_SEASONS" :key="season.key" class="d-flex align-items-center gap-2 mb-1">
              <span class="small text-muted season-label">{{ t(`routes.season_${season.key}`) }}</span>
              <div class="btn-group btn-group-sm flex-grow-1" role="group" :aria-label="t(`routes.season_${season.key}`)">
                <button
                  v-for="s in season.sports"
                  :key="s"
                  type="button"
                  class="btn"
                  :class="sport === s ? 'btn-primary' : 'btn-outline-secondary'"
                  :title="t(`routes.wt_sport_${s}`)"
                  @click="selectSport(s)"
                >
                  <i :class="`fa-solid ${sportIcon(s)}`" aria-hidden="true"></i>
                  <span class="ms-1">{{ t(`routes.wt_sport_${s}`) }}</span>
                </button>
              </div>
            </div>
          </div>
          <div>
            <label for="new-route-profile" class="form-label small fw-semibold mb-1 d-block">
              {{ t('routes.profile_label') }}
            </label>
            <RoutingProfileSelect id="new-route-profile" v-model="profile" :sport="sport" />
            <p class="small text-muted mb-0 mt-1">
              {{ profileDescription(profile) }}
            </p>
          </div>
        </div>
        <div class="modal-footer-newroute d-flex justify-content-end gap-2">
          <button type="button" class="btn btn-outline-secondary" @click="emit('close')">
            {{ t('routes.cancel') }}
          </button>
          <button type="button" class="btn btn-warning" :disabled="!name.trim()" @click="submit">
            <i class="fa-solid fa-plus me-1" aria-hidden="true"></i>
            {{ t('routes.create') }}
          </button>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.season-label { min-width: 3.5rem; }
.modal-backdrop-newroute {
  position: fixed;
  inset: 0;
  z-index: 1060;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
  background: rgba(0, 0, 0, 0.5);
}

.modal-dialog-newroute {
  width: 100%;
  max-width: 420px;
  background: var(--bs-body-bg);
  border-radius: 0.5rem;
  overflow: hidden;
}

.modal-header-newroute {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0.75rem 1rem;
  border-bottom: 1px solid var(--bs-border-color);
}

.modal-body-newroute {
  padding: 1rem;
}

.modal-footer-newroute {
  padding: 0.75rem 1rem;
  border-top: 1px solid var(--bs-border-color);
}

.modal-enter-active,
.modal-leave-active {
  transition: opacity 0.15s ease;
}
.modal-enter-from,
.modal-leave-to {
  opacity: 0;
}
</style>
