// Ne garde sur la carte que les marqueurs utiles à la vue.
//
// Un marqueur MapLibre est un élément HTML composé à part par le navigateur. Sur un long
// tracé (700 km : ~1000 virages et ~1200 POI), les poser tous faisait planter le GPU du
// téléphone (VK_ERROR_DEVICE_LOST) et fermait l'appli compagnon. Les marqueurs restent tous
// construits — leurs éléments portent classes, échelle et filtres — mais seuls ceux retenus
// ici sont attachés à la carte.

export interface CullCandidate {
  lng: number
  lat: number
  /** Masqué par un filtre : ne doit pas consommer une place. */
  hidden?: boolean
  /** Toujours posé, même hors vue (prochain virage). */
  pinned?: boolean
}

export interface CullBounds { west: number; south: number; east: number; north: number }

/** Marge autour de la vue, en fraction de sa taille : un petit déplacement ne découvre pas de trou. */
const VIEW_MARGIN = 0.2

/**
 * Index des marqueurs à poser. Au-delà de `max` dans la vue, on en prend un sur N dans
 * l'ordre de la liste (celui du tracé pour les virages) : la vue d'ensemble reste répartie
 * sur tout le parcours au lieu de se tasser au centre.
 */
export function selectMarkers(candidates: CullCandidate[], bounds: CullBounds, max: number): Set<number> {
  const dx = (bounds.east - bounds.west) * VIEW_MARGIN
  const dy = (bounds.north - bounds.south) * VIEW_MARGIN
  const kept = new Set<number>()
  const inView: number[] = []
  candidates.forEach((c, i) => {
    if (c.hidden) return
    if (c.pinned) kept.add(i)
    else if (c.lng >= bounds.west - dx && c.lng <= bounds.east + dx
      && c.lat >= bounds.south - dy && c.lat <= bounds.north + dy) inView.push(i)
  })
  const room = Math.max(0, max - kept.size)
  if (inView.length <= room) inView.forEach((i) => kept.add(i))
  else for (let k = 0; k < room; k++) kept.add(inView[Math.floor(k * inView.length / room)])
  return kept
}

export interface MarkerCullerDeps {
  getMap: () => any
  getMarkers: () => any[]
  max: number
  isHidden?: (marker: any, index: number) => boolean
  isPinned?: (marker: any, index: number) => boolean
}

/** Intervalle mini entre deux tris pendant que la caméra suit le cycliste. */
const THROTTLE_MS = 250

export function createMarkerCuller(deps: MarkerCullerDeps): { refresh(): void } {
  let listening: any = null
  let attached = new Set<any>()
  let last = 0

  function refresh() {
    const map = deps.getMap()
    if (!map) return
    if (listening !== map) {
      listening = map
      map.on('move', () => { if (Date.now() - last >= THROTTLE_MS) refresh() })
      map.on('moveend', refresh)
    }
    last = Date.now()
    const markers = deps.getMarkers()
    const b = map.getBounds()
    const kept = selectMarkers(
      markers.map((m, i) => {
        const { lng, lat } = m.getLngLat()
        return { lng, lat, hidden: deps.isHidden?.(m, i), pinned: deps.isPinned?.(m, i) }
      }),
      { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
      deps.max,
    )
    const next = new Set<any>()
    markers.forEach((m, i) => {
      if (!kept.has(i)) return
      next.add(m)
      if (!attached.has(m)) m.addTo(map)
    })
    // Les marqueurs détruits entre deux tris ont déjà été retirés : remove() est sans effet.
    for (const m of attached) if (!next.has(m)) m.remove()
    attached = next
  }

  return { refresh }
}
