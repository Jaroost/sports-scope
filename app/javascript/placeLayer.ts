import type { Place } from './stores/placesStore'
import { categoryForType, POI_CATEGORIES, type PoiCategory } from './poiCategories'

// Lieux trouvés le long du tracé, dessinés par la carte elle-même (couche `symbol`) et non
// en marqueurs HTML : MapLibre repositionne chaque marqueur HTML à chaque image, ce qui
// faisait ramer la carte dès quelques centaines de lieux. Même aspect que `.place-marker`
// (styles/placePopup.css), recopié ici sur un canvas.

const SOURCE = 'builder-places'
const LAYER = 'builder-places-layer'
// Survol et popup ouvert : une seconde couche, filtrée sur les lieux concernés.
const ACTIVE_LAYER = 'builder-places-active'

const PIXEL_RATIO = 2
const SHADOW_PAD = 8 // place laissée à l'ombre autour de la pastille (px CSS)

export function placeKey(lng: number, lat: number): string {
  return `${lng.toFixed(6)},${lat.toFixed(6)}`
}

function imageId(cat: PoiCategory, active: boolean) {
  return `poi-${cat.key}${active ? '-active' : ''}`
}

/** Caractère et police d'une icône FontAwesome, lus dans la feuille de style chargée. */
function iconGlyph(icon: string): { char: string; family: string } {
  const probe = document.createElement('i')
  probe.className = `fa-solid ${icon}`
  document.body.appendChild(probe)
  const style = getComputedStyle(probe, '::before')
  const glyph = { char: /"(.*?)"/.exec(style.content)?.[1] ?? '', family: style.fontFamily }
  probe.remove()
  return glyph
}

function markerImage(cat: PoiCategory, active: boolean, small: boolean): ImageData {
  const size = small ? 32 : 26
  const side = size + SHADOW_PAD * 2
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = side * PIXEL_RATIO
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.scale(PIXEL_RATIO, PIXEL_RATIO)
  const c = side / 2
  const background = getComputedStyle(document.body).getPropertyValue('--bs-body-bg').trim() || '#ffffff'

  ctx.beginPath()
  ctx.arc(c, c, size / 2 - 1, 0, Math.PI * 2)
  ctx.shadowColor = active ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.4)'
  ctx.shadowBlur = (active ? 10 : 6) * PIXEL_RATIO
  ctx.shadowOffsetY = (active ? 5 : 3) * PIXEL_RATIO
  ctx.fillStyle = active ? cat.color : background
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.lineWidth = 2
  ctx.strokeStyle = cat.color
  ctx.stroke()

  const { char, family } = iconGlyph(cat.icon)
  ctx.fillStyle = active ? '#ffffff' : cat.color
  ctx.font = `900 ${small ? 15 : 12.5}px ${family}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(char, c, c)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

export function createPlaceLayer(getMap: () => any) {
  let places = new Map<string, Place>()
  let hovered: string | null = null
  let selected: string | null = null
  let hidden = false
  let fontReady = false

  function installImages() {
    const map = getMap()
    const small = window.matchMedia('(max-width: 767px)').matches
    for (const cat of POI_CATEGORIES) {
      if (!cat.point) continue
      for (const active of [false, true]) {
        const id = imageId(cat, active)
        const image = markerImage(cat, active, small)
        if (map.hasImage(id)) map.updateImage(id, image)
        else map.addImage(id, image, { pixelRatio: PIXEL_RATIO })
      }
    }
  }

  function activeFilter() {
    return ['in', ['get', 'key'], ['literal', [hovered, selected].filter((k) => k != null)]]
  }

  function updateActive() {
    const map = getMap()
    if (map?.getLayer(ACTIVE_LAYER)) map.setFilter(ACTIVE_LAYER, activeFilter())
  }

  function addLayers() {
    const map = getMap()
    installImages()
    map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
    const layout = (image: any) => ({
      'icon-image': image,
      'icon-anchor': 'bottom',
      // L'ancre tombe au bas de la pastille, pas au bas de la marge réservée à l'ombre.
      'icon-offset': [0, SHADOW_PAD],
      // Même réduction au dézoom que les marqueurs HTML (cf. applyMarkerScale).
      'icon-size': ['interpolate', ['linear'], ['zoom'], 8.15, 0.35, 14, 1],
      'icon-allow-overlap': true,
      'icon-ignore-placement': true,
      visibility: hidden ? 'none' : 'visible',
    })
    map.addLayer({ id: LAYER, type: 'symbol', source: SOURCE, layout: layout(['get', 'icon']) })
    map.addLayer({ id: ACTIVE_LAYER, type: 'symbol', source: SOURCE, filter: activeFilter(), layout: layout(['get', 'activeIcon']) })
    // La police d'icônes peut arriver après la carte : on redessine alors les pastilles.
    if (!fontReady) {
      const { family } = iconGlyph(POI_CATEGORIES[0].icon)
      void document.fonts.load(`900 12px ${family}`).then(() => {
        fontReady = true
        if (getMap()?.getSource(SOURCE)) installImages()
      })
    }
  }

  /** Remplace les lieux affichés ; réinstalle la couche après un changement de fond. */
  function setPlaces(list: Place[]) {
    const map = getMap()
    places = new Map()
    const features: any[] = []
    for (const place of list) {
      const cat = categoryForType(place.type)
      if (!cat || !cat.point) continue
      const key = placeKey(place.markerLng, place.markerLat)
      if (places.has(key)) continue // même lieu à un passage suivant : une seule pastille
      places.set(key, place)
      features.push({
        type: 'Feature',
        properties: { key, icon: imageId(cat, false), activeIcon: imageId(cat, true) },
        geometry: { type: 'Point', coordinates: [place.markerLng, place.markerLat] },
      })
    }
    // Avant que la carte ait ses couches (ou pendant un changement de fond), rien à faire :
    // le créateur rappelle cette fonction une fois le style chargé.
    if (!map?.getSource('builder-route')) return
    if (!map.getSource(SOURCE)) addLayers()
    map.getSource(SOURCE).setData({ type: 'FeatureCollection', features })
  }

  /** Lieu dessiné sous ce point de l'écran, ou null. */
  function placeAt(point: { x: number; y: number }): Place | null {
    const map = getMap()
    if (!map?.getLayer(LAYER)) return null
    const feature = map.queryRenderedFeatures([point.x, point.y], { layers: [LAYER] })[0]
    return feature ? places.get(feature.properties.key) ?? null : null
  }

  return {
    setPlaces,
    placeAt,
    setHovered(key: string | null) { if (key !== hovered) { hovered = key; updateActive() } },
    setSelected(key: string | null) { if (key !== selected) { selected = key; updateActive() } },
    /** Masque les lieux le temps d'un export image. */
    setHidden(on: boolean) {
      hidden = on
      for (const id of [LAYER, ACTIVE_LAYER]) {
        if (getMap()?.getLayer(id)) getMap().setLayoutProperty(id, 'visibility', on ? 'none' : 'visible')
      }
    },
    /** Redessine les pastilles (changement de thème clair / sombre). */
    refreshImages() { if (getMap()?.getSource(SOURCE)) installImages() },
  }
}
