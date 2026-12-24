import type { Ref } from 'vue'
import { type EditMode } from '../builderTypes'
import { t } from '../i18n'
import { routeHistory } from '../stores/routeHistory'
import { routeStore } from '../stores/routeStore'
import { MARKER_KINDS, markerMeta, markerKindLabel } from '../routeMarkers'
import { type MarkerKind } from '../routeMarkers'
import { bearingFromRoute } from '../routeHelpers'
import { streetViewUrl } from '../streetView'
import { escapeHtml, googleMapsUrl, popupHeaderHtml, popupLinkHtml } from '../placePopup'
import { reverseGeocode } from '../composables/usePlaceSearch'

// Repères d'itinéraire (départ, arrivée, parking) sur la carte du créateur.
interface Ctx {
  routeMarkerGroup: any
  props: any
  overClimbMarker: any
  routeMarkerPopup: any
  flyTo: (lng: number, lat: number, zoom?: any) => any
  mapInstance: any
  hideHoverMarker: () => any
  _maplibregl: any
  editMode: Ref<EditMode>
  openMenu: Ref<'style' | 'display' | 'edit' | null>
  poiDialog: Ref<{ lng: number; lat: number; name: string; category: string } | null>
  markerDialog: Ref<{ lng: number; lat: number; kind: MarkerKind; label: string } | null>
  clearMeasure: any
}

