import { t } from './i18n'
import { escapeHtml } from './html'
import './styles/placePopup.css'

export { escapeHtml }

// Briques communes des tooltips de carte (« popups de lieu »).
//
// Toutes les cartes de l'app ouvrent le même genre de tooltip — un titre, une croix de
// fermeture, puis une pile d'actions et de liens externes — dans le créateur d'itinéraire,
// la navigation et la tooltip « point quelconque ». Le balisage était recopié à chaque fois,
// avec des écarts qui n'avaient aucune raison d'être : libellé de fermeture parfois en dur
// (« Fermer ») au lieu de la traduction, titre tantôt échappé tantôt non, quatre copies de
// `escapeHtml`. Les classes CSS (`.place-popup*`, `.place-marker*`) sont le pendant
// visuel de ce contrat : elles vivent dans `styles/placePopup.css`, importé ici même —
// qui produit le balisage embarque son style. Elles étaient auparavant recopiées dans les
// blocs `<style>` de RouteBuilderMap.vue et RouteNavigation.vue, chaque composant
// dépendant en pratique de la copie de l'autre.

/** Lien Google Maps centré sur un point (fiche du lieu, pas un itinéraire). */
export function googleMapsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps?q=${lat},${lng}`
}

// Zoom d'ouverture d'OpenStreetMap : assez près pour voir les attributs d'un chemin
// (nom, surface, accès), sans dépendre du zoom de notre propre carte — on vient
// regarder un point précis, pas retrouver le cadrage qu'on avait.
const OSM_ZOOM = 17

// Carte nationale swisstopo en fond personnalisé d'iD : sous les arbres, l'orthophoto ne
// montre pas le chemin à retracer, la carte si.
const SWISS_MAP_TILES = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{zoom}/{x}/{y}.jpeg'

/** Éditeur OSM en ligne (iD) centré sur le point, carte nationale swisstopo en fond en Suisse
 *  (rectangle approximatif ; ailleurs, le fond par défaut d'iD). */
export function osmEditUrl(lat: number, lng: number): string {
  const swiss = lat > 45.8 && lat < 47.85 && lng > 5.9 && lng < 10.55
  const background = swiss ? `&background=${encodeURIComponent(`custom:${SWISS_MAP_TILES}`)}` : ''
  return `https://www.openstreetmap.org/edit?editor=id#map=18/${lat.toFixed(5)}/${lng.toFixed(5)}${background}`
}

/** Lien OpenStreetMap : `mlat/mlon` pose le marqueur, le fragment cadre la vue — sans lui,
 *  OSM ouvrirait sur la dernière position mémorisée du visiteur. */
export function osmUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lng.toFixed(6)}#map=${OSM_ZOOM}/${lat.toFixed(5)}/${lng.toFixed(5)}`
}

// En-tête : le nom du lieu et la croix de fermeture. Le titre est échappé ici — l'appelant
// passe du texte, jamais du balisage.
export function popupHeaderHtml(title: string): string {
  return `
    <div class="place-popup-header">
      <span class="place-popup-name">${escapeHtml(title)}</span>
      <button type="button" class="place-popup-close" aria-label="${escapeHtml(t('routes.close'))}">×</button>
    </div>`
}

export interface PopupLink {
  href: string
  /** Classes FontAwesome de l'icône (ex. « fa-solid fa-street-view »). */
  icon: string
  label: string
  /** Classe supplémentaire, pour cibler le lien ensuite (ex. « place-popup-link--streetview »). */
  className?: string
}

/** Lien externe d'une tooltip : ouvre un nouvel onglet, sans fuite de référent. */
export function popupLinkHtml({ href, icon, label, className }: PopupLink): string {
  const extra = className ? ` ${className}` : ''
  return `
    <a class="place-popup-link${extra}" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">
      <i class="${icon}" aria-hidden="true"></i>
      <span>${escapeHtml(label)}</span>
    </a>`
}

export interface PopupAction {
  /** Classe de ciblage du bouton (ex. « place-popup-link--add-route »). */
  className: string
  icon: string
  label: string
}

/** Bouton d'action d'une tooltip (ajouter au tracé, sauvegarder, supprimer…). */
export function popupActionHtml({ className, icon, label }: PopupAction): string {
  return `
    <button type="button" class="place-popup-link ${className}">
      <i class="${icon}" aria-hidden="true"></i>
      <span>${escapeHtml(label)}</span>
    </button>`
}

// Les deux liens externes que TOUTE tooltip de lieu propose : la fiche Google Maps et le
// panorama Street View. Les URL sont passées telles quelles — les appelants les composent
// différemment (décalage de la fiche pour ne pas masquer un POI, orientation de la caméra
// Street View selon le tracé). Le lien Street View porte sa classe de ciblage, car il est
// grisé après coup selon la disponibilité (cf. probeStreetViewLink).
export function popupMapLinksHtml(mapsUrl: string, svUrl: string): string {
  return (
    popupLinkHtml({ href: mapsUrl, icon: 'fa-brands fa-google', label: 'Google Maps' }) +
    popupLinkHtml({
      href: svUrl,
      icon: 'fa-solid fa-street-view',
      label: t('routes.street_view'),
      className: 'place-popup-link--streetview',
    })
  )
}

// Ligne horaires d'ouverture, quand le POI en porte un. Le texte est la syntaxe OSM brute
// (ex. « Mo-Fr 06:30-18:30; Sa 06:30-12:00 ») : pas de parseur ici, un POI sans cette clé
// n'affiche simplement pas la ligne — absent veut dire « inconnu », jamais « fermé ».
export function popupOpeningHoursHtml(openingHours: string): string {
  return `
    <div class="place-popup-hours">
      <i class="fa-regular fa-clock" aria-hidden="true"></i>
      <span>${escapeHtml(openingHours)}</span>
    </div>`
}

// Ligne « Lat / Lng » copiables. Le clic est câblé par l'appelant (cf. `.place-popup-link--copy`
// et l'attribut `data-coord`), qui gère l'accusé de copie.
export function popupCoordsRowHtml(lat: number, lng: number): string {
  const cell = (value: string, label: string, title: string) => `
      <button type="button" class="place-popup-link place-popup-link--copy" data-coord="${value}" title="${escapeHtml(title)}">
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        <span>${label}&nbsp;${value}</span>
      </button>`
  return `
    <div class="place-popup-coords-row">
      ${cell(lat.toFixed(6), 'Lat', t('routes.copy_latitude'))}
      ${cell(lng.toFixed(6), 'Lng', t('routes.copy_longitude'))}
    </div>`
}
