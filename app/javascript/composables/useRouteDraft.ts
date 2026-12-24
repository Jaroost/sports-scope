import { ref, watch, onBeforeUnmount, toRaw, type Ref } from 'vue'
import { routeStore } from '../stores/routeStore'
import { draftKey, readDraft, removeDraft, sameDraftContent, writeDraft, type RouteDraft, type RouteDraftData } from '../routeDraft'

// Sauvegarde locale de l'itinéraire non enregistré et proposition de reprise.
// `dirty` est celui du créateur : on n'écrit que ce qui diffère de l'enregistré.
export function useRouteDraft(dirty: Ref<boolean>, apply: (data: RouteDraftData) => void) {
  const offered = ref<RouteDraft | null>(null)
  const userId = document.querySelector<HTMLMetaElement>('meta[name="user-id"]')?.content ?? ''
  let active = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const key = () => draftKey(userId, routeStore.currentId.value)

  function current(): RouteDraftData {
    return JSON.parse(JSON.stringify({
      name: routeStore.name.value,
      avgSpeed: routeStore.avgSpeedOverride.value,
      sport: routeStore.sport.value,
      profile: routeStore.profile.value,
      waypoints: toRaw(routeStore.waypoints.value),
      markers: toRaw(routeStore.markers.value),
      climbNames: toRaw(routeStore.climbNames.value),
      acceptedUturns: toRaw(routeStore.acceptedUturns.value),
    }))
  }

  function flush() {
    if (timer) clearTimeout(timer)
    timer = null
    if (active && dirty.value) writeDraft(localStorage, key(), current())
  }

  const onHidden = () => { if (document.visibilityState === 'hidden') flush() }

  // À appeler une fois l'itinéraire chargé. En impersonation, rien n'est lu ni écrit : le
  // navigateur est celui de l'administrateur.
  function start() {
    if (document.querySelector('meta[name="impersonating"]')) return
    const draft = readDraft(localStorage, key())
    if (draft && sameDraftContent(draft.data, current())) removeDraft(localStorage, key())
    else offered.value = draft
    active = true
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', onHidden)
  }

  watch(
    [routeStore.waypoints, routeStore.markers, routeStore.climbNames, routeStore.acceptedUturns,
      routeStore.name, routeStore.sport, routeStore.profile, routeStore.avgSpeedKmh, dirty],
    () => {
      if (!active) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(flush, 500)
    },
    { deep: true },
  )

  function restore() {
    const draft = offered.value
    if (!draft) return
    offered.value = null
    apply(draft.data)
  }

  function discard() {
    offered.value = null
    // Si l'on a déjà édité, le stockage porte le travail en cours : on le garde.
    if (!dirty.value) removeDraft(localStorage, key())
  }

  // Après un enregistrement. `previousId` : l'identifiant d'avant (null pour un itinéraire neuf).
  function clear(previousId: number | null) {
    if (timer) clearTimeout(timer)
    timer = null
    offered.value = null
    removeDraft(localStorage, draftKey(userId, previousId))
    removeDraft(localStorage, key())
  }

  onBeforeUnmount(() => {
    flush()
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('visibilitychange', onHidden)
  })

  return { offered, start, restore, discard, clear }
}
