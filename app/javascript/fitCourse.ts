// Écriture d'un parcours FIT (« course ») : le tracé avec ses points de course (virages, cols,
// eau, ravitaillement) pour un compteur Garmin, Wahoo ou Hammerhead, qui l'affiche comme un
// parcours importé et annonce les virages. Format : FIT SDK 2.0 (Garmin), petit-boutiste, un
// seul fichier sans compression. Pas de dépendance : l'écriture tient en quelques dizaines
// de lignes, et le projet ne fait que LIRE du FIT ailleurs (fitImport.ts).
import { haversine } from './routeHelpers'
import type { Coord } from './routeHelpers'
import type { Sport } from './userPreferences'

/** Types de point de course (enum `course_point` du profil FIT). */
export const COURSE_POINT = {
  generic: 0, summit: 1, water: 3, food: 4, danger: 5, left: 6, right: 7, straight: 8,
  leftFork: 16, rightFork: 17, slightLeft: 19, sharpLeft: 20, slightRight: 21, sharpRight: 22, uTurn: 23,
} as const

export interface CoursePointInput {
  /** Distance le long du tracé (m). */
  distM: number
  lng: number
  lat: number
  type: number
  name: string
}

export interface FitCourseInput {
  name: string
  sport: Sport
  coords: Coord[]
  /** Secondes depuis le départ à chaque sommet de `coords`. */
  times: number[]
  start: Date
  points: CoursePointInput[]
}

/** Valeurs de l'énumération `sport` du profil FIT. */
const FIT_SPORT: Record<Sport, number> = { cycling: 2, mtb: 2, hiking: 17, snowshoe: 35, nordic: 12, skitour: 13 }

// 1989-12-31T00:00:00Z, origine des horodatages FIT.
const FIT_EPOCH_S = 631_065_600
const SEMICIRCLE = 2 ** 31 / 180
/** Au-delà, les compteurs d'entrée de gamme refusent ou ralentissent. */
const MAX_RECORDS = 4000
const MIN_SPACING_M = 8

// Types de base FIT.
const T = { enum: 0x00, sint32: 0x85, uint16: 0x84, uint32: 0x86, uint32z: 0x8c, string: 0x07 } as const

// Messages globaux.
const MSG = { fileId: 0, lap: 19, record: 20, event: 21, course: 31, coursePoint: 32 } as const

const CRC_TABLE = [0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400]

export function fitCrc(bytes: Uint8Array, crc = 0): number {
  for (const b of bytes) {
    let tmp = CRC_TABLE[crc & 0xf]
    crc = (crc >> 4) & 0x0fff
    crc = crc ^ tmp ^ CRC_TABLE[b & 0xf]
    tmp = CRC_TABLE[crc & 0xf]
    crc = (crc >> 4) & 0x0fff
    crc = crc ^ tmp ^ CRC_TABLE[(b >> 4) & 0xf]
  }
  return crc
}

class Writer {
  private buf = new Uint8Array(1 << 16)
  private view = new DataView(this.buf.buffer)
  length = 0

  private ensure(n: number) {
    if (this.length + n <= this.buf.length) return
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.length + n))
    next.set(this.buf)
    this.buf = next
    this.view = new DataView(next.buffer)
  }
  u8(v: number) { this.ensure(1); this.view.setUint8(this.length++, v) }
  u16(v: number) { this.ensure(2); this.view.setUint16(this.length, v, true); this.length += 2 }
  u32(v: number) { this.ensure(4); this.view.setUint32(this.length, v >>> 0, true); this.length += 4 }
  s32(v: number) { this.ensure(4); this.view.setInt32(this.length, v, true); this.length += 4 }
  /** Chaîne UTF-8 terminée par un zéro, bourrée de zéros jusqu'à `size` octets (coupée sur une frontière de caractère). */
  str(s: string, size: number) {
    let bytes = new TextEncoder().encode(s)
    if (bytes.length > size - 1) {
      let end = size - 1
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end-- // ne pas couper un caractère multi-octets
      bytes = bytes.slice(0, end)
    }
    this.ensure(size)
    this.buf.set(bytes, this.length)
    this.length += size
  }
  bytes(): Uint8Array { return this.buf.slice(0, this.length) }
}

/** Définition d'un message : `fields` = [numéro de champ, taille en octets, type de base]. */
function define(w: Writer, local: number, global: number, fields: Array<[number, number, number]>) {
  w.u8(0x40 | local)
  w.u8(0) // réservé
  w.u8(0) // petit-boutiste
  w.u16(global)
  w.u8(fields.length)
  for (const [num, size, type] of fields) { w.u8(num); w.u8(size); w.u8(type) }
}

const semi = (deg: number) => Math.round(deg * SEMICIRCLE)
const fitTime = (ms: number) => Math.round(ms / 1000) - FIT_EPOCH_S

/** Sommets à garder pour tenir dans MAX_RECORDS : un tous les ≥ MIN_SPACING_M, plus le premier et le dernier. */
function pickRecords(coords: Coord[], cum: number[]): number[] {
  const total = cum[cum.length - 1] || 0
  const spacing = Math.max(MIN_SPACING_M, total / MAX_RECORDS)
  const keep = [0]
  let lastKept = 0
  for (let i = 1; i < coords.length - 1; i++) {
    if (cum[i] - cum[lastKept] >= spacing) { keep.push(i); lastKept = i }
  }
  if (coords.length > 1) keep.push(coords.length - 1)
  return keep
}

