import type { Ref } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { type Place } from '../stores/placesStore'
import { savedPoisStore } from '../stores/savedPoisStore'
import { type SavedPoi } from '../savedPois'
import { categoryForType, POI_CATEGORIES } from '../poiCategories'
import { bearingFromRoute } from '../routeHelpers'
import { streetViewUrl } from '../streetView'
import { escapeHtml, googleMapsUrl, popupHeaderHtml, popupMapLinksHtml } from '../placePopup'

// POI enregistrés par le compte, sur la carte du créateur.
interface Ctx {
  savedPoiGroup: any
  props: any
  overClimbMarker: any
  hideHoverMarker: () => any
  savedPoiPopup: any
  _maplibregl: any
  mapInstance: any
  poiDialog: Ref<{ lng: number; lat: number; name: string; category: string } | null>
}

export function useBuilderSavedPois(ctx: Ctx) {
  const { savedPoiGroup, props, hideHoverMarker, poiDialog } = ctx

  // ─── POI sauvegardés ──────────────────────────────────────────────────────────
  // Rendu permanent des POI de la table `pois` (posés à la main ou épinglés). Style
  // identique aux POI Overpass + badge étoile (.place-marker--saved). Filtrés par
  // l'état d'affichage par catégorie (savedPoisStore.show).

  function clearSavedPoiMarkers() {
    savedPoiGroup.clear()
  }

  function installSavedPoiMarkers() {
    clearSavedPoiMarkers()
    if (!props.state.showPois) return
    for (const poi of savedPoisStore.pois.value) {
      if (savedPoisStore.show[poi.category] === false) continue
      savedPoiGroup.add(buildSavedPoiMarkerEl(poi), [poi.lng, poi.lat], { anchor: 'bottom' })
    }
  }

  function buildSavedPoiMarkerEl(poi: SavedPoi) {
    const el = document.createElement('div')
    const cat = POI_CATEGORIES.find((c) => c.key === poi.category)
    const icon = cat?.icon ?? 'fa-location-dot'
    el.className = 'place-marker place-marker--saved'
    el.style.color = cat?.color ?? '#6b7280'
    el.title = poi.name
    el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`
    el.addEventListener('click', (ev) => { ev.stopPropagation(); showSavedPoiPopup(poi) })
    el.addEventListener('mousedown', (ev) => ev.stopPropagation())
    el.addEventListener('mouseenter', () => { ctx.overClimbMarker = true; hideHoverMarker() })
    el.addEventListener('mouseleave', () => { ctx.overClimbMarker = false })
    return el
  }

  function closeSavedPoiPopup() {
    if (ctx.savedPoiPopup) { ctx.savedPoiPopup.remove(); ctx.savedPoiPopup = null }
  }

  // Popup d'un POI sauvegardé : renommer / supprimer (hors lecture seule) en plus des
  // liens Google Maps / Street View (mêmes que les POI Overpass).
  function showSavedPoiPopup(poi: SavedPoi) {
    if (!ctx._maplibregl || !ctx.mapInstance) return
    closeSavedPoiPopup()
    const OFFSET = 0.00008
    const mapsUrl = googleMapsUrl(poi.lat + OFFSET, poi.lng + OFFSET)
    // Caméra Street View orientée depuis le tracé vers le POI (s'il y a un tracé chargé).
    const svUrl = streetViewUrl(poi.lat, poi.lng, bearingFromRoute(routeStore.geometry.value, poi.lng, poi.lat))
    const wrap = document.createElement('div')
    wrap.className = 'place-popup'
    const editActions = routeStore.readOnly.value ? '' : `
      <button type="button" class="place-popup-link place-popup-link--rename">
        <i class="fa-solid fa-pen" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.rename_poi'))}</span>
      </button>
      <button type="button" class="place-popup-link place-popup-link--delete">
        <i class="fa-solid fa-trash" aria-hidden="true"></i>
        <span>${escapeHtml(t('routes.delete_poi'))}</span>
      </button>`
    wrap.innerHTML = `
      ${popupHeaderHtml(poi.name)}
      ${editActions}
      ${popupMapLinksHtml(mapsUrl, svUrl)}`
    ctx.savedPoiPopup = new ctx._maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
      .setLngLat([poi.lng, poi.lat])
      .setDOMContent(wrap)
      .addTo(ctx.mapInstance)
    wrap.querySelector('.place-popup-close')?.addEventListener('click', closeSavedPoiPopup)
    wrap.querySelector('.place-popup-link--rename')?.addEventListener('click', async () => {
      const name = window.prompt(t('routes.poi_name'), poi.name)?.trim()
      closeSavedPoiPopup()
      if (name) { await savedPoisStore.update(poi.id, { name }); installSavedPoiMarkers() }
    })
    wrap.querySelector('.place-popup-link--delete')?.addEventListener('click', async () => {
      closeSavedPoiPopup()
      await savedPoisStore.remove(poi.id)
      installSavedPoiMarkers()
    })
  }

  // Ouvre le dialogue de création (nom + catégorie) au point cliqué en mode « poser ».
  function openPoiDialog(lng: number, lat: number) {
    poiDialog.value = { lng, lat, name: '', category: POI_CATEGORIES[0].key }
  }

  // Enregistre le POI saisi dans le dialogue. Nom vide → libellé de la catégorie.
  async function savePoiFromDialog() {
    const d = poiDialog.value
    if (!d) return
    const cat = POI_CATEGORIES.find((c) => c.key === d.category) ?? POI_CATEGORIES[0]
    const name = d.name.trim() || t(`profile.poi.${cat.labelKey}`)
    poiDialog.value = null
    const poi = await savedPoisStore.add({ name, category: cat.key, lng: d.lng, lat: d.lat, source: 'custom' })
    if (poi) installSavedPoiMarkers()
  }

  // Épingle un POI Overpass découvert : le sauvegarde dans la table `pois`.
  async function savePlaceAsPoi(place: Place) {
    const cat = categoryForType(place.type)
    if (!cat) return
    const poi = await savedPoisStore.add({ name: place.name, category: cat.key, lng: place.lng, lat: place.lat, source: 'overpass' })
    if (poi) installSavedPoiMarkers()
  }

  return { clearSavedPoiMarkers, installSavedPoiMarkers, closeSavedPoiPopup, openPoiDialog, savePoiFromDialog, savePlaceAsPoi }
}
