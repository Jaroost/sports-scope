import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { dayStartsIdx } from '../trip'
import { bearingAlongRoute } from '../routeHelpers'
import { streetViewUrl } from '../streetView'
import { type LngLat } from '../routeHelpers'
import { mergeOverlappingMarkers, MARKER_SCALE_VAR } from '../mapMarkerGroup'
import { googleMapsUrl, osmEditUrl, osmUrl } from '../placePopup'
import { reverseGeocode } from './usePlaceSearch'

// Marqueurs des points d'étape : bulles, amas, glisser et reroutage en direct.
interface Ctx {
  waypointMarkers: any[]
  selectedWpIdx: any
  mapInstance: any
  REDUCED_MOTION: any
  _maplibregl: any
  props: any
  displayHasOffset: any
  waypointGeomIndices: number[]
  recomputeWaypointGeomIndices: () => any
  waypointDisplayPos: (idx: number, w: { lng: number; lat: number }) => LngLat
  suppressNextWpClick: any
  moveWaypoint: (from: number, to: number) => any
  toggleWaypointFree: (idx: number) => any
  toggleWaypointStage: (idx: number) => any
  followSwissPathTo: (idx: number) => Promise<any>
  reverseWaypoints: () => any
  rotateWaypointsToStart: (startIdx: number) => any
  addReturnTo: (idx: number) => any
  removeWaypoint: (idx: number) => any
  emit: any
  suppressNextMapClick: any
}

