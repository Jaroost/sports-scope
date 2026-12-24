<script setup lang="ts">
// Historique d'un segment : le graphique de progression + le tableau des passages.
// Partagé par la liste des segments découverts (`ActivitySegments`) et le panneau de
// comparaison d'un tronçon choisi (`SegmentCompare`) — c'est le même contenu, seule
// l'origine de la plage change.
import type { PropType } from 'vue'
import { t } from '../i18n'
import { formatPace100 } from '../swim'
import { formatPace, paceMinPerKm, formatChrono } from '../activityHelpers'
import SegmentHistoryChart from './SegmentHistoryChart.vue'
import ReverseBadge from './ReverseBadge.vue'
import type { SegmentEffort } from '../segmentTypes'
import { overlayTrackStore, overlayTrackKey, OVERLAY_TRACK_COLOR } from '../stores/overlayTrackStore'

const props = defineProps({
  efforts: { type: Array as PropType<SegmentEffort[]>, default: () => [] },
  // Passage de la sortie affichée : il ouvre le tableau et sert de référence aux écarts.
  currentDurationS: { type: Number, required: true },
  currentReverse: { type: Boolean, default: false },
  currentDate: { type: String, default: '' },
  // Total des passages connus — au-delà de ce que `efforts` en montre.
  count: { type: Number, default: 0 },
  distanceM: { type: Number, required: true },
  isRun: { type: Boolean, default: false },
  isSwim: { type: Boolean, default: false },
})

const lang = (typeof document !== 'undefined' && document.documentElement.lang) || ''
const localePrefix = lang ? `/${lang}` : ''

const chrono = formatChrono

const { track: overlayTrack, loadingKey, failedKey } = overlayTrackStore

function isShown(effort: SegmentEffort): boolean {
  return overlayTrack.value?.key === overlayTrackKey(effort)
}

function trackButtonTitle(effort: SegmentEffort): string {
  if (failedKey.value === overlayTrackKey(effort)) return t('strava.segments.track_error')
  return t(isShown(effort) ? 'strava.segments.hide_track' : 'strava.segments.show_track')
}

function toggleTrack(effort: SegmentEffort) {
  overlayTrackStore.toggle(effort, `${effortDate(effort)} · ${effort.name}`)
}

// Écart au temps du jour, signé (négatif = ce passage-là était plus rapide).
function delta(seconds: number, reference: number): string {
  const d = Math.round(seconds - reference)
  if (d === 0) return '='
  return `${d > 0 ? '+' : '−'}${chrono(Math.abs(d))}`
}

// Allure (course) ou vitesse moyenne (le reste) d'un passage sur le segment.
function speed(seconds: number): string {
  if (!seconds) return '–'
  const mps = props.distanceM / seconds
  if (props.isSwim) return `${formatPace100(mps > 0 ? 100 / mps : null)} /100 m`
  if (props.isRun) return `${formatPace(paceMinPerKm(mps))} /km`
  return `${(mps * 3.6).toFixed(1)} km/h`
}

function activityUrl(effort: SegmentEffort): string {
  const path = effort.source === 'imported' ? 'imported_activities' : 'activities'
  return `${localePrefix}/${path}/${effort.external_id}`
}

function effortDate(effort: SegmentEffort): string {
  if (!effort.started_at) return '–'
  return new Date(effort.started_at).toLocaleDateString(lang || undefined, {
    day: '2-digit', month: '2-digit', year: '2-digit',
  })
}
</script>

<template>
  <div>
    <!-- Progression : un point par passage, date en x, chrono en y, un sens par série
         (le sens inverse n'est pas comparable au sens direct). -->
    <SegmentHistoryChart
      class="mb-3"
      :efforts="efforts"
      :current-duration-s="currentDurationS"
      :current-reverse="currentReverse"
      :current-date="currentDate"
    />
    <div class="table-responsive">
      <table class="table table-sm align-middle mb-1">
        <thead>
          <tr class="text-muted small">
            <th scope="col">{{ t('strava.segments.date') }}</th>
            <th scope="col">{{ t('strava.segments.time') }}</th>
            <th scope="col">{{ t('strava.segments.delta') }}</th>
            <!-- Vitesse (ou allure en course) : le chrono seul ne dit rien tant qu'on
                 n'a pas la longueur du segment en tête. -->
            <th scope="col">{{ isRun ? t('strava.stream.pace') : t('strava.stream.velocity_smooth') }}</th>
            <th scope="col"></th>
            <th scope="col"></th>
          </tr>
        </thead>
        <tbody>
          <tr class="table-active">
            <td>
              {{ t('strava.segments.this_activity') }}
              <ReverseBadge v-if="currentReverse" />
            </td>
            <td class="fw-semibold">{{ chrono(currentDurationS) }}</td>
            <td class="text-muted">=</td>
            <td class="text-muted small">{{ speed(currentDurationS) }}</td>
            <td></td>
            <td></td>
          </tr>
          <tr v-for="effort in efforts" :key="`${effort.source}-${effort.external_id}-${effort.started_at}-${effort.duration_s}`">
            <td>{{ effortDate(effort) }}</td>
            <td>
              {{ chrono(effort.duration_s) }}
              <ReverseBadge v-if="effort.reverse" />
            </td>
            <td :class="effort.duration_s < currentDurationS ? 'text-success' : 'text-danger'">
              {{ effort.reverse === currentReverse ? delta(effort.duration_s, currentDurationS) : '–' }}
            </td>
            <td class="text-muted small">{{ speed(effort.duration_s) }}</td>
            <td class="small">
              <a :href="activityUrl(effort)" class="link-secondary text-decoration-none">
                {{ effort.name }}
              </a>
            </td>
            <td class="text-end">
              <!-- Rien à superposer pour un autre passage de la sortie affichée. -->
              <button
                v-if="!effort.own"
                type="button" class="btn btn-sm btn-outline-secondary py-0"
                :style="isShown(effort) ? { background: OVERLAY_TRACK_COLOR, borderColor: OVERLAY_TRACK_COLOR, color: '#fff' } : undefined"
                :title="trackButtonTitle(effort)"
                :aria-label="trackButtonTitle(effort)"
                :aria-pressed="isShown(effort)"
                :disabled="loadingKey === overlayTrackKey(effort)"
                @click="toggleTrack(effort)"
              >
                <span v-if="loadingKey === overlayTrackKey(effort)" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
                <i v-else-if="failedKey === overlayTrackKey(effort)" class="fa-solid fa-triangle-exclamation text-danger" aria-hidden="true"></i>
                <i v-else class="fa-solid fa-map-location-dot" aria-hidden="true"></i>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="efforts.length < count - 1" class="text-muted small mb-0">
      {{ t('strava.segments.truncated', { count: efforts.length }) }}
    </p>
  </div>
</template>
