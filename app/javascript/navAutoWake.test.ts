import { describe, it, expect } from 'vitest'
import { autoWakeStep, appWakeStep, type AutoWakeInput, type TurnWakeState } from './navAutoWake'

// Rejoue une suite d'états de virage comme le ferait updateTurns, fix après fix, en
// appliquant chaque bascule : rend l'état de la veille après chaque étape.
function ride(states: TurnWakeState[], start: Partial<AutoWakeInput> = {}) {
  let screenOff = start.screenOff ?? true
  let autoWoken = start.autoWoken ?? false
  const trace: boolean[] = []
  for (const state of states) {
    const step = autoWakeStep({
      state, screenOff, autoWoken,
      alertsMuted: start.alertsMuted ?? false,
      offRoute: start.offRoute ?? false,
    })
    autoWoken = step.autoWoken
    if (step.toggle) screenOff = !screenOff
    trace.push(screenOff)
  }
  return { screenOff, autoWoken, trace }
}

const base: AutoWakeInput = {
  state: null, screenOff: true, autoWoken: false, alertsMuted: false, offRoute: false,
}

describe('autoWakeStep — veille et virage', () => {
  it('un virage proche sort de veille', () => {
    expect(autoWakeStep({ ...base, state: 'near' })).toEqual({ toggle: true, autoWoken: true })
  })

  it('un virage lointain ne réveille pas', () => {
    expect(autoWakeStep({ ...base, state: 'far' })).toEqual({ toggle: false, autoWoken: false })
  })

  it('sortie de veille le temps du virage, puis remise en veille', () => {
    // far → near (réveil) → now (maintien vert, toujours éveillé) → far (rendormi)
    const r = ride(['far', 'near', 'now', 'far'])
    expect(r.trace).toEqual([true, false, false, true])
    expect(r.autoWoken).toBe(false)
  })

  it('reste éveillé si un autre virage est déjà proche', () => {
    const r = ride(['near', 'now', 'near', 'now', 'far'])
    expect(r.trace).toEqual([false, false, false, false, true])
  })

  it('la disparition du virage (null) rendort aussi', () => {
    expect(ride(['near', null]).trace).toEqual([false, true])
  })

  it('un réveil manuel n\'est jamais rendormi par un virage', () => {
    // L'utilisateur a rallumé lui-même (autoWoken faux) : le virage passé ne lui
    // reprend pas son écran.
    const r = ride(['near', 'now', 'far'], { screenOff: false, autoWoken: false })
    expect(r.trace).toEqual([false, false, false])
  })

  it('en recherche, pas de réveil pour un virage', () => {
    expect(autoWakeStep({ ...base, state: 'near', alertsMuted: true }))
      .toEqual({ toggle: false, autoWoken: false })
  })

  it('en recherche, un réveil automatique se rendort', () => {
    expect(autoWakeStep({ ...base, state: 'near', screenOff: false, autoWoken: true, alertsMuted: true }))
      .toEqual({ toggle: true, autoWoken: false })
  })

  it('hors tracé, pas de réveil et le réveil automatique se rendort', () => {
    expect(autoWakeStep({ ...base, state: 'near', offRoute: true }))
      .toEqual({ toggle: false, autoWoken: false })
    expect(autoWakeStep({ ...base, state: 'near', screenOff: false, autoWoken: true, offRoute: true }))
      .toEqual({ toggle: true, autoWoken: false })
  })

  it('hors tracé, un réveil manuel reste éveillé', () => {
    expect(autoWakeStep({ ...base, screenOff: false, autoWoken: false, offRoute: true }))
      .toEqual({ toggle: false, autoWoken: false })
  })
})

describe('appWakeStep — réveil demandé par l\'appli pour un virage', () => {
  it('rallume en réveil automatique', () => {
    expect(appWakeStep({ screenOff: true, autoWoken: false })).toEqual({ toggle: true, autoWoken: true })
  })

  it('se rendort une fois le virage passé', () => {
    // C'était le défaut : passé par `exit` (manuel), l'écran restait allumé.
    let { autoWoken } = appWakeStep({ screenOff: true, autoWoken: false })
    let screenOff = false
    for (const state of ['near', 'now', 'far'] as TurnWakeState[]) {
      const step = autoWakeStep({ ...base, state, screenOff, autoWoken })
      autoWoken = step.autoWoken
      if (step.toggle) screenOff = !screenOff
    }
    expect(screenOff).toBe(true)
  })

  it('un écran éveillé à la main reste manuel', () => {
    expect(appWakeStep({ screenOff: false, autoWoken: false })).toEqual({ toggle: false, autoWoken: false })
    // … et donc n'est pas rendormi par le virage passé.
    expect(autoWakeStep({ ...base, state: 'far', screenOff: false, autoWoken: false }).toggle).toBe(false)
  })

  it('un réveil automatique déjà en cours le reste', () => {
    expect(appWakeStep({ screenOff: false, autoWoken: true })).toEqual({ toggle: false, autoWoken: true })
  })
})
