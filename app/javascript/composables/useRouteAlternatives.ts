import { ref, computed, watch } from 'vue'
import { t } from '../i18n'
import { routeStore } from '../stores/routeStore'
import { selectionStore } from '../stores/selectionStore'
import { surfaceStore } from '../stores/surfaceStore'
import { haversine, buildDistancesM, geomIdxForKm, computeGainLoss } from '../routeHelpers'
import { type Coord, type LngLat } from '../routeHelpers'
import { type Sport } from '../userPreferences'
import { routeProfileForSport } from '../userPreferences'
import { fetchSegmentAlternatives, fetchBlockedAlternatives, equivalentGeometry, usableWidenLevels, widenRadiusForStep, BLOCK_RADIUS_M } from '../routeAlternatives'
import { type RouteAlternative } from '../routeAlternatives'

// Variantes d'un tronçon : choix des bornes, recherche BRouter, blocages et application.
interface Ctx {
  NETWORK_SPORTS: string[]
  mapRef: any
}

export function useRouteAlternatives(ctx: Ctx) {
  const { NETWORK_SPORTS, mapRef } = ctx

  // ─── Alternatives de tronçon ──────────────────────────────────────────────────
  // Sur une sélection, on rejoue le routage BRouter entre ses deux extrémités
  // (alternativeidx 0..3) pour proposer d'autres tracés du tronçon. Le choix d'une
  // variante remplace la portion via mapRef.applyAlternative.

  interface AlternativeView extends RouteAlternative {
    color: string
    deltaDistanceM: number
    deltaGainM: number
  }
  // 6 teintes : la passe automatique en remplit rarement plus de 3 ou 4, mais « chercher
  // plus large » en ajoute, et une variante trouvée ne doit pas être évincée de l'écran.
  const ALT_COLORS = ['#f77f00', '#7209b7', '#0096c7', '#d62828', '#2a9d8f', '#ff006e']

  const alternatives = ref<AlternativeView[]>([])
  const alternativesLoading = ref(false)
  // Passe d'élargissement : distincte du chargement initial, pour garder à l'écran les
  // variantes déjà trouvées pendant qu'on en cherche d'autres.
  const alternativesWidening = ref(false)
  // Retour du bouton « chercher plus large » quand le palier n'a rien apporté de neuf.
  const alternativesWidenNote = ref<string | null>(null)
  const alternativesError = ref<string | null>(null)
  // Géométrie du tronçon actuel, tracée en référence dans la dialogue des variantes.
  const altCurrentCoords = ref<Coord[]>([])
  // Revêtement et type de voie du même tronçon (surfaceStore), quand ils sont calculés.
  const altCurrentClasses = computed(() => {
    const classes = surfaceStore.classes.value
    const b = altBoundsRef.value
    if (!classes || !b || classes.length !== routeStore.geometry.value.length - 1) return null
    return classes.slice(b.lo, b.hi)
  })
  const altBoundsRef = ref<{ lo: number; hi: number } | null>(null)
  // Sport / profil de routage utilisés pour CE tronçon : initialisés sur ceux de
  // l'itinéraire, mais modifiables dans la dialogue (p. ex. chercher un raccourci en
  // sentier sur un parcours vélo) sans toucher aux réglages de l'itinéraire.
  const altSport = ref<Sport>(routeStore.sport.value)
  const altProfile = ref<string>(routeStore.profile.value)
  // Bornes géométrie de la sélection au moment de la proposition (figées : la sélection
  // est effacée à l'application, mais on en a besoin pour le splice).
  let altBounds: { lo: number; hi: number } | null = null
  let altToken = 0
  // Vivier des variantes retenues, toutes passes confondues : « chercher plus large »
  // s'ajoute à l'existant au lieu de le remplacer. `alternatives` n'en est que le dessus
  // du panier, classé et plafonné au nombre de couleurs.
  let altFound: RouteAlternative[] = []
  let altEndpoints: { p0: LngLat; p1: LngLat } | null = null
  let altCurrentDist = 0
  let altCurrentGain = 0
  // Paliers d'élargissement déjà consommés, et ce qu'il reste de praticable sur ce
  // tronçon (un rayon trop grand pour lui ne peut plus rien rapporter — cf.
  // usableWidenLevels).
  const altWidenStep = ref(0)
  // Axe sur lequel poser les disques interdits : le tronçon actuel, ou sans tracé la
  // première proposition.
  const altBlockCoords = ref<Coord[]>([])
  const altWidenLevels = computed(() => usableWidenLevels(altBlockCoords.value))
  const canWidenAlternatives = computed(() => altWidenStep.value < altWidenLevels.value)
  const nextWidenRadiusM = computed(() => widenRadiusForStep(altWidenStep.value))

  // La dialogue s'ouvre à tout moment, avec ou sans tracé. Elle commence par le choix des
  // deux points (`altPicking`), sauf si une sélection du profil les donne déjà.
  const showAlternativesDialog = ref(false)
  const altPicking = ref(true)
  // Avec un tracé, les points sont des sommets de la géométrie (`index`) ; sans tracé,
  // ils sont libres.
  interface AltPoint { at: LngLat; index: number | null }
  const altStart = ref<AltPoint | null>(null)
  const altEnd = ref<AltPoint | null>(null)
  const altRouteCoords = computed(() => routeStore.geometry.value.length >= 2 ? routeStore.geometry.value : [])
  const altInitialView = ref<{ center: LngLat; zoom: number } | null>(null)

  // Entrée depuis le menu ou le profil : (re)part des réglages de l'itinéraire.
  function proposeAlternatives() {
    if (routeStore.readOnly.value) return
    cancelAlternatives()
    // Les réseaux à ski / raquettes ne sont pas des profils BRouter.
    const network = NETWORK_SPORTS.includes(routeStore.sport.value)
    altSport.value = network ? 'hiking' : routeStore.sport.value
    altProfile.value = network ? routeProfileForSport('hiking') : routeStore.profile.value
    const map = mapRef.value?.getMapInstance()
    altInitialView.value = map ? { center: map.getCenter().toArray() as LngLat, zoom: map.getZoom() } : null
    showAlternativesDialog.value = true

    const range = selectionStore.selectionRange.value
    const geom = altRouteCoords.value
    if (!range || !geom.length || !selectionStore.cumDistKm.length) return
    const lo = geomIdxForKm(range.startKm, selectionStore.cumDistKm)
    const hi = geomIdxForKm(range.endKm, selectionStore.cumDistKm)
    altStart.value = routePoint(Math.min(lo, hi))
    altEnd.value = routePoint(Math.max(lo, hi))
    updateAltPreview()
    searchAlternatives()
  }

  function routePoint(index: number): AltPoint {
    const c = routeStore.geometry.value[index]
    return { at: [c[0], c[1]], index }
  }

  // Sommet du tracé le plus proche du clic. Une boucle ou un aller-retour passent deux
  // fois au même endroit : on prend le premier passage, et pour l'arrivée le premier
  // APRÈS le départ.
  function snapToRoute(at: LngLat, after: number | null): number {
    const dists = routeStore.geometry.value.map((c) => haversine(c, [at[0], at[1], null]))
    const best = dists.reduce((m, d) => Math.min(m, d), Infinity)
    const near = dists.flatMap((d, i) => d <= best + 20 ? [i] : [])
    const pool = after == null ? near : near.filter((i) => i > after)
    // Parmi les sommets voisins d'un même passage, le plus proche du clic.
    const candidates = pool.length ? pool : near
    let choice = candidates[0]
    for (let k = 1; k < candidates.length && candidates[k] === candidates[k - 1] + 1; k++) {
      if (dists[candidates[k]] < dists[choice]) choice = candidates[k]
    }
    return choice
  }

  function onAlternativesPick(which: 'start' | 'end', at: LngLat) {
    const point = altRouteCoords.value.length
      ? routePoint(snapToRoute(at, which === 'end' ? altStart.value?.index ?? null : null))
      : { at, index: null }
    if (which === 'start') altStart.value = point
    else altEnd.value = point
    updateAltPreview()
  }

  function clearAlternativesPoints() {
    altStart.value = null
    altEnd.value = null
    updateAltPreview()
  }

  // Portion du tracé comprise entre les deux points (remise dans le sens de parcours).
  function updateAltPreview() {
    const i = altStart.value?.index, j = altEnd.value?.index
    if (i != null && j != null && i > j) [altStart.value, altEnd.value] = [altEnd.value, altStart.value]
    altBounds = i != null && j != null && i !== j ? { lo: Math.min(i, j), hi: Math.max(i, j) } : null
    altBoundsRef.value = altBounds
    altCurrentCoords.value = altBounds ? routeStore.geometry.value.slice(altBounds.lo, altBounds.hi + 1) : []
  }

  // Retour au choix des points, en gardant ceux déjà posés.
  function editAlternativesPoints() {
    resetAlternativesSearch()
    altPicking.value = true
  }

  // Changement de sport dans la dialogue : le profil retombe sur le défaut du sport
  // (préférence compte ou défaut catalogue), comme routeStore.setSport.
  function onAlternativesSport(sport: Sport) {
    if (sport === altSport.value) return
    altSport.value = sport
    altProfile.value = routeProfileForSport(sport)
    if (!altPicking.value) searchAlternatives()
  }

  function onAlternativesProfile(profile: string) {
    if (profile === altProfile.value) return
    altProfile.value = profile
    if (!altPicking.value) searchAlternatives()
  }

  async function searchAlternatives() {
    if (routeStore.readOnly.value) return
    const start = altStart.value, end = altEnd.value
    if (!start || !end) return
    const p0 = start.at, p1 = end.at

    resetAlternativesSearch()
    const token = altToken
    altPicking.value = false
    // Même point deux fois : rien à comparer.
    if (haversine([p0[0], p0[1], null], [p1[0], p1[1], null]) < 50 && !altBounds) {
      alternativesError.value = t('routes.alternatives_too_short')
      return
    }
    alternativesLoading.value = true
    altEndpoints = { p0, p1 }

    // Tronçon actuel (entre les extrémités), s'il y a un tracé : référence pour les écarts,
    // pour écarter les variantes identiques à ce qui est en place, et tracé de la dialogue.
    const currentCoords = altCurrentCoords.value
    const currentDists = buildDistancesM(currentCoords)
    altCurrentDist = currentDists[currentDists.length - 1] ?? 0
    altCurrentGain = computeGainLoss(currentCoords).gain

    try {
      // Les deux passes en parallèle : les alternativeidx de BRouter (variantes proches de
      // l'optimum) et le blocage de morceaux du tronçon (vraies bifurcations, souvent bien
      // plus coûteuses — cf. fetchBlockedAlternatives).
      // Sans tracé, c'est le premier itinéraire trouvé qui sert d'axe aux blocages et de
      // référence aux écarts : on ne peut alors pas lancer les deux passes ensemble.
      const indexed = fetchSegmentAlternatives(p0, p1, altProfile.value)
      altBlockCoords.value = currentCoords.length ? currentCoords : (await indexed)[0]?.coords ?? []
      if (token !== altToken) return
      if (!currentCoords.length) {
        const first = (await indexed)[0]
        altCurrentDist = first?.distanceM ?? 0
        altCurrentGain = first?.gainM ?? 0
      }
      const [byIdx, byBlock] = await Promise.all([
        indexed,
        fetchBlockedAlternatives(p0, p1, altProfile.value, altBlockCoords.value, BLOCK_RADIUS_M),
      ])
      if (token !== altToken) return
      mergeAlternatives([...byIdx, ...byBlock])
      if (!altFound.length) alternativesError.value = t('routes.alternatives_none')
    } catch (e: any) {
      if (token === altToken) alternativesError.value = `${t('routes.alternatives_error')}: ${e.message}`
    } finally {
      if (token === altToken) alternativesLoading.value = false
    }
  }

  // Relance une passe de blocage avec un rayon plus grand : le disque interdit couvrant
  // plus de terrain, BRouter doit contourner plus loin — c'est ce qui fait apparaître les
  // variantes qui repartent en arrière ou vont chercher un autre versant.
  async function widenAlternatives() {
    if (!canWidenAlternatives.value || !altEndpoints || alternativesLoading.value || alternativesWidening.value) return
    const radius = nextWidenRadiusM.value

    const token = altToken
    altWidenStep.value++
    alternativesWidenNote.value = null
    alternativesWidening.value = true
    try {
      const more = await fetchBlockedAlternatives(
        altEndpoints.p0, altEndpoints.p1, altProfile.value, altBlockCoords.value, radius,
      )
      if (token !== altToken) return
      const before = altFound.length
      mergeAlternatives(more)
      // Une passe qui n'apporte rien ne doit pas laisser croire à un bug : on le dit. Si
      // rien n'a jamais été trouvé, le message plein écran suffit ; sinon on l'affiche à
      // côté du bouton, sans toucher aux variantes déjà à l'écran.
      if (altFound.length === before) {
        if (altFound.length) alternativesWidenNote.value = t('routes.alternatives_widen_none')
        else alternativesError.value = t('routes.alternatives_none')
      }
    } catch (e: any) {
      if (token === altToken) alternativesError.value = `${t('routes.alternatives_error')}: ${e.message}`
    } finally {
      if (token === altToken) alternativesWidening.value = false
    }
  }

  // Ajoute des candidates au vivier : on écarte celles équivalentes au tronçon actuel ou à
  // une variante déjà retenue, puis on republie la liste classée par écart de distance
  // croissant (les détours les plus modestes en premier).
  function mergeAlternatives(candidates: RouteAlternative[]) {
    const current = { coords: altCurrentCoords.value, distanceM: altCurrentDist }
    for (const c of candidates) {
      if (equivalentGeometry(c, current)) continue
      if (altFound.some((f) => equivalentGeometry(f, c))) continue
      altFound.push(c)
    }
    const ranked = [...altFound].sort(
      (a, b) => Math.abs(a.distanceM - altCurrentDist) - Math.abs(b.distanceM - altCurrentDist),
    )
    alternatives.value = ranked.slice(0, ALT_COLORS.length).map((a, i) => ({
      ...a,
      color: ALT_COLORS[i % ALT_COLORS.length],
      deltaDistanceM: a.distanceM - altCurrentDist,
      deltaGainM: a.gainM - altCurrentGain,
    }))
    if (alternatives.value.length) alternativesError.value = null
  }

  // La dialogue émet `select` avec l'index de la variante choisie.
  function onSelectAlternative(altId: number) {
    const alt = alternatives.value[altId]
    if (alt) applyChosenAlternative(alt)
  }

  function applyChosenAlternative(alt: AlternativeView) {
    if (altBounds) {
      mapRef.value?.applyAlternative(altBounds.lo, altBounds.hi, alt.coords)
    } else if (!altRouteCoords.value.length) {
      // Pas de tracé : la variante en devient un, avec le sport et le profil de la dialogue.
      routeStore.setSport(altSport.value)
      routeStore.profile.value = altProfile.value
      mapRef.value?.applyAlternative(0, 0, alt.coords)
      const lngs = alt.coords.map((c) => c[0]), lats = alt.coords.map((c) => c[1])
      mapRef.value?.fitBounds([Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)], { padding: 60, duration: 600 })
    }
    cancelAlternatives()
  }

  function cancelAlternatives() {
    showAlternativesDialog.value = false
    altPicking.value = true
    resetAlternativesSearch()
    altStart.value = null
    altEnd.value = null
    altCurrentCoords.value = []
    altBounds = null
    altBoundsRef.value = null
  }

  function resetAlternativesSearch() {
    altToken++
    alternatives.value = []
    alternativesError.value = null
    alternativesWidenNote.value = null
    alternativesLoading.value = false
    alternativesWidening.value = false
    altBlockCoords.value = []
    altFound = []
    altEndpoints = null
    altWidenStep.value = 0
  }

  // Les points visés changent (annulation au clavier…) → les bornes ne valent plus rien.
  watch(() => routeStore.waypoints.value, () => { if (showAlternativesDialog.value) cancelAlternatives() })

  return { alternatives, alternativesLoading, alternativesWidening, alternativesWidenNote, alternativesError, altCurrentCoords, altCurrentClasses, altSport, altProfile, altWidenStep, altWidenLevels, canWidenAlternatives, nextWidenRadiusM, showAlternativesDialog, altPicking, altStart, altEnd, altRouteCoords, altInitialView, proposeAlternatives, onAlternativesPick, clearAlternativesPoints, editAlternativesPoints, onAlternativesSport, onAlternativesProfile, searchAlternatives, widenAlternatives, onSelectAlternative, cancelAlternatives }
}
