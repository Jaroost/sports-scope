import { describe, expect, it } from 'vitest'
import FitParser from 'fit-file-parser'
import { buildFitCourse, COURSE_POINT, fitCrc } from './fitCourse'
import type { Coord } from './routeHelpers'

const coords: Coord[] = Array.from({ length: 50 }, (_, i) => [6 + i * 0.001, 46.5 + i * 0.0005, 400 + i] as Coord)
const times = coords.map((_, i) => i * 20)
const start = new Date('2026-07-01T08:00:00Z')

function parse(bytes: Uint8Array): Promise<any> {
  return new Promise((resolve, reject) => {
    new FitParser({ force: true, mode: 'list' }).parse(bytes.buffer as ArrayBuffer, (err: unknown, data: unknown) => (err ? reject(err) : resolve(data)))
  })
}

describe('buildFitCourse', () => {
  it('écrit un en-tête FIT valide et un CRC final cohérent', () => {
    const bytes = buildFitCourse({ name: 'Test', sport: 'cycling', coords, times, start, points: [] })
    expect(bytes[0]).toBe(14)
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe('.FIT')
    const dataSize = new DataView(bytes.buffer).getUint32(4, true)
    expect(bytes.length).toBe(14 + dataSize + 2)
    expect(fitCrc(bytes.subarray(0, bytes.length - 2))).toBe(new DataView(bytes.buffer).getUint16(bytes.length - 2, true))
  })

  it('se relit : parcours, tracé et points de course', async () => {
    const bytes = buildFitCourse({
      name: 'Col du Test', sport: 'cycling', coords, times, start,
      points: [
        { distM: 1000, lng: 6.01, lat: 46.505, type: COURSE_POINT.water, name: 'Fontaine' },
        { distM: 500, lng: 6.005, lat: 46.5025, type: COURSE_POINT.left, name: 'Gauche' },
      ],
    })
    const fit = await parse(bytes)
    expect(fit.records.length).toBe(coords.length)
    expect(fit.records[0].position_lat).toBeCloseTo(46.5, 4)
    expect(fit.records.at(-1).position_long).toBeCloseTo(6.049, 4)
    expect(fit.course_points).toHaveLength(2)
    // Triés par distance, quel que soit l'ordre d'entrée.
    expect(fit.course_points[0].name).toBe('Gauche')
    expect(fit.course_points[1].name).toBe('Fontaine')
  })

  it('tronque un nom trop long sans couper un caractère', async () => {
    const bytes = buildFitCourse({
      name: 'x', sport: 'hiking', coords, times, start,
      points: [{ distM: 10, lng: 6, lat: 46.5, type: COURSE_POINT.generic, name: 'éééééééééééééééé' }],
    })
    const fit = await parse(bytes)
    expect(fit.course_points[0].name).toBe('ééééééé')
  })

  it('plafonne le nombre de points d’un long tracé', () => {
    const long: Coord[] = Array.from({ length: 20_000 }, (_, i) => [6 + i * 0.0001, 46.5, 400] as Coord)
    const bytes = buildFitCourse({ name: 'Long', sport: 'cycling', coords: long, times: long.map((_, i) => i), start, points: [] })
    // 4000 enregistrements de 18 octets au plus (+ 1 octet d'en-tête) : bien en dessous de 20 000.
    expect(bytes.length).toBeLessThan(4100 * 19 + 400)
  })
})
