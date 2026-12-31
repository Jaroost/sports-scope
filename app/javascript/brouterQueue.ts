// File d'attente unique des requêtes au moteur BRouter.
//
// Le serveur n'a que BROUTER_THREADS=4 threads : à la requête de trop, il ne la fait pas
// patienter, il ABANDONNE le plus ancien calcul en cours (HTTP 400 « operation killed by
// thread-priority-watchdog »). La limite doit donc valoir pour toute la page, pas pour
// chaque appelant (tracé, revêtements, variantes…). Une place reste libre pour les autres
// onglets et le healthcheck.
const MAX_IN_FLIGHT = 3
const WATCHDOG_RETRIES = 2

let inFlight = 0
const waiting: Array<() => void> = []

function abortError(): Error {
  const e = new Error('aborted')
  e.name = 'AbortError'
  return e
}

/** Rejette avec une AbortError dès que `signal` est annulé, sans toucher à `promise`. */
export function abortable<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError())
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

function acquire(signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError())
  if (inFlight < MAX_IN_FLIGHT) {
    inFlight++
    return Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }
    const cancel = () => {
      waiting.splice(waiting.indexOf(start), 1)
      reject(abortError())
    }
    waiting.push(start)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function release(): void {
  // La place passe directement au suivant, s'il y en a un.
  const next = waiting.shift()
  if (next) next()
  else inFlight--
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    let res = await fetch(url, init)
    // Calcul abandonné au profit d'un autre client : on le redemande.
    for (let i = 0; i < WATCHDOG_RETRIES && res.status === 400; i++) {
      if (!(await res.clone().text().catch(() => '')).includes('thread-priority-watchdog')) break
      res = await fetch(url, init)
    }
    return res
  } finally {
    release()
  }
}

/**
 * `fetch` vers BRouter. Une annulation retire la requête de la file ; une fois envoyée, on
 * cesse seulement de l'attendre : le serveur la calcule jusqu'au bout, sa place reste prise.
 */
export async function queuedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const { signal, ...rest } = init
  await acquire(signal)
  return abortable(send(url, rest), signal)
}
