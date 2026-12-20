// Temps de passage le long d'un tracé, pente comprise. Miroir de app/models/speed_model.rb
// (cf. ce fichier pour le sens de `factors` et `typical`) : garder les deux alignés.
import { haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'
import type { Sport } from './userPreferences'

export interface SpeedModel {
  factors: number[]
  typical: number
  // Tiré des sorties de l'utilisateur ; sinon valeurs génériques.
  calibrated: boolean
  // Ski de randonnée : méthode de Munter, au lieu de `factors`.
  munter?: boolean
}

const GRADES = [-12, -9, -6, -3, 0, 3, 6, 9, 12, 15]

export const DEFAULT_SPEED_MODELS: Record<Sport, SpeedModel> = {
  cycling: { factors: [1.55, 1.55, 1.45, 1.25, 1, 0.68, 0.48, 0.37, 0.29, 0.24], typical: 1.12, calibrated: false },
  mtb: { factors: [1.25, 1.3, 1.3, 1.2, 1, 0.7, 0.5, 0.39, 0.31, 0.25], typical: 1.15, calibrated: false },
  hiking: { factors: [0.93, 1.04, 1.15, 1.11, 1, 0.9, 0.81, 0.73, 0.66, 0.59], typical: 1.12, calibrated: false },
  // Raquettes : Tobler ralenti d'environ 30 % (neige, chaussage).
  snowshoe: { factors: [0.93, 1.04, 1.15, 1.11, 1, 0.8, 0.65, 0.52, 0.42, 0.34], typical: 1, calibrated: false },
  // Ski de fond : lent en montée, la descente est limitée par la trace.
  nordic: { factors: [1.6, 1.5, 1.35, 1.15, 1, 0.65, 0.45, 0.33, 0.25, 0.2], typical: 1, calibrated: false },
  skitour: { factors: [], typical: 1, calibrated: false, munter: true },
}

const CHUNK_M = 100

export function gradeFactor(model: SpeedModel, grade: number): number {
  if (model.munter) return munterFactor(grade)
  const f = model.factors
  if (grade <= GRADES[0]) return f[0]
  if (grade >= GRADES[GRADES.length - 1]) return f[f.length - 1]
  const i = GRADES.findIndex((g) => g >= grade)
  return f[i - 1] + (f[i] - f[i - 1]) * ((grade - GRADES[i - 1]) / (GRADES[i] - GRADES[i - 1]))
}

// Vitesse rapportée au plat : 4 unités/h à la montée, 10 à la descente (1 unité = 1 km ou
// 100 m de dénivelé). Fondu sur les 3 premiers % de descente, sinon le bruit du relief à
// plat ferait sauter la vitesse.
function munterFactor(grade: number): number {
  if (grade >= 0) return 1 / (1 + grade / 10)
  const down = 2.5 / (1 - grade / 10)
  return grade <= -3 ? down : 1 + (down - 1) * (-grade / 3)
}

/** Secondes écoulées depuis le départ à chaque sommet de `geom`. */
export function passageSeconds(geom: Coord[], speedKmh: number, model: SpeedModel): number[] {
  if (!geom.length) return []
  const cum = [0]
  for (let i = 1; i < geom.length; i++) cum.push(cum[i - 1] + haversine(geom[i - 1], geom[i]))
  const mps = speedKmh / 3.6
  if (!(mps > 0)) return cum.map(() => 0)
  // Sans altitude, rien à corriger : distance ÷ vitesse.
  if (geom.every((c) => c[2] == null)) return cum.map((d) => d / mps)

  const out = [0]
  let start = 0
  let factor = 1
  for (let i = 1; i < geom.length; i++) {
    const len = cum[i] - cum[start]
    if (len < CHUNK_M && i !== geom.length - 1) continue
    const a = geom[start][2]
    const b = geom[i][2]
    if (len >= 30 && a != null && b != null) factor = gradeFactor(model, ((b - a) / len) * 100)
    const speed = mps * model.typical * factor
    const t0 = out[start]
    for (let j = start + 1; j <= i; j++) out[j] = t0 + (cum[j] - cum[start]) / speed
    start = i
  }
  return out
}