/** Temps (s) à la distance `distM`, interpolé entre les sommets. */
function timeAt(distM: number, cum: number[], times: number[]): number {
  let lo = 0
  let hi = cum.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= distM) lo = mid
    else hi = mid
  }
  const span = cum[hi] - cum[lo]
  const f = span > 0 ? Math.min(1, Math.max(0, (distM - cum[lo]) / span)) : 0
  return (times[lo] ?? 0) + ((times[hi] ?? times[lo] ?? 0) - (times[lo] ?? 0)) * f
}

export function buildFitCourse(input: FitCourseInput): Uint8Array {
  const { coords } = input
  if (coords.length < 2) throw new Error('empty course')
  const cum = [0]
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]))
  const totalM = cum[cum.length - 1]
  const startMs = input.start.valueOf()
  const stampAt = (distM: number) => fitTime(startMs + timeAt(distM, cum, input.times) * 1000)
  const durationS = input.times[input.times.length - 1] ?? 0
  const keep = pickRecords(coords, cum)
  const first = coords[0]
  const last = coords[coords.length - 1]
  const name = input.name.trim() || 'Route'

  const w = new Writer()
  // Les 14 octets d'en-tête sont écrits à la fin, quand la taille des données est connue.
  for (let i = 0; i < 14; i++) w.u8(0)

  define(w, 0, MSG.fileId, [[0, 1, T.enum], [1, 2, T.uint16], [2, 2, T.uint16], [3, 4, T.uint32z], [4, 4, T.uint32]])
  w.u8(0); w.u8(6) /* type : course */; w.u16(255) /* fabricant : développement */; w.u16(0); w.u32(1); w.u32(fitTime(startMs))

  define(w, 1, MSG.course, [[4, 1, T.enum], [5, 16, T.string]])
  w.u8(1); w.u8(FIT_SPORT[input.sport] ?? 0); w.str(name, 16)

  define(w, 2, MSG.lap, [
    [253, 4, T.uint32], [2, 4, T.uint32], [3, 4, T.sint32], [4, 4, T.sint32], [5, 4, T.sint32], [6, 4, T.sint32],
    [7, 4, T.uint32], [8, 4, T.uint32], [9, 4, T.uint32],
  ])
  w.u8(2)
  w.u32(stampAt(totalM)); w.u32(stampAt(0))
  w.s32(semi(first[1])); w.s32(semi(first[0])); w.s32(semi(last[1])); w.s32(semi(last[0]))
  w.u32(Math.round(durationS * 1000)); w.u32(Math.round(durationS * 1000)); w.u32(Math.round(totalM * 100))

  define(w, 3, MSG.event, [[253, 4, T.uint32], [0, 1, T.enum], [1, 1, T.enum]])
  w.u8(3); w.u32(stampAt(0)); w.u8(0) /* minuteur */; w.u8(0) /* démarrage */

  define(w, 4, MSG.record, [[253, 4, T.uint32], [0, 4, T.sint32], [1, 4, T.sint32], [2, 2, T.uint16], [5, 4, T.uint32]])
  for (const i of keep) {
    const c = coords[i]
    w.u8(4)
    w.u32(stampAt(cum[i])); w.s32(semi(c[1])); w.s32(semi(c[0]))
    // Altitude en 1/5 m avec 500 m de décalage ; 0xFFFF = inconnue.
    w.u16(c[2] == null || !Number.isFinite(c[2]) ? 0xffff : Math.min(0xfffe, Math.max(0, Math.round((c[2] + 500) * 5))))
    w.u32(Math.round(cum[i] * 100))
  }

  const points = [...input.points].sort((a, b) => a.distM - b.distM)
  if (points.length) {
    define(w, 5, MSG.coursePoint, [[1, 4, T.uint32], [2, 4, T.sint32], [3, 4, T.sint32], [4, 4, T.uint32], [5, 1, T.enum], [6, 16, T.string]])
    for (const p of points) {
      const d = Math.min(totalM, Math.max(0, p.distM))
      w.u8(5)
      w.u32(stampAt(d)); w.s32(semi(p.lat)); w.s32(semi(p.lng)); w.u32(Math.round(d * 100)); w.u8(p.type); w.str(p.name, 16)
    }
  }

  w.u8(3); w.u32(stampAt(totalM)); w.u8(0); w.u8(4) /* arrêt de tout */

  const body = w.bytes()
  const dataSize = body.length - 14
  const view = new DataView(body.buffer)
  view.setUint8(0, 14)
  view.setUint8(1, 0x20) // protocole 2.0
  view.setUint16(2, 2132, true) // profil 21.32
  view.setUint32(4, dataSize, true)
  body.set([0x2e, 0x46, 0x49, 0x54], 8) // « .FIT »
  view.setUint16(12, fitCrc(body.subarray(0, 12)), true)

  const out = new Uint8Array(body.length + 2)
  out.set(body)
  new DataView(out.buffer).setUint16(body.length, fitCrc(body), true)
  return out
}
