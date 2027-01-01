<script setup lang="ts">
// Téléchargement FIT depuis la page de partage. Le parcours est fabriqué dans le navigateur
// (comme dans le créateur), à partir de l'itinéraire public du jeton : tracé, cols et virages.
// Pas de ravitaillement : la recherche de lieux demande une session.
import { ref } from 'vue'
import { buildFitCourse, COURSE_POINT, type CoursePointInput } from '../fitCourse'
import { downloadFit, fitTurnName, fitTurnType, FIT_MAX_POINTS } from '../routeFit'
import { attachClimbNames, buildDistancesM, detectClimbs, turnsFromVoiceHints } from '../routeHelpers'
import { passageSeconds, DEFAULT_SPEED_MODELS } from '../speedModel'
import { setActiveSport } from '../userPreferences'
import { t } from '../i18n'

const props = defineProps<{
  shareToken: string
  // Vitesse effective de l'auteur (celle de la durée affichée sur la page).
  speedKmh: number
}>()

const busy = ref(false)
const failed = ref(false)

async function download() {
  busy.value = true
  failed.value = false
  try {
    const res = await fetch(`/api/routes/shared/${encodeURIComponent(props.shareToken)}`, { headers: { Accept: 'application/json' } })
    if (!res.ok) throw new Error(String(res.status))
    const { route } = await res.json()
    const geom = route.geometry
    if (geom.length < 2) throw new Error('empty')

    // Les seuils de détection des cols dépendent du sport.
    setActiveSport(route.activity)
    const cum = buildDistancesM(geom)
    const climbs = attachClimbNames(detectClimbs(geom.map((c: number[]) => c[2]), cum), geom, route.climb_names)
    const summits: CoursePointInput[] = climbs.map((c) => (
      { distM: cum[c.endIdx], lng: geom[c.endIdx][0], lat: geom[c.endIdx][1], type: COURSE_POINT.summit, name: c.name || '' }
    ))
    const turns: CoursePointInput[] = turnsFromVoiceHints(route.voice_hints, geom, cum).map((turn) => (
      { distM: turn.distM, lng: geom[turn.idx][0], lat: geom[turn.idx][1], type: fitTurnType(turn), name: fitTurnName(turn) }
    ))

    const model = route.speed_model ?? DEFAULT_SPEED_MODELS[route.activity as keyof typeof DEFAULT_SPEED_MODELS]
    downloadFit(buildFitCourse({
      name: route.name,
      sport: route.activity,
      coords: geom,
      times: passageSeconds(geom, props.speedKmh, model),
      start: new Date(),
      points: [...summits, ...turns].slice(0, FIT_MAX_POINTS),
    }), route.name)
  } catch {
    failed.value = true
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button type="button" class="btn btn-sm" :class="failed ? 'btn-outline-danger' : 'btn-outline-secondary'" :disabled="busy"
          :title="failed ? t('routes.summary.fit_error') : t('routes.summary.fit')" @click="download">
    <span v-if="busy" class="spinner-border spinner-border-sm" role="status"></span>
    <template v-else>FIT</template>
  </button>
</template>
