// Parties du parcours FIT communes au créateur et à la page de partage : virages annoncés,
// nom de fichier et téléchargement. Le format lui-même est dans fitCourse.ts.
import { COURSE_POINT } from './fitCourse'
import type { turnsFromVoiceHints } from './routeHelpers'
import { t } from './i18n'

/** Au-delà, les compteurs refusent des points de course. */
export const FIT_MAX_POINTS = 200

type Turn = ReturnType<typeof turnsFromVoiceHints>[number]

export function fitTurnType(turn: Turn): number {
  const left = turn.direction === 'left'
  switch (turn.kind) {
    case 'slight': return left ? COURSE_POINT.slightLeft : COURSE_POINT.slightRight
    case 'sharp': return left ? COURSE_POINT.sharpLeft : COURSE_POINT.sharpRight
    case 'keep': return left ? COURSE_POINT.leftFork : COURSE_POINT.rightFork
    case 'uturn': return COURSE_POINT.uTurn
    case 'roundabout': return COURSE_POINT.generic
    default: return left ? COURSE_POINT.left : COURSE_POINT.right
  }
}

// Nom du point de course : les compteurs en gardent 15 octets, d'où des libellés dédiés.
export function fitTurnName(turn: Turn): string {
  if (turn.kind === 'roundabout') return t('routes.fit_cue.roundabout', { exit: turn.exitNumber ?? 0 })
  if (turn.kind === 'uturn') return t('routes.fit_cue.uturn')
  const prefix = turn.kind === 'slight' ? 'slight_' : turn.kind === 'sharp' ? 'sharp_' : turn.kind === 'keep' ? 'keep_' : ''
  return t(`routes.fit_cue.${prefix}${turn.direction}`)
}

export function downloadFit(bytes: Uint8Array, routeName: string) {
  const slug = routeName.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: 'application/vnd.ant.fit' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${slug || 'route'}.fit`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
