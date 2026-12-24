import type { Ref } from 'vue'
import { ref, computed, onBeforeUnmount } from 'vue'
import { t } from '../i18n'
import { MAP_STYLES } from '../mapStyles'
import { routeStore } from '../stores/routeStore'
import { selectionStore } from '../stores/selectionStore'
import { formatDistancePrecise, shareVersionParam } from '../routeHelpers'

// Partage d'un itinéraire (lien public, fond de carte imposé) et ouverture dans Komoot.
interface Ctx {
  navigateToken: Ref<any>
  localePrefix: any
  routeUpdatedAt: Ref<string | null>
  shareMapStyle: Ref<string | null>
}

export function useRouteShare(ctx: Ctx) {
  const { navigateToken, localePrefix, routeUpdatedAt, shareMapStyle } = ctx

  // ─── Partage ──────────────────────────────────────────────────────────────────

  // Même lien que la liste des itinéraires : la page de résumé publique, porteuse des
  // balises Open Graph et menant aux trois formes de l'itinéraire (lecture seule,
  // navigation, GPX). Feuille de partage native si disponible, sinon presse-papier.
  const shareUrl = computed(() =>
    navigateToken.value
      ? `${window.location.origin}${localePrefix}/routes/${encodeURIComponent(navigateToken.value)}${shareVersionParam(routeUpdatedAt.value)}`
      : null,
  )
  const shareCopied = ref(false)
  let shareCopiedTimer: ReturnType<typeof setTimeout> | null = null

  async function shareRoute() {
    const url = shareUrl.value
    if (!url) return
    const text = [
      formatDistancePrecise(routeStore.distanceM.value),
      routeStore.elevGainM.value ? `${Math.round(routeStore.elevGainM.value)} m D+` : null,
    ].filter(Boolean).join(' · ')
    try {
      if (navigator.share) {
        await navigator.share({ title: routeStore.name.value || t('routes.share'), text, url })
        return
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return // feuille de partage refermée par l'utilisateur
    }
    try {
      await navigator.clipboard.writeText(url)
      shareCopied.value = true
      if (shareCopiedTimer) clearTimeout(shareCopiedTimer)
      shareCopiedTimer = setTimeout(() => { shareCopied.value = false }, 2000)
    } catch {
      window.prompt(t('routes.share'), url)
    }
  }

  // ─── Fond de carte du lien partagé ────────────────────────────────────────────
  // Réglé dans ShareMapStyleDialog (partagé avec la liste des itinéraires), qui
  // enregistre lui-même. Ici on ne garde que l'ouverture et l'état affiché.
  const showShareMapDialog = ref(false)

  // Fond actuellement imposé (null tant qu'il n'y a pas de consigne) : alimente
  // l'indication portée par l'entrée de menu.
  const shareMapStyleMeta = computed(() => MAP_STYLES.find((s) => s.id === shareMapStyle.value) ?? null)

  function onShareMapStyleSaved({ styleId, updatedAt }: { styleId: string | null; updatedAt: string | null }) {
    shareMapStyle.value = styleId
    if (updatedAt) routeUpdatedAt.value = updatedAt
  }

  // ─── Komoot ───────────────────────────────────────────────────────────────────

  function openInKomoot() {
    const wps = routeStore.waypoints.value
    if (wps.length < 2) return
    const MAX = 20
    let pts = wps
    if (pts.length > MAX) {
      if (!window.confirm(t('routes.komoot_waypoint_limit', { count: pts.length }))) return
      const middle = pts.slice(1, -1)
      const step = middle.length / (MAX - 2)
      const sampled = Array.from({ length: MAX - 2 }, (_, i) => middle[Math.floor(i * step)])
      pts = [pts[0], ...sampled, pts[pts.length - 1]]
    }
    const lats = pts.map((w) => w.lat), lngs = pts.map((w) => w.lng)
    const centerLat = ((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(5)
    const centerLng = ((Math.min(...lngs) + Math.max(...lngs)) / 2).toFixed(5)
    const points = pts.map((w, i) => `p[${i}][loc]=${w.lat},${w.lng}`).join('&')
    window.open(`https://www.komoot.com/plan/@${centerLat},${centerLng},12z?sport=touringbicycle&${points}`, '_blank', 'noopener,noreferrer')
  }

  function openSelectionInKomoot() {
    if (!selectionStore.selectionRange.value || !routeStore.geometry.value.length) return
    const i0 = selectionStore.cumDistKm.indexOf(selectionStore.selectionRange.value.startKm) || 0
    const i1 = selectionStore.cumDistKm.indexOf(selectionStore.selectionRange.value.endKm) || 0
    const lo = Math.min(i0, i1), hi = Math.max(i0, i1)
    const geom = routeStore.geometry.value
    if (!geom[lo] || !geom[hi]) return
    const MAX = 20
    const indices = [lo]
    if (hi - lo > 1) {
      const middle = Array.from({ length: hi - lo - 1 }, (_, i) => lo + 1 + i)
      const step = middle.length / (MAX - 2)
      const sampled = middle.length <= MAX - 2 ? middle : Array.from({ length: MAX - 2 }, (_, i) => middle[Math.floor(i * step)])
      indices.push(...sampled)
    }
    indices.push(hi)
    const pts = indices.map((i) => ({ lat: geom[i][1], lng: geom[i][0] }))
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng)
    const centerLat = ((Math.min(...lats) + Math.max(...lats)) / 2).toFixed(5)
    const centerLng = ((Math.min(...lngs) + Math.max(...lngs)) / 2).toFixed(5)
    const points = pts.map((p, i) => `p[${i}][loc]=${p.lat},${p.lng}`).join('&')
    window.open(`https://www.komoot.com/plan/@${centerLat},${centerLng},12z?sport=touringbicycle&${points}`, '_blank', 'noopener,noreferrer')
  }

  onBeforeUnmount(() => { if (shareCopiedTimer) clearTimeout(shareCopiedTimer) })

  return { shareUrl, shareCopied, shareRoute, showShareMapDialog, shareMapStyleMeta, onShareMapStyleSaved, openInKomoot, openSelectionInKomoot }
}