export function useBuilderWaypointMarkers(ctx: Ctx) {
  const { waypointMarkers, REDUCED_MOTION, props, recomputeWaypointGeomIndices, waypointDisplayPos, moveWaypoint, toggleWaypointFree, toggleWaypointStage, followSwissPathTo, reverseWaypoints, rotateWaypointsToStart, addReturnTo, removeWaypoint, emit } = ctx

  function isLocked(idx: number) {
    return (idx === 0 && routeStore.lockedStart.value) ||
      (idx === routeStore.waypoints.value.length - 1 && routeStore.lockedEnd.value)
  }

  // ─── Waypoint markers ─────────────────────────────────────────────────────────

  function selectWaypoint(idx: number) {
    waypointMarkers.forEach((m, i) => {
      if (!m) return
      const el = m.getElement()
      el.classList.remove('wp-marker--selected')
      el.style.zIndex = i === idx ? '9999' : '1'
    })
    if (ctx.selectedWpIdx === idx) {
      ctx.selectedWpIdx = -1
      waypointMarkers.forEach((m) => { if (m) m.getElement().style.zIndex = '' })
      regroupWaypointMarkers()
      return
    }
    ctx.selectedWpIdx = idx
    if (waypointMarkers[idx]) {
      const el = waypointMarkers[idx].getElement()
      el.classList.add('wp-marker--selected')
      el.style.zIndex = '9999'
      loadAddress(el)
    }
    // Le point sélectionné doit rester visible : il prend la tête de son amas.
    regroupWaypointMarkers()
  }

  function deselectAll() {
    waypointMarkers.forEach((m) => {
      if (!m) return
      m.getElement().classList.remove('wp-marker--selected')
      m.getElement().style.zIndex = ''
    })
    ctx.selectedWpIdx = -1
    regroupWaypointMarkers()
  }

  // Écart écran en deçà duquel deux points sont regroupés. Volontairement la MOITIÉ du
  // diamètre d'un marqueur (.wp-marker fait 28 px, mis à l'échelle par --wp-scale) : on tolère
  // qu'ils se chevauchent à moitié plutôt que d'exiger qu'ils ne se touchent pas. Un seuil
  // deux fois plus petit sépare les points un niveau de zoom entier plus tôt — chaque niveau
  // double les distances à l'écran. Deux disques à demi superposés restent distincts et
  // cliquables ; en deçà, les numéros deviennent illisibles et regrouper reprend son intérêt.
  const CLUSTER_GAP_PX = 13

  // Regroupement à l'écran des points de passage. En dézoomant, plusieurs points tombent sur
  // les mêmes pixels : le marqueur dessiné en dernier masquait alors purement et simplement
  // les autres, sans que rien ne le signale — on croyait voir un point là où il y en avait
  // cinq, et on ne pouvait attraper que celui du dessus. On n'en affiche donc plus qu'un par
  // amas, portant le nombre de points qu'il représente ; les autres réapparaissent en zoomant.
  //
  // Les marqueurs ne sont pas reconstruits (leurs tooltips sont lourdes) : on ne fait
  // qu'ajouter ou retirer une classe et un attribut. Le regroupement ne dépendant que de la
  // caméra, il est recalculé à chaque fin de mouvement.
  // Représentant de chaque marqueur dans son amas (−1 s'il est lui-même affiché), tel que
  // rendu par le dernier regroupWaypointMarkers. Lu au clic pour retrouver les points cachés.
  let waypointMergedInto: number[] = []

  function regroupWaypointMarkers() {
    if (!ctx.mapInstance || !waypointMarkers.length) return
    const scale = parseFloat(ctx.mapInstance.getContainer().style.getPropertyValue(MARKER_SCALE_VAR) || '1')
    const pts = waypointMarkers.map((m) => (m ? ctx.mapInstance.project(m.getLngLat()) : null))
    // Le point sélectionné (tooltip ouverte) est prioritaire : il représente son amas au lieu
    // d'être masqué par un voisin, sinon la tooltip disparaîtrait sous le curseur.
    const { mergedInto, hides } = mergeOverlappingMarkers(pts, CLUSTER_GAP_PX * (scale || 1), ctx.selectedWpIdx)
    waypointMergedInto = mergedInto
    waypointMarkers.forEach((m, i) => {
      if (!m) return
      const el = m.getElement() as HTMLElement
      el.classList.toggle('wp-marker--merged', mergedInto[i] >= 0)
      // Nombre total de points de l'amas (lui compris), pas seulement ceux qu'il cache — un
      // badge « +2 » sur trois points superposés se lisait comme deux points en plus du numéro
      // déjà visible, pas comme la taille de l'amas.
      if (hides[i] > 0) {
        el.dataset.merged = String(hides[i] + 1)
      } else {
        delete el.dataset.merged
        // Un marqueur qui vient de perdre la tête de son amas (zoom, déplacement) garde sinon
        // le dernier chiffre affiché par le défilement (tickClusterCycle) au lieu du sien —
        // deux points fraîchement séparés pouvaient alors afficher le même numéro.
        clusterCyclePos.delete(i)
        const textEl = el.querySelector('.wp-marker-num-text') as HTMLElement | null
        if (textEl) textEl.textContent = String(i + 1)
      }
    })
  }

  // ─── Défilement des numéros d'un amas ──────────────────────────────────────────
  // Le badge dit combien de points l'amas cache, mais pas LESQUELS : on fait défiler en
  // continu le numéro affiché sur le marqueur parmi tous ceux de l'amas, pour qu'on puisse
  // les repérer d'un coup d'œil sans avoir à zoomer. Le clic garde son rôle habituel
  // (zoomer jusqu'à séparation, cf. activateWaypoint) — le défilement est purement passif.
  const CLUSTER_CYCLE_MS = 1400
  let clusterCycleTimer: ReturnType<typeof setInterval> | null = null
  // Rang courant (dans l'amas trié par index) affiché par chaque marqueur représentant un
  // amas — clé : index du marqueur, valeur : rang. Vidée à chaque reconstruction des
  // marqueurs pour ne jamais pointer sur un amas dont la composition a changé entretemps.
  let clusterCyclePos = new Map<number, number>()

  function startClusterCycle() {
    if (clusterCycleTimer !== null || REDUCED_MOTION) return
    clusterCycleTimer = setInterval(tickClusterCycle, CLUSTER_CYCLE_MS)
  }

  function stopClusterCycle() {
    if (clusterCycleTimer === null) return
    clearInterval(clusterCycleTimer)
    clusterCycleTimer = null
  }

  function tickClusterCycle() {
    waypointMarkers.forEach((m, i) => {
      if (!m) return
      const el = m.getElement() as HTMLElement
      if (!el.dataset.merged) return  // pas (ou plus) la tête d'un amas
      const members = clusterMembers(i).sort((a, b) => a - b)
      if (members.length < 2) return
      const pos = ((clusterCyclePos.get(i) ?? members.indexOf(i)) + 1) % members.length
      clusterCyclePos.set(i, pos)
      // On ne fait fondre que le CHIFFRE (span interne) : le disque reste plein en
      // permanence, seul son contenu change — sans quoi le point semblait disparaître à
      // chaque bascule plutôt que simplement changer de numéro.
      const textEl = el.querySelector('.wp-marker-num-text') as HTMLElement | null
      if (!textEl) return
      textEl.classList.add('wp-marker-num-text--fade')
      setTimeout(() => {
        textEl.textContent = String(members[pos] + 1)
        textEl.classList.remove('wp-marker-num-text--fade')
      }, 180)
    })
  }

  // Nombre de niveaux de zoom qu'un clic sur un amas peut franchir d'un coup. Deux points
  // rigoureusement confondus ne se sépareront jamais : mieux vaut avancer par paliers que
  // foncer au zoom maximal pour rien. Un amas qui résiste se re-clique.
  const CLUSTER_ZOOM_STEP = 4

  // Clic (ou tap) sur un point de passage. Sur un marqueur d'amas, ouvrir la tooltip du seul
  // point visible n'aurait guère de sens : on zoome sur l'amas jusqu'à ce que ses points se
  // séparent. Le badge disparaît alors de lui-même et le clic reprend son rôle normal.
  // Indices des points que le marqueur `idx` représente à l'écran, lui compris : un seul
  // élément s'il est isolé, tout son amas s'il en cache d'autres.
  function clusterMembers(idx: number): number[] {
    const n = routeStore.waypoints.value.length
    if (waypointMergedInto.length !== n) return [idx]
    const members = [idx]
    for (let i = 0; i < n; i++) if (waypointMergedInto[i] === idx) members.push(i)
    return members
  }

  function activateWaypoint(idx: number) {
    if (!ctx.mapInstance) return
    // Point déjà ouvert : le clic le referme, comme partout ailleurs. Un amas dont la tooltip
    // est ouverte (on a dézoomé après l'avoir sélectionné) resterait sinon impossible à fermer
    // autrement que par sa croix.
    if (ctx.selectedWpIdx === idx) { selectWaypoint(idx); return }
    const members = clusterMembers(idx)
    if (members.length < 2) { selectWaypoint(idx); return }
    const lls = members.map((i) => waypointMarkers[i].getLngLat())
    const lngs = lls.map((l) => l.lng), lats = lls.map((l) => l.lat)
    // Marge proportionnée à la carte : 80 px de chaque côté n'ont pas de sens sur la vue
    // réduite d'un téléphone.
    const box = ctx.mapInstance.getContainer()
    const pad = Math.max(20, Math.min(80, Math.floor(Math.min(box.clientWidth, box.clientHeight) / 6)))
    ctx.mapInstance.fitBounds(
      [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
      { padding: pad, maxZoom: ctx.mapInstance.getZoom() + CLUSTER_ZOOM_STEP, duration: 500 },
    )
  }

  async function copyCoords(btn: HTMLElement, text: string) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'
      document.body.appendChild(ta); ta.select()
      try { document.execCommand('copy') } catch { /* ignore */ }
      document.body.removeChild(ta)
    }
    const icon = btn.querySelector('i')
    if (icon) {
      icon.classList.replace('fa-regular', 'fa-solid')
      icon.classList.replace('fa-copy', 'fa-check')
      icon.classList.add('wp-tooltip-coords--copied')
      setTimeout(() => {
        icon.classList.replace('fa-check', 'fa-copy')
        icon.classList.replace('fa-solid', 'fa-regular')
        icon.classList.remove('wp-tooltip-coords--copied')
      }, 1200)
    }
  }

  // Sections repliables de la tooltip d'un point (accordéon). L'état ouvert/fermé est
  // mémorisé le temps de la session : les marqueurs sont reconstruits à chaque changement
  // de tracé, sans quoi tout se replierait à la moindre action.
  const wpOpenSections = new Set<string>(['common'])

  function wpTooltipSection(key: string, label: string, bodyHtml: string, open: boolean): string {
    if (!bodyHtml.trim()) return ''
    return `<details class="wp-tooltip-group" data-section="${key}"${open ? ' open' : ''}>
      <summary class="wp-tooltip-group-summary">
        <i class="fa-solid fa-chevron-right wp-tooltip-group-chevron" aria-hidden="true"></i>
        <span>${label}</span>
      </summary>
      <div class="wp-tooltip-group-body">${bodyHtml}</div>
    </details>`
  }

  // Adresse du point, demandée à Nominatim seulement quand on la regarde (point ouvert et
  // section « Autres » dépliée) : les marqueurs sont reconstruits à chaque retouche du tracé.
  const addresses = new Map<string, Promise<string | null>>()

  async function loadAddress(el: HTMLElement) {
    if (!el.classList.contains('wp-marker--selected')) return
    const btn = el.querySelector<HTMLButtonElement>('.wp-tooltip-address')
    const section = btn?.closest('details')
    if (!btn || !section?.open || btn.dataset.coord) return
    const key = btn.dataset.at!
    const [lat, lng] = key.split(',').map(Number)
    let pending = addresses.get(key)
    if (!pending) {
      pending = reverseGeocode(lat, lng)
      addresses.set(key, pending)
    }
    const address = await pending
    // Un échec ne reste pas en mémoire : la prochaine ouverture réessaie.
    if (!address) addresses.delete(key)
    btn.querySelector('span')!.textContent = address ?? t('routes.address_unavailable')
    if (address) { btn.dataset.coord = address; btn.disabled = false }
  }

  function refreshWaypointMarkers() {
    if (!ctx._maplibregl || !ctx.mapInstance) return
    waypointMarkers.forEach((m) => m.remove()); waypointMarkers.length = 0
    clusterCyclePos.clear()
    ctx.selectedWpIdx = -1
    if (!props.state.showWaypoints) return
    // Lecture seule (vue partagée) : on affiche les mêmes marqueurs numérotés et leur
    // tooltip informatif (coordonnées, Google Maps, Street View, Komoot), mais sans les
    // éléments d'édition (déplacement, réordonnancement, inversion, libération, suppression).
    const ro = routeStore.readOnly.value
    // Place chaque marqueur sur la voie de son passage là où le tracé se dédouble
    // (waypointDisplayPos) : il faut pour cela savoir à quel sommet de la géométrie chaque
    // point correspond. Sur le chemin normal (recomputeRoute) les index viennent d'être
    // recalculés ; on ne refait le calcul — une programmation dynamique sur toute la
    // géométrie — que s'ils sont manifestement périmés.
    if (ctx.displayHasOffset && ctx.waypointGeomIndices.length !== routeStore.waypoints.value.length) {
      recomputeWaypointGeomIndices()
    }
    const dayStarts = dayStartsIdx(routeStore.waypoints.value)
    routeStore.waypoints.value.forEach((w, idx) => {
      const el = document.createElement('div')
      el.className = w.free ? 'wp-marker wp-marker--free' : 'wp-marker'
      const locked = isLocked(idx)
      if (locked) el.classList.add('wp-marker--locked')
      const day = routeStore.dayInfo.value ? -1 : dayStarts.indexOf(idx)
      if (day > 0) {
        el.classList.add('wp-marker--stage')
        el.dataset.stage = t('routes.trip.day_short', { day: day + 1 })
      }
      const stageBtn = idx === 0 || routeStore.dayInfo.value ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--stage">
        <i class="fa-solid fa-campground" aria-hidden="true"></i>
        <span>${w.stage ? t('routes.trip.remove_split') : t('routes.trip.split_here')}</span>
      </button>`
      const endsLocked = routeStore.lockedStart.value || routeStore.lockedEnd.value
      const isLast = idx === routeStore.waypoints.value.length - 1
      const isFirst = idx === 0
      const komootNeighbors = [
        idx > 0 ? routeStore.waypoints.value[idx - 1] : null,
        w,
        idx < routeStore.waypoints.value.length - 1 ? routeStore.waypoints.value[idx + 1] : null,
      ].filter(Boolean)
      const komootPoints = komootNeighbors.map((p: any, i) => `p[${i}][loc]=${p.lat},${p.lng}`).join('&')
      const komootUrl = `https://www.komoot.com/plan/@${w.lat},${w.lng},13z?sport=touringbicycle&${komootPoints}`
      // Caméra Street View orientée dans le sens de parcours du tracé à ce waypoint.
      const svUrl = streetViewUrl(w.lat, w.lng, bearingAlongRoute(routeStore.geometry.value, w.lng, w.lat))

      const setStartBtn = isFirst ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--set-start">
        <i class="fa-solid fa-flag-checkered fa-flip-horizontal" aria-hidden="true"></i>
        <span>${t('routes.set_as_start')}</span>
      </button>`
      const setFinishBtn = isLast ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--set-finish">
        <i class="fa-solid fa-flag-checkered" aria-hidden="true"></i>
        <span>${t('routes.set_as_finish')}</span>
      </button>`
      const reverseBtn = `<button type="button" class="wp-tooltip-action wp-tooltip-action--reverse">
        <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
        <span>${t('routes.reverse_route')}</span>
      </button>`
      const returnBtn = isLast || routeStore.lockedEnd.value ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--return">
        <i class="fa-solid fa-right-left" aria-hidden="true"></i>
        <span>${t('routes.return_via_same_route')}</span>
      </button>`
      const freeBtn = `<button type="button" class="wp-tooltip-action wp-tooltip-action--free">
        <i class="fa-solid fa-bezier-curve" aria-hidden="true"></i>
        <span>${w.free ? t('routes.anchor_to_road') : t('routes.make_free')}</span>
      </button>`
      const swissBtn = idx === 0 ? '' : `<button type="button" class="wp-tooltip-action wp-tooltip-action--swisspath">
        <i class="fa-solid fa-route" aria-hidden="true"></i>
        <span>${t('routes.follow_swiss_path')}</span>
      </button>`
      const deleteBtn = `<button type="button" class="wp-tooltip-action wp-tooltip-action--delete">
        <i class="fa-solid fa-trash" aria-hidden="true"></i>
        <span>${t('routes.remove_waypoint')}</span>
      </button>`
      const gmapsBtn = `<a class="wp-tooltip-action" href="${googleMapsUrl(w.lat, w.lng)}" target="_blank" rel="noopener noreferrer">
        <i class="fa-brands fa-google" aria-hidden="true"></i>
        <span>Google Maps</span>
      </a>`
      const streetViewBtn = `<a class="wp-tooltip-action wp-tooltip-action--streetview" href="${svUrl}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-street-view" aria-hidden="true"></i>
        <span>${t('routes.street_view')}</span>
      </a>`
      const osmBtn = `<a class="wp-tooltip-action" href="${osmUrl(w.lat, w.lng)}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-map" aria-hidden="true"></i>
        <span>OpenStreetMap</span>
      </a>`
      const komootBtn = `<a class="wp-tooltip-action wp-tooltip-action--komoot" href="${komootUrl}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-person-biking" aria-hidden="true"></i>
        <span>Komoot</span>
      </a>`
      const osmEditBtn = `<a class="wp-tooltip-action" href="${osmEditUrl(w.lat, w.lng)}" target="_blank" rel="noopener noreferrer">
        <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
        <span>${t('routes.osm_edit')}</span>
      </a>`
      const coordsRow = `<div class="wp-tooltip-coords-row">
        <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${w.lat.toFixed(6)}" title="${t('routes.copy_latitude')}">
          <i class="fa-regular fa-copy" aria-hidden="true"></i>
          <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lat</span>${w.lat.toFixed(6)}</span>
        </button>
        <button type="button" class="wp-tooltip-action wp-tooltip-action--copy" data-coord="${w.lng.toFixed(6)}" title="${t('routes.copy_longitude')}">
          <i class="fa-regular fa-copy" aria-hidden="true"></i>
          <span class="wp-tooltip-coords"><span class="wp-tooltip-coord-label">Lng</span>${w.lng.toFixed(6)}</span>
        </button>
      </div>`

      const addressRow = `<button type="button" class="wp-tooltip-action wp-tooltip-action--copy wp-tooltip-address" data-at="${w.lat.toFixed(6)},${w.lng.toFixed(6)}" title="${t('routes.copy_address')}" disabled>
        <i class="fa-regular fa-copy" aria-hidden="true"></i>
        <span>${t('routes.address_loading')}</span>
      </button>`

      // Groupe « Courant » : les actions les plus fréquentes, ouvert par défaut. Le demi-tour
      // assumé n'y est pas — il se gère dans l'alerte de virages suspects (cf. RouteBuilder.vue).
      const commonBody = `
        ${ro ? '' : stageBtn + returnBtn + freeBtn + swissBtn}
        ${gmapsBtn}
        ${streetViewBtn}
        ${osmBtn}`

      // Groupe « Autres » : replié par défaut. « Supprimer » n'y est pas — il reste
      // toujours visible sous les deux groupes.
      const moreBody = `
        ${ro || endsLocked ? '' : setStartBtn + setFinishBtn + reverseBtn}
        ${komootBtn}
        ${osmEditBtn}
        ${addressRow}
        ${coordsRow}`

      el.innerHTML = `
        <div class="wp-tooltip">
          <div class="wp-tooltip-header">
            <span class="wp-tooltip-title">Point&nbsp;${ro || locked ? (idx + 1) : `<input type="number" class="wp-tooltip-num-input" min="1" max="${routeStore.waypoints.value.length}" value="${idx + 1}" title="${t('routes.reorder_waypoint')}" />`}</span>
            <button type="button" class="wp-tooltip-close" aria-label="Fermer">×</button>
          </div>
          ${wpTooltipSection('common', t('routes.wp_group_common'), commonBody, wpOpenSections.has('common'))}
          ${wpTooltipSection('more', t('routes.wp_group_more'), moreBody, wpOpenSections.has('more'))}
          ${ro || locked ? '' : deleteBtn}
          <div class="wp-tooltip-arrow"></div>
        </div>
        <span class="wp-marker-num"><span class="wp-marker-num-text">${idx + 1}</span></span>
      `
      const marker = new ctx._maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(waypointDisplayPos(idx, w)).addTo(ctx.mapInstance)
      if (!ro && !locked) attachWaypointDrag(el, marker, idx)
      el.addEventListener('click', (ev: any) => {
        ev.stopPropagation()
        if (ctx.suppressNextWpClick) { ctx.suppressNextWpClick = false; return }
        if (ev.target.closest('.wp-tooltip')) return
        activateWaypoint(idx)
      })
      el.querySelector('.wp-tooltip-close')!.addEventListener('click', (ev: any) => { ev.stopPropagation(); deselectAll() })
      el.querySelectorAll('.wp-tooltip-group').forEach((d) => {
        d.addEventListener('toggle', () => {
          const key = (d as HTMLElement).dataset.section
          if (!key) return
          if ((d as HTMLDetailsElement).open) { wpOpenSections.add(key); loadAddress(el) }
          else wpOpenSections.delete(key)
        })
      })
      // Actions purement informatives : présentes aussi en lecture seule (vue partagée).
      el.querySelectorAll('.wp-tooltip-action:not(.wp-tooltip-action--delete):not(.wp-tooltip-action--stage):not(.wp-tooltip-action--free):not(.wp-tooltip-action--swisspath):not(.wp-tooltip-action--copy):not(.wp-tooltip-action--reverse):not(.wp-tooltip-action--set-start):not(.wp-tooltip-action--set-finish)').forEach((a) => {
        a.addEventListener('click', (ev: any) => { ev.stopPropagation(); deselectAll() })
      })
      el.querySelectorAll('.wp-tooltip-action--copy').forEach((btn) => {
        btn.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault()
          const el = ev.currentTarget as HTMLElement
          copyCoords(el, el.dataset.coord || '')
        })
      })
      if (!ro) {
        // Réordonnancement et actions d'édition : uniquement dans l'éditeur.
        const numInput = el.querySelector('.wp-tooltip-num-input') as HTMLInputElement
        const commitNum = () => {
          if (!numInput) return
          const v = parseInt(numInput.value, 10)
          const total = routeStore.waypoints.value.length
          if (!Number.isFinite(v)) { numInput.value = String(idx + 1); return }
          const target = Math.max(1, Math.min(total, v)) - 1
          if (target === idx) { numInput.value = String(idx + 1); return }
          moveWaypoint(idx, target)
        }
        numInput?.addEventListener('click', (ev) => ev.stopPropagation())
        numInput?.addEventListener('mousedown', (ev) => ev.stopPropagation())
        numInput?.addEventListener('keydown', (ev: KeyboardEvent) => {
          ev.stopPropagation()
          if (ev.key === 'Enter') { ev.preventDefault(); numInput.blur() }
          else if (ev.key === 'Escape') { numInput.value = String(idx + 1); numInput.blur() }
        })
        numInput?.addEventListener('change', commitNum)
        el.querySelector('.wp-tooltip-action--free')!.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); toggleWaypointFree(idx)
        })
        el.querySelector('.wp-tooltip-action--swisspath')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); followSwissPathTo(idx)
        })
        el.querySelector('.wp-tooltip-action--stage')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); toggleWaypointStage(idx)
        })
        el.querySelector('.wp-tooltip-action--reverse')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); reverseWaypoints()
        })
        el.querySelector('.wp-tooltip-action--set-start')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); rotateWaypointsToStart(idx)
        })
        el.querySelector('.wp-tooltip-action--set-finish')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); rotateWaypointsToStart(idx + 1)
        })
        el.querySelector('.wp-tooltip-action--return')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); addReturnTo(idx)
        })
        el.querySelector('.wp-tooltip-action--delete')?.addEventListener('click', (ev: any) => {
          ev.stopPropagation(); ev.preventDefault(); removeWaypoint(idx)
        })
        el.addEventListener('contextmenu', (ev: any) => { ev.preventDefault(); ev.stopPropagation(); removeWaypoint(idx) })
      }
      waypointMarkers.push(marker)
    })
    regroupWaypointMarkers()
  }

  // Fin d'un glisser-déposer de marqueur. Un marqueur d'amas représente plusieurs points
  // empilés : on les emmène TOUS, du même écart. N'emporter que celui du dessus disloquerait
  // l'amas en silence — on croit déplacer ce qu'on voit, c'est-à-dire l'ensemble, et les
  // points restés en arrière ne réapparaîtraient qu'en zoomant, le tracé déjà refait.
  // Le point saisi, lui, atterrit exactement sous le curseur.
  function dropWaypointAt(idx: number, lng: number, lat: number, members: number[] = clusterMembers(idx)) {
    const wps = routeStore.waypoints.value
    const from = wps[idx]
    if (!from) return
    const dLng = lng - from.lng, dLat = lat - from.lat
    const next = wps.slice()
    if (isLocked(idx)) return
    for (const i of members.filter((m) => !isLocked(m))) {
      next[i] = { ...next[i], lng: next[i].lng + dLng, lat: next[i].lat + dLat }
    }
    routeStore.waypoints.value = next
    emit('waypoints-changed')
  }

  // Pendant un glisser, relance le routage toutes les secondes avec la position courante
  // (`push` ne fait rien si le curseur n'a pas bougé depuis). Renvoie la fonction d'arrêt.
  // recomputeRoute annule le calcul précédent : un routage lent ne s'empile pas.
  const LIVE_REROUTE_MS = 1000
  function startLiveReroute(push: () => void): () => void {
    const timer = setInterval(push, LIVE_REROUTE_MS)
    return () => clearInterval(timer)
  }

  function attachWaypointDrag(el: HTMLElement, marker: any, idx: number) {
    // Clic molette : bascule le point entre libre et ancré à la route.
    el.addEventListener('auxclick', (ev: MouseEvent) => {
      if (ev.button !== 1) return
      if ((ev.target as Element).closest('.wp-tooltip')) return
      ev.preventDefault(); ev.stopPropagation()
      toggleWaypointFree(idx)
    })

    el.addEventListener('mousedown', (ev: MouseEvent) => {
      // Bouton du milieu : empêche le défilement automatique du navigateur.
      if (ev.button === 1 && !(ev.target as Element).closest('.wp-tooltip')) ev.preventDefault()
      if (ev.button !== 0) return
      if ((ev.target as Element).closest('.wp-tooltip')) return
      ev.preventDefault(); ev.stopPropagation()
      let moved = false
      // Membres figés au départ : le rerouting périodique déplace les points en cours de route,
      // l'amas ne doit pas être recalculé sur leurs positions intermédiaires.
      const members = clusterMembers(idx)
      let cur: { lng: number; lat: number } | null = null
      let pushed: { lng: number; lat: number } | null = null
      const stopLive = startLiveReroute(() => {
        if (!cur || cur === pushed) return
        pushed = cur
        dropWaypointAt(idx, cur.lng, cur.lat, members)
      })
      ctx.mapInstance.dragPan.disable()
      ctx.mapInstance.getCanvas().style.cursor = 'grabbing'
      el.style.cursor = 'grabbing'
      const onMove = (e: MouseEvent) => {
        moved = true
        const rect = ctx.mapInstance.getContainer().getBoundingClientRect()
        const ll = ctx.mapInstance.unproject([e.clientX - rect.left, e.clientY - rect.top])
        cur = { lng: ll.lng, lat: ll.lat }
        // Le marqueur est recréé à chaque routage : on relit le courant.
        ;(waypointMarkers[idx] ?? marker).setLngLat([ll.lng, ll.lat])
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        stopLive()
        ctx.mapInstance.dragPan.enable()
        ctx.mapInstance.getCanvas().style.cursor = 'crosshair'
        el.style.cursor = ''
        if (!moved) return
        ctx.suppressNextMapClick = true
        ctx.suppressNextWpClick = true
        setTimeout(() => { ctx.suppressNextMapClick = false; ctx.suppressNextWpClick = false }, 50)
        if (cur) dropWaypointAt(idx, cur.lng, cur.lat, members)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    })

    el.addEventListener('touchstart', (ev: TouchEvent) => {
      if ((ev.target as Element).closest('.wp-tooltip')) return
      if (ev.touches.length !== 1) return
      ev.preventDefault(); ev.stopPropagation()
      const startTouch = ev.touches[0]
      let moved = false
      const members = clusterMembers(idx)
      let cur: { lng: number; lat: number } | null = null
      let pushed: { lng: number; lat: number } | null = null
      const stopLive = startLiveReroute(() => {
        if (!cur || cur === pushed) return
        pushed = cur
        dropWaypointAt(idx, cur.lng, cur.lat, members)
      })
      ctx.mapInstance.dragPan.disable()
      const onTouchMove = (e: TouchEvent) => {
        if (e.touches.length !== 1) return
        e.preventDefault()
        const touch = e.touches[0]
        const dx = touch.clientX - startTouch.clientX, dy = touch.clientY - startTouch.clientY
        if (!moved && dx * dx + dy * dy < 25) return
        moved = true
        const rect = ctx.mapInstance.getContainer().getBoundingClientRect()
        const ll = ctx.mapInstance.unproject([touch.clientX - rect.left, touch.clientY - rect.top])
        cur = { lng: ll.lng, lat: ll.lat }
        ;(waypointMarkers[idx] ?? marker).setLngLat([ll.lng, ll.lat])
      }
      const onTouchEnd = () => {
        stopLive()
        el.removeEventListener('touchmove', onTouchMove)
        el.removeEventListener('touchend', onTouchEnd)
        el.removeEventListener('touchcancel', onTouchEnd)
        ctx.mapInstance.dragPan.enable()
        if (!moved) { activateWaypoint(idx); return }
        ctx.suppressNextWpClick = true
        setTimeout(() => { ctx.suppressNextWpClick = false }, 50)
        if (cur) dropWaypointAt(idx, cur.lng, cur.lat, members)
      }
      el.addEventListener('touchmove', onTouchMove, { passive: false })
      el.addEventListener('touchend', onTouchEnd)
      el.addEventListener('touchcancel', onTouchEnd)
    }, { passive: false })
  }

  return { deselectAll, regroupWaypointMarkers, startClusterCycle, stopClusterCycle, copyCoords, refreshWaypointMarkers, startLiveReroute }
}
