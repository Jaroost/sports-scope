import { shallowReactive } from 'vue'
import { DEFAULT_SPEED_MODELS } from '../speedModel'
import type { SpeedModel } from '../speedModel'
import type { Sport } from '../userPreferences'

// Vitesses selon la pente, par sport : celles de l'utilisateur dès qu'elles sont chargées
// (/api/speed_model), les valeurs génériques en attendant ou sans compte.

const models = shallowReactive<Partial<Record<Sport, SpeedModel>>>({})
const requested = new Set<Sport>()
// Lien partagé : le modèle de l'auteur prime, pour annoncer les mêmes heures que lui.
const pinned = new Set<Sport>()

async function load(sport: Sport) {
  try {
    const res = await fetch(`/api/speed_model?sport=${sport}`, {
      headers: { Accept: 'application/json' }, credentials: 'same-origin',
    })
    if (res.ok && !pinned.has(sport)) models[sport] = await res.json()
  } catch {
    // Hors ligne : les valeurs génériques restent.
  }
}

export function speedModelFor(sport: Sport): SpeedModel {
  if (!requested.has(sport)) {
    requested.add(sport)
    load(sport)
  }
  return models[sport] ?? DEFAULT_SPEED_MODELS[sport]
}

export function pinSpeedModel(sport: Sport, model: SpeedModel) {
  requested.add(sport)
  pinned.add(sport)
  models[sport] = model
}