export function useBuilderRouteMarkers(ctx: Ctx) {
  const { routeMarkerGroup, props, flyTo, hideHoverMarker, editMode, openMenu, poiDialog, markerDialog, clearMeasure } = ctx

  // ─── Repères d'itinéraire (départ / arrivée / parking) ──────────────────────────
  // Rendu permanent des repères posés à la main (routeStore.markers), déplaçables et
  // éditables hors lecture seule. Réinstallés à chaque mutation (ajout / drag / édition
  // / suppression) et au chargement d'un itinéraire (refreshRouteMarkers).

  function clearRouteMarkers() {
    routeMarkerGroup.clear()
  }

  function installRouteMarkers() {
    clearRouteMarkers()
    if (!props.state.showMarkers) return
    const editable = !routeStore.readOnly.value
    routeStore.markers.value.forEach((marker, idx) => {
      // Le groupe réduit le repère quand on dézoome (comme les cols), via --wp-scale.
      const m = routeMarkerGroup.add(buildRouteMarkerEl(marker), [marker.lng, marker.lat], { anchor: 'bottom-left', draggable: editable })
      if (!m) return
      if (editable) {
        // Fige le déplacement de la carte pendant le drag et écrit la nouvelle position
        // dans le store à la fin (le tableau reste indexé comme au rendu).
        m.on('dragstart', () => { ctx.overClimbMarker = true; if (ctx.routeMarkerPopup) closeRouteMarkerPopup() })
        m.on('dragend', () => {
          const { lng, lat } = m.getLngLat()
          const cur = routeStore.markers.value[idx]
          if (cur) routeStore.markers.value[idx] = { ...cur, lng, lat }
          ctx.overClimbMarker = false
        })
      }
    })
  }

  function buildRouteMarkerEl(marker: { kind: string; lng: number; lat: number; label?: string; address?: string }) {
    const el = document.createElement('div')
    const meta = markerMeta(marker.kind)
    const icon = meta?.icon ?? 'fa-location-dot'
    const kindLabel = markerKindLabel(marker.kind)
    // Libellé toujours visible (pastille type « col ») : type + libellé libre éventuel.
    const text = marker.label ? `${escapeHtml(kindLabel)} · ${escapeHtml(marker.label)}` : escapeHtml(kindLabel)
    el.className = 'route-marker'
    el.style.color = meta?.color ?? '#6b7280'
    el.title = marker.label ? `${kindLabel} · ${marker.label}` : kindLabel
    el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i><span class="route-marker-label">${text}</span>`
    el.addEventListener('click', (ev) => {
      ev.stopPropagation()
      // Zoome raisonnablement sur le repère (sans jamais dézoomer) et ouvre le popup
      // (Google Maps / Street View, plus renommer / supprimer hors lecture seule).
      flyTo(marker.lng, marker.lat, Math.max(ctx.mapInstance?.getZoom() ?? 15, 15))
      showRouteMarkerPopup(marker)
    })
    el.addEventListener('mousedown', (ev) => ev.stopPropagation())
    el.addEventListener('mouseenter', () => { ctx.overClimbMarker = true; hideHoverMarker() })
    el.addEventListener('mouseleave', () => { ctx.overClimbMarker = false })
    return el
  }

  function closeRouteMarkerPopup() {
    if (ctx.routeMarkerPopup) { ctx.routeMarkerPopup.remove(); ctx.routeMarkerPopup = null }
  }

  // Popup d'un repère : titre = libellé (ou type), liens Google Maps / Street View (mêmes
  // que les POI) et — hors lecture seule — actions renommer / supprimer. Retrouve le repère
  // par identité de coordonnées.
  function showRouteMarkerPopup(marker: { kind: string; lng: number; lat: number; label?: string; address?: string }) {
    if (!ctx._maplibregl || !ctx.mapInstance) return
    closeRouteMarkerPopup()
    const title = marker.label ? `${markerKindLabel(marker.kind)} — ${marker.label}` : markerKindLabel(marker.kind)
    const addressRow = marker.address ? `<div class="place-popup-address">${escapeHtml(marker.address)}</div>` : ''
    const OFFSET = 0.00008
    const mapsUrl = googleMapsUrl(marker.lat + OFFSET, marker.lng + OFFSET)
    // Navigation Google Maps en voiture depuis la position courante vers le repère
    // (l'app mobile prend le relais du lien si elle est installée) : les repères sont
    // des points d'accès (parking, départ), on s'y rend en voiture.
    const dirUrl = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${marker.lat},${marker.lng}`
    // Caméra Street View orientée depuis le tracé vers le repère (s'il y a un tracé chargé).
    const svUrl = streetViewUrl(marker.lat, marker.lng, bearingFromRoute(routeStore.geometry.value, marker.lng, marker.lat))
    const wrap = document.createElement('div')
    wrap.className = 'place-popup'
    const editActions = routeStore.readOnly.value ? '' : `
      <button type="button" class="place-popup-link place-popup-link--rename">
        <i class="fa-solid fa-pen" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.marker_edit_label'))}</span>
      </button>
      <button type="button" class="place-popup-link place-popup-link--address">
        <i class="fa-solid fa-location-dot" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.marker_edit_address'))}</span>
      </button>
      <button type="button" class="place-popup-link place-popup-link--delete">
        <i class="fa-solid fa-trash" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.marker_delete'))}</span>
      </button>`
    wrap.innerHTML = `
      ${popupHeaderHtml(title)}
      ${addressRow}
      ${editActions}
      ${popupLinkHtml({ href: mapsUrl, icon: 'fa-brands fa-google', label: 'Google Maps' })}
      ${popupLinkHtml({ href: dirUrl, icon: 'fa-solid fa-diamond-turn-right', label: t('routes.directions') })}
      ${popupLinkHtml({ href: svUrl, icon: 'fa-solid fa-street-view', label: t('routes.street_view'), className: 'place-popup-link--streetview' })}`
    ctx.routeMarkerPopup = new ctx._maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
      .setLngLat([marker.lng, marker.lat])
      .setDOMContent(wrap)
      .addTo(ctx.mapInstance)
    wrap.querySelector('.place-popup-close')?.addEventListener('click', closeRouteMarkerPopup)
    wrap.querySelector('.place-popup-link--rename')?.addEventListener('click', () => {
      const label = window.prompt(t('routes.marker_label'), marker.label || '')
      if (label == null) return
      const idx = routeStore.markers.value.indexOf(marker as any)
      closeRouteMarkerPopup()
      if (idx < 0) return
      const clean = label.trim()
      const cur = routeStore.markers.value[idx]
      const { label: _oldLabel, ...rest } = cur
      routeStore.markers.value[idx] = clean ? { ...rest, label: clean } : rest
      installRouteMarkers()
    })
    wrap.querySelector('.place-popup-link--address')?.addEventListener('click', () => {
      const address = window.prompt(t('routes.marker_address'), marker.address || '')
      if (address == null) return
      const idx = routeStore.markers.value.indexOf(marker as any)
      closeRouteMarkerPopup()
      if (idx < 0) return
      const clean = address.trim()
      const cur = routeStore.markers.value[idx]
      const { address: _oldAddress, ...rest } = cur
      routeStore.markers.value[idx] = clean ? { ...rest, address: clean } : rest
      installRouteMarkers()
    })
    wrap.querySelector('.place-popup-link--delete')?.addEventListener('click', () => {
      const idx = routeStore.markers.value.indexOf(marker as any)
      closeRouteMarkerPopup()
      if (idx < 0) return
      routeStore.markers.value.splice(idx, 1)
      installRouteMarkers()
    })
  }

  // Sélectionne le mode d'édition (dropdown). Ferme les dialogues/popups de pose en
  // cours pour repartir d'un état propre, et referme le menu.
  function setEditMode(mode: EditMode) {
    editMode.value = mode
    openMenu.value = null
    if (mode !== 'poi') poiDialog.value = null
    if (mode !== 'marker') markerDialog.value = null
    // Quitter le mode mesure efface la mesure en cours : elle n'est ni enregistrée ni
    // visible ailleurs, la garder afficherait une ligne orpheline sur la carte.
    if (mode !== 'measure') clearMeasure()
  }

  // Ouvre le dialogue de création (type + libellé) au point cliqué en mode « poser ».
  function openMarkerDialog(lng: number, lat: number) {
    markerDialog.value = { lng, lat, kind: MARKER_KINDS[0].kind, label: '' }
  }

  // Enregistre le repère saisi dans le dialogue et le rend immédiatement. L'adresse est
  // détectée après coup (Nominatim /reverse) et ajoutée au repère quand elle arrive — la
  // pose elle-même n'attend jamais le réseau.
  async function saveMarkerFromDialog() {
    const d = markerDialog.value
    if (!d) return
    const label = d.label.trim()
    const marker = label ? { kind: d.kind, lng: d.lng, lat: d.lat, label } : { kind: d.kind, lng: d.lng, lat: d.lat }
    routeStore.markers.value.push(marker)
    markerDialog.value = null
    installRouteMarkers()
    const address = await reverseGeocode(d.lat, d.lng)
    if (!address) return
    const idx = routeStore.markers.value.indexOf(marker)
    if (idx < 0) return
    routeStore.markers.value[idx] = { ...routeStore.markers.value[idx], address }
    routeHistory.amend('markers')
    // Reconstruit les repères de la carte : le gestionnaire de clic posé par
    // installRouteMarkers() plus haut a capturé l'ancien objet (sans adresse) dans sa
    // closure, il faut le réinstaller pour qu'un clic ouvre la popup à jour.
    installRouteMarkers()
  }

  return { installRouteMarkers, closeRouteMarkerPopup, setEditMode, openMarkerDialog, saveMarkerFromDialog }
}
