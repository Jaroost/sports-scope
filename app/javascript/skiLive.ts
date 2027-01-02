// Journée de ski en cours, pour le tableau de bord de l'appli compagnon. La page ne calcule
// rien : elle cumule la trace que l'appli lui pousse (`pushSkiSamples`) et la fait analyser
// par le serveur (`POST /api/ski_live`), à la cadence de ces envois (une fois par minute).
import { csrfToken } from './csrf'

export interface SkiDay {
  runs: number
  drop: number
  waitLast: number | null
  waitTotal: number
  waitAvg: number | null
  pistes: Record<string, number>
  // Dernière descente puis toutes les descentes : vitesses en m/s, pause en secondes.
  speedAvgLast: number | null
  speedMaxLast: number | null
  hrAvgLast: number | null
  hrMaxLast: number | null
  pauseLast: number | null
  speedAvg: number | null
  speedMax: number | null
  hrAvg: number | null
  hrMax: number | null
}

async function compressed(text: string): Promise<BodyInit> {
  if (typeof CompressionStream === 'undefined') return text
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Response(stream).blob()
}

export function createSkiLive(publish: (day: SkiDay) => void) {
  let points: unknown[] = []
  let sent = 0
  let busy = false

  async function send(): Promise<void> {
    if (busy || points.length === sent) return
    busy = true
    const count = points.length
    const batch = points
    try {
      const res = await fetch('/api/ski_live', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken(),
        },
        credentials: 'same-origin',
        body: await compressed(JSON.stringify({ points })),
      })
      // `batch !== points` : la sortie a changé pendant la requête, le résultat est périmé.
      if (!res.ok || batch !== points) return
      const day = (await res.json()) as SkiDay
      sent = count
      publish(day)
    } catch {
      // Hors réseau : la trace reste là, l'envoi suivant la reprend.
    } finally {
      busy = false
    }
  }

  return {
    // `reset` : l'appli repart du début (page rechargée, nouvelle sortie).
    push(rows: unknown, reset: boolean): Promise<void> {
      if (reset) {
        points = []
        sent = 0
      }
      if (Array.isArray(rows)) for (const row of rows) points.push(row)
      return send()
    },
  }
}
