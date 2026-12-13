// Street View : construction du lien.
//
// Chaque tooltip de l'app (POI de la carte, point d'ancrage, repère, coordonnée quelconque)
// propose un lien Street View, toujours actif. Il n'y a plus de sonde de disponibilité :
// le service d'imagerie de Google qu'elle interrogeait est hors ligne (réponse
// « decommissioned »), elle répondait donc toujours « disponible » en coûtant une requête.

// Construit l'URL Google Maps Street View d'un point. Quand `heading` est fourni (cap en
// degrés, 0 = nord), le panorama est orienté dans cette direction — typiquement le cap
// depuis le tracé vers un POI, pour regarder le POI plutôt que la route. Utilise l'API
// Google Maps URLs (action `pano`), qui « snappe » au panorama le plus proche du `viewpoint`
// et, contrairement au format `cbll`, honore l'orientation de la caméra.
export function streetViewUrl(lat: number, lng: number, heading?: number): string {
  const base = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}`
  if (heading == null || Number.isNaN(heading)) return base
  const h = ((Math.round(heading) % 360) + 360) % 360
  return `${base}&heading=${h}`
}
