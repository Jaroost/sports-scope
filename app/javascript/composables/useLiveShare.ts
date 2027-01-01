import { ref } from 'vue'
import { csrfToken } from '../csrf'
import { simplifyTrack } from '../routeHelpers'

// Partage de position en direct, côté page de navigation (voir LiveSharesController). La page
// est celle qui reçoit le GPS : c'est elle qui pousse la position à Rails, et l'appli (qui
// n'a pas d'identifiants, seulement ce WebView) ne fait que commander et afficher l'état.
//
// Débit : une position au plus toutes les SEND_EVERY_MS, et seulement si l'on a bougé d'au
// moins SEND_MIN_MOVE_M — à l'arrêt, un battement toutes les HEARTBEAT_MS suffit à dire
// « toujours là » sans vider la batterie ni le forfait.

const SEND_EVERY_MS = 10_000
const SEND_MIN_MOVE_M = 15
const HEARTBEAT_MS = 60_000
const ROUTE_CHECK_MS = 30_000
const ROUTE_MAX_POINTS = 2000

// Identifie un tracé sans le comparer point par point ; vide = pas d'itinéraire.
function routeKeyOf(points: [number, number][]): string {
  if (points.length === 0) return ''
  let h = 2166136261
  for (const [lng, lat] of points) {
    h = Math.imul(h ^ Math.round(lng * 1e5), 16777619)
    h = Math.imul(h ^ Math.round(lat * 1e5), 16777619)
  }
  return `${points.length}-${(h >>> 0).toString(36)}`
}

export interface LiveShareState {
  active: boolean
  url: string | null
  // Raison d'un échec à démarrer : `login` (pas de session), `network`, ou `unknown`.
  error: 'login' | 'network' | 'unknown' | null
}

function headers(): Record<string, string> {
  return { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrfToken() }
}

function distanceM(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180
  const dLat = (b[1] - a[1]) * rad
  const dLng = (b[0] - a[0]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2
  return 6_371_000 * 2 * Math.asin(Math.sqrt(h))
}

export function useLiveShare(onChange: (state: LiveShareState) => void = () => {}) {
  const active = ref(false)
  const url = ref<string | null>(null)

  let lastSentAt = 0
  let lastSentPos: [number, number] | null = null
  let sending = false

  let route: [number, number][] = []
  let routeKey = ''
  let routeCheckedAt = 0
  let syncingRoute = false

  // L'itinéraire affiché sur le lien suit celui de la navigation. Le partage peut avoir été
  // ouvert par l'appli sans que la page le sache : on demande au serveur ce qu'il a, au plus
  // toutes les ROUTE_CHECK_MS, et on n'envoie le tracé que s'il diffère.
  async function syncRoute() {
    if (syncingRoute) return
    syncingRoute = true
    routeCheckedAt = Date.now()
    try {
      const res = await fetch('/api/live_share', { headers: headers(), credentials: 'same-origin' })
      if (!res.ok) return
      const state = await res.json()
      if (!state.active || state.route_key === routeKey) return
      await fetch('/api/live_share/route', {
        method: 'POST',
        headers: { ...headers(), 'X-CSRF-Token': state.csrf_token ?? csrfToken() },
        credentials: 'same-origin',
        body: JSON.stringify({ key: routeKey, route }),
      })
    } catch {
      // Hors ligne : le prochain passage réessaie.
    } finally {
      syncingRoute = false
    }
  }

  // À chaque changement de tracé (chargement, reroutage, abandon).
  function setRoute(coords: readonly (readonly number[])[]) {
    route = simplifyTrack(coords.map((c) => [c[0], c[1]] as [number, number]), 8, ROUTE_MAX_POINTS)
    routeKey = routeKeyOf(route)
    // Pris en compte au prochain fix : une page sans GPS n'a rien à dire du tracé.
    routeCheckedAt = 0
  }

  function publish(error: LiveShareState['error'] = null) {
    onChange({ active: active.value, url: url.value, error })
  }

  function apply(body: { active?: boolean; url?: string } | null) {
    active.value = !!body?.active
    url.value = body?.active ? (body.url ?? null) : null
    lastSentAt = 0
    lastSentPos = null
  }

  // État du serveur au chargement de la page : un partage démarré avant un rechargement
  // (ou depuis un autre appareil) continue sans que l'appli ait à le redemander.
  async function refresh() {
    try {
      const res = await fetch('/api/live_share', { headers: headers(), credentials: 'same-origin' })
      if (res.status === 401) { apply(null); publish('login'); return }
      if (!res.ok) return
      apply(await res.json())
      publish()
    } catch {
      // Hors ligne : on n'invente pas d'état, l'appli garde « arrêté ».
    }
  }

  async function start() {
    try {
      const res = await fetch('/api/live_share', { method: 'POST', headers: headers(), credentials: 'same-origin' })
      if (res.status === 401) { apply(null); publish('login'); return }
      if (!res.ok) { apply(null); publish('unknown'); return }
      apply(await res.json())
      publish()
    } catch {
      apply(null)
      publish('network')
    }
  }

  async function stop() {
    // Local d'abord : même si le réseau lâche, la page cesse d'émettre.
    apply(null)
    publish()
    try {
      await fetch('/api/live_share', { method: 'DELETE', headers: headers(), credentials: 'same-origin' })
    } catch {
      // Le partage expirera de lui-même (12 h) ; rien de plus à faire sans réseau.
    }
  }

  // Appelé à chaque fix GPS. Sans effet tant que le partage est inactif.
  function onFix(pos: GeolocationPosition) {
    if (Date.now() - routeCheckedAt >= ROUTE_CHECK_MS) void syncRoute()
    if (!active.value || sending) return
    const now = Date.now()
    const here: [number, number] = [pos.coords.longitude, pos.coords.latitude]
    const since = now - lastSentAt
    if (since < SEND_EVERY_MS) return
    const moved = lastSentPos ? distanceM(lastSentPos, here) : Infinity
    if (moved < SEND_MIN_MOVE_M && since < HEARTBEAT_MS) return

    sending = true
    lastSentAt = now
    lastSentPos = here
    const speed = pos.coords.speed
    const heading = pos.coords.heading
    fetch('/api/live_share/position', {
      method: 'POST',
      headers: headers(),
      credentials: 'same-origin',
      body: JSON.stringify({
        lat: here[1], lng: here[0],
        speed_mps: speed != null && Number.isFinite(speed) ? speed : null,
        heading: heading != null && Number.isFinite(heading) ? heading : null,
        at: pos.timestamp / 1000,
      }),
    })
      .then((res) => {
        // 410 : le partage a été arrêté ou a expiré côté serveur (autre appareil, 12 h).
        if (res.status === 410 || res.status === 401) { apply(null); publish(res.status === 401 ? 'login' : null) }
      })
      .catch(() => { /* position perdue ; la suivante part au prochain fix */ })
      .finally(() => { sending = false })
  }

  return { active, url, refresh, start, stop, onFix, setRoute }
}
