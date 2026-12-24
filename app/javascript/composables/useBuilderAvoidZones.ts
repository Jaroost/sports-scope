import { watch } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { placesStore } from '../stores/placesStore'
import { type Place } from '../stores/placesStore'
import { categoryForType } from '../poiCategories'
import { bearingAlongRoute } from '../routeHelpers'
import { streetViewUrl } from '../streetView'
import { avoidZones, avoidAvailable, loadAvoidZones, saveAvoidZones, newAvoidZone, zoneAt, circleRing } from '../avoidZones'
import { googleMapsUrl, osmUrl, popupHeaderHtml } from '../placePopup'

// Zones à éviter sur la carte, et les bulles qui les proposent.
interface Ctx {
  closeCoordPopup: () => any
  emit: any
  mapInstance: any
  _maplibregl: any
  closeRoutePointPopup: () => any
  routePointPopup: any
  copyCoords: any
  clearPlaceMarkers: () => any
  props: any
  placeGroup: any
  placeMarkerEls: any
  placeMarkerKey: (lng: number, lat: number) => any
  overClimbMarker: any
  hideHoverMarker: () => any
}

export function useBuilderAvoidZones(ctx: Ctx) {
  const { closeCoordPopup, emit, closeRoutePointPopup, copyCoords, clearPlaceMarkers, props, placeGroup, placeMarkerEls, placeMarkerKey, hideHoverMarker } = ctx

  // ─── Zones à éviter ───────────────────────────────────────────────────────────

  function avoidAction(lng: number, lat: number) {
    if (routeStore.readOnly.value || !avoidAvailable.value) return undefined
    const zone = zoneAt(avoidZones.value, lng, lat)
    return {
      icon: zone ? 'fa-solid fa-circle-check' : 'fa-solid fa-ban',
      label: t(zone ? 'routes.avoid.remove_here' : 'routes.avoid.add_here'),
      run: async () => {
        closeCoordPopup()
        const next = zone
          ? avoidZones.value.filter((z) => z.id !== zone.id)
          : [...avoidZones.value, newAvoidZone(lng, lat)]
        if (await saveAvoidZones(next)) emit('waypoints-changed')
        else routeStore.error.value = t('routes.avoid.save_error')
      },
    }
  }

  function updateAvoidLayer() {
    const src = ctx.mapInstance?.getSource('builder-avoid')
    if (!src) return
    // Le destinataire d'un lien partagé n'a que faire de ses propres zones sur ce tracé.
    const zones = routeStore.shareLocked.value ? [] : avoidZones.value
    src.setData({
      type: 'FeatureCollection',
      features: zones.map((z) => ({
        type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(z.lng, z.lat, z.radius_m)] },
      })),
    })
  }
  watch(avoidZones, () => updateAvoidLayer())
  loadAvoidZones()

  // Popup informatif pour un point quelconque du tracé (lecture seule). Reprend le
  // même contenu que la tooltip d'un point d'itinéraire — coordonnées copiables,
  // Google Maps, Street View, Komoot — mais ancré sur le point cliqué du tracé.
  function showRoutePointPopup(lng: number, lat: number) {
    if (!ctx._maplibregl || !ctx.mapInstance) return
    closeRoutePointPopup()
    const komootUrl = `https://www.komoot.com/plan/@${lat},${lng},13z?sport=touringbicycle&p[0][loc]=${lat},${lng}`
    // Caméra Street View orientée dans le sens de parcours du tracé à cet endroit.
    const svUrl = streetViewUrl(lat, lng, bearingAlongRoute(routeStore.geometry.value, lng, lat))
    const wrap = document.createElement('div')
    wrap.className = 'place-popup'
    wrap.innerHTML = `
      ${popupHeaderHtml(t('routes.route_point'))}
      <div class="wp-tooltip-coords-row">
        <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${lat.toFixed(6)}" title="${t('routes.copy_latitude')}">
          <i class="fa-regular fa-copy" aria-hidden="true"></i>
          <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lat</span>${lat.toFixed(6)}</span>
        </button>
        <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${lng.toFixed(6)}" title="${t('routes.copy_longitude')}">
          <i class="fa-regular fa-copy" aria-hidden="true"></i>
          <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lng</span>${lng.toFixed(6)}</span>
        </button>
      </div>
      <a class="wp-tooltip-action" href="${googleMapsUrl(lat, lng)}" target="_blank" rel="noopener noreferrer">
        <i class="fa-brands fa-google" aria-hidden="true"></i>
        <span>Google Maps</span>
      </a>
      <a class="wp-tooltip-action wp-tooltip-action--streetview" href="${svUrl}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-street-view" aria-hidden="true"></i>
        <span>${t('routes.street_view')}</span>
      </a>
      <a class="wp-tooltip-action" href="${osmUrl(lat, lng)}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-map" aria-hidden="true"></i>
        <span>OpenStreetMap</span>
      </a>
      <a class="wp-tooltip-action wp-tooltip-action--komoot" href="${komootUrl}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-person-biking" aria-hidden="true"></i>
        <span>Komoot</span>
      </a>`
    // closeOnClick désactivé : la fermeture sur clic carte est gérée dans le handler
    // de clic, pour qu'un clic ne fasse que fermer la tooltip (cf. handler lecture seule).
    ctx.routePointPopup = new ctx._maplibregl.Popup({ offset: 18, closeButton: false, closeOnClick: false, className: 'place-popup-container' })
      .setLngLat([lng, lat])
      .setDOMContent(wrap)
      .addTo(ctx.mapInstance)
    wrap.querySelector('.place-popup-close')?.addEventListener('click', closeRoutePointPopup)
    wrap.querySelectorAll('.wp-tooltip-action--copy').forEach((btn) => {
      btn.addEventListener('click', (ev: any) => {
        ev.stopPropagation(); ev.preventDefault()
        const el = ev.currentTarget as HTMLElement
        copyCoords(el, el.dataset.coord || '')
      })
    })
  }

  // Rend une icône persistante et cliquable pour chaque POI ponctuel filtré (eau,
  // boulangeries, cimetières…). Réutilise le pattern des marqueurs de cols
  // (observateur de scale au zoom). Les localités n'ont pas de marqueur (liste seule).
  function installPlaceMarkers() {
    clearPlaceMarkers()
    if (!props.state.showPois) return
    for (const place of placesStore.filteredPlaces.value) {
      const cat = categoryForType(place.type)
      if (!cat || !cat.point) continue
      const el = buildPlaceMarkerEl(place)
      placeGroup.add(el, [place.markerLng, place.markerLat], { anchor: 'bottom' })
      placeMarkerEls.set(placeMarkerKey(place.markerLng, place.markerLat), el)
    }
  }

  function buildPlaceMarkerEl(place: Place) {
    const el = document.createElement('div')
    const cat = categoryForType(place.type)
    const icon = cat?.icon ?? 'fa-location-dot'
    el.className = 'place-marker'
    // Couleur pilotée par le registre (currentColor → bordure et remplissage au survol).
    el.style.color = cat?.color ?? '#6b7280'
    el.title = place.name
    el.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>`
    el.addEventListener('click', (ev) => {
      ev.stopPropagation()
      emit('select-place', place)
    })
    el.addEventListener('mousedown', (ev) => ev.stopPropagation())
    el.addEventListener('mouseenter', () => { ctx.overClimbMarker = true; hideHoverMarker(); emit('hover-place', place) })
    el.addEventListener('mouseleave', () => { ctx.overClimbMarker = false; emit('hover-place', null) })
    return el
  }

  return { avoidAction, updateAvoidLayer, showRoutePointPopup, installPlaceMarkers }
}
