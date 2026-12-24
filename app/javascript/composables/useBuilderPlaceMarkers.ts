import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { type Place } from '../stores/placesStore'
import { categoryForType } from '../poiCategories'
import { bearingFromRoute, bearingAlongRoute } from '../routeHelpers'
import { streetViewUrl } from '../streetView'
import { buildCoordPopupContent } from '../mapCoordPopup'
import { escapeHtml, googleMapsUrl, popupHeaderHtml, popupMapLinksHtml, popupOpeningHoursHtml } from '../placePopup'

// Marqueurs et bulles des lieux trouvés le long du tracé.
interface Ctx {
  placePopup: any
  selectedPlaceEl: HTMLElement | null
  placeGroup: any
  placeMarkerEls: any
  hoveredPlaceEl: HTMLElement | null
  _maplibregl: any
  mapInstance: any
  insertWaypointSmart: (lng: number, lat: number) => any
  savePlaceAsPoi: any
  routePointPopup: any
  coordPopup: any
  nearestGeomIndexAt: (point: { x: number; y: number }) => any
  avoidAction: any
}

export function useBuilderPlaceMarkers(ctx: Ctx) {
  const { placeGroup, placeMarkerEls, insertWaypointSmart, savePlaceAsPoi, nearestGeomIndexAt, avoidAction } = ctx

  // ─── Place markers (cimetières / boulangeries) ─────────────────────────────────

  function placeMarkerKey(lng: number, lat: number) { return `${lng.toFixed(6)},${lat.toFixed(6)}` }

  // Ferme le popup de POI et retire le surlignage « actif » de son marqueur. Point
  // d'entrée unique pour toute fermeture (bouton, clic carte, ouverture d'un autre POI).
  function closePlacePopup() {
    if (ctx.placePopup) { ctx.placePopup.remove(); ctx.placePopup = null }
    if (ctx.selectedPlaceEl) { ctx.selectedPlaceEl.classList.remove('place-marker--active'); ctx.selectedPlaceEl = null }
  }

  function clearPlaceMarkers() {
    placeGroup.clear()
    placeMarkerEls.clear(); ctx.hoveredPlaceEl = null
    closePlacePopup()
  }

  // Popup proposant d'ouvrir le lieu sur Google Maps et en Street View, comme les
  // points de l'itinéraire (même format d'URL `maps?q=lat,lng`). Le lien Street
  // View est grisé quand aucune imagerie n'est disponible à proximité.
  function showPlacePopup(place: Place) {
    if (!ctx._maplibregl || !ctx.mapInstance) return
    closePlacePopup()
    // Décalage de ~15 m : centrée pile sur le lieu, l'épingle rouge de Google masque
    // le POI. On vise juste à côté pour le laisser visible/cliquable.
    const OFFSET = 0.00008
    const mapsUrl = googleMapsUrl(place.lat + OFFSET, place.lng + OFFSET)
    // Caméra Street View orientée depuis le tracé vers le POI (s'il y a un tracé chargé).
    const svUrl = streetViewUrl(place.lat, place.lng, bearingFromRoute(routeStore.geometry.value, place.lng, place.lat))
    const wrap = document.createElement('div')
    wrap.className = 'place-popup'
    // En édition, on propose d'insérer le POI dans le tracé (au plus proche). En lecture
    // seule, le popup reste informatif (Google Maps / Street View seulement).
    const addAction = routeStore.readOnly.value
      ? ''
      : `<button type="button" class="place-popup-link place-popup-link--add-route">
          <i class="fa-solid fa-circle-plus" aria-hidden="true"></i>
          <span>${escapeHtml(t('routes.add_to_route'))}</span>
        </button>`
    // « Sauvegarder ce POI » : épingle le POI Overpass dans la table `pois` (hors
    // lecture seule, et seulement si sa catégorie est reconnue).
    const saveAction = routeStore.readOnly.value || !categoryForType(place.type)
      ? ''
      : `<button type="button" class="place-popup-link place-popup-link--save-poi">
          <i class="fa-solid fa-bookmark" aria-hidden="true"></i>
          <span>${escapeHtml(t('routes.save_poi'))}</span>
        </button>`
    const hoursRow = place.openingHours ? popupOpeningHoursHtml(place.openingHours) : ''
    wrap.innerHTML = `
      ${popupHeaderHtml(place.name)}
      ${hoursRow}
      ${addAction}
      ${saveAction}
      ${popupMapLinksHtml(mapsUrl, svUrl)}`
    // closeOnClick désactivé : la fermeture sur clic carte est gérée dans le handler
    // de clic de la carte, pour que ce clic ne fasse que fermer sans ajouter de point.
    ctx.placePopup = new ctx._maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
      .setLngLat([place.markerLng, place.markerLat])
      .setDOMContent(wrap)
      .addTo(ctx.mapInstance)
    // Remplit le marqueur du POI tant que son popup est ouvert (même rendu que le survol).
    ctx.selectedPlaceEl = placeMarkerEls.get(placeMarkerKey(place.markerLng, place.markerLat)) ?? null
    if (ctx.selectedPlaceEl) ctx.selectedPlaceEl.classList.add('place-marker--active')
    wrap.querySelector('.place-popup-close')?.addEventListener('click', closePlacePopup)
    wrap.querySelector('.place-popup-link--add-route')?.addEventListener('click', () => {
      insertWaypointSmart(place.lng, place.lat)
      closePlacePopup()
    })
    wrap.querySelector('.place-popup-link--save-poi')?.addEventListener('click', () => {
      void savePlaceAsPoi(place)
      closePlacePopup()
    })
  }

  function closeRoutePointPopup() {
    if (ctx.routePointPopup) { ctx.routePointPopup.remove(); ctx.routePointPopup = null }
  }

  function closeCoordPopup() {
    if (ctx.coordPopup) { ctx.coordPopup.remove(); ctx.coordPopup = null }
  }

  // Tooltip d'un point quelconque de la carte (clic droit / appui long). Lecture seule :
  // n'ajoute jamais de point au tracé, propose juste les coordonnées et les liens carto.
  function showCoordPopup(lng: number, lat: number, point?: { x: number; y: number }) {
    if (!ctx._maplibregl || !ctx.mapInstance) return
    closeCoordPopup()
    // En édition, le popup propose d'insérer ce point dans le tracé (au plus proche).
    // En lecture seule, pas d'action d'ajout : tooltip purement informative.
    const onAdd = routeStore.readOnly.value
      ? undefined
      : (plng: number, plat: number) => { insertWaypointSmart(plng, plat); closeCoordPopup() }
    // Si le clic vise le tracé (proximité testée en pixels), oriente Street View dans le
    // sens de parcours ; sinon point quelconque, vue par défaut.
    const onRoute = point != null && nearestGeomIndexAt(point) != null
    const heading = onRoute ? bearingAlongRoute(routeStore.geometry.value, lng, lat) : undefined
    ctx.coordPopup = new ctx._maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
      .setLngLat([lng, lat])
      .setDOMContent(buildCoordPopupContent(lng, lat, closeCoordPopup, onAdd, heading, avoidAction(lng, lat)))
      .addTo(ctx.mapInstance)
  }

  return { placeMarkerKey, closePlacePopup, clearPlaceMarkers, showPlacePopup, closeRoutePointPopup, closeCoordPopup, showCoordPopup }
}
