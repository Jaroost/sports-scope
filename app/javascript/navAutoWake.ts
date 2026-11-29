// Veille automatique pilotée par les virages — la décision seule, sans la carte ni
// le voile, pour qu'elle se vérifie assise : c'est elle qui rallume un écran qu'on
// ne regardait pas, et qui doit le rendre à la veille ensuite.
//
//   • à l'approche d'un virage (état « near », violet/orange), si on est en veille,
//     on rallume l'écran pour montrer l'instruction ;
//   • à la fin du maintien vert (« now »), si c'est nous qui avions rallumé, on se
//     rendort — SAUF si un autre virage est déjà proche (état « near »), auquel cas
//     on reste éveillé ;
//   • un réveil manuel (autoWoken faux) n'est jamais rendormi d'ici.

export type TurnWakeState = 'far' | 'near' | 'now' | null

export interface AutoWakeInput {
  state: TurnWakeState
  screenOff: boolean
  autoWoken: boolean
  // Mode recherche : on ne réveille pas pour un virage du tracé que l'utilisateur
  // s'apprête à changer.
  alertsMuted: boolean
  // Hors-tracé : plus de virage à anticiper, la flèche de retour reste visible
  // au-dessus du voile.
  offRoute: boolean
}

export interface AutoWakeStep {
  // Basculer la veille (toggleScreenOff) : entrer si éveillé, sortir si endormi.
  toggle: boolean
  autoWoken: boolean
}

// Réveil demandé par l'appli pour un virage (`sleepWake` du pont) : rallume en
// réveil **automatique**, que autoWakeStep rendormira une fois le virage passé.
// Un écran déjà éveillé ne change pas de statut — un réveil manuel reste
// manuel, l'appli ne le reprend pas au cycliste.
export function appWakeStep(i: { screenOff: boolean; autoWoken: boolean }): AutoWakeStep {
  if (!i.screenOff) return { toggle: false, autoWoken: i.autoWoken }
  return { toggle: true, autoWoken: true }
}

export function autoWakeStep(i: AutoWakeInput): AutoWakeStep {
  // Recherche ou hors-tracé : si on s'était réveillé tout seul pour un virage, on se
  // rendort (un virage encore « proche » géométriquement ne doit pas garder l'écran
  // allumé une fois qu'on a quitté le tracé). Un réveil manuel reste éveillé.
  if (i.alertsMuted || i.offRoute) {
    if (i.autoWoken && !i.screenOff) return { toggle: true, autoWoken: false }
    return { toggle: false, autoWoken: i.autoWoken }
  }
  if (i.state === 'near' && i.screenOff) return { toggle: true, autoWoken: true }
  if (i.autoWoken && !i.screenOff && i.state !== 'near' && i.state !== 'now') {
    return { toggle: true, autoWoken: false }
  }
  return { toggle: false, autoWoken: i.autoWoken }
}
