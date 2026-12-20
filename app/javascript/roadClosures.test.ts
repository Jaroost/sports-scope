import { describe, expect, it } from 'vitest'
import { closureLevel, inPeriod, matchClosures } from './roadClosures'
import type { RawClosure } from './roadClosures'
import type { Coord, LngLat } from './routeHelpers'

// ~760 m entre sommets, d'ouest en est.
const geom: Coord[] = Array.from({ length: 6 }, (_, i) => [6 + i * 0.01, 46.5, 500] as Coord)
const along = (from: number, to: number): LngLat[] => [[6 + from * 0.01, 46.5], [6 + to * 0.01, 46.5]]
const closure = (over: Partial<RawClosure> = {}): RawClosure => ({
  mode: 'access', from: [11, 1], to: [5, 31], approx: false, highway: 'tertiary', name: 'Col test', coords: along(1, 3), ...over,
})
const winter = new Date(2026, 0, 15)
const summer = new Date(2026, 6, 15)

describe('inPeriod', () => {
  it('gère une période à cheval sur la fin d’année', () => {
    expect(inPeriod(winter, [11, 1], [5, 31])).toBe(true)
    expect(inPeriod(summer, [11, 1], [5, 31])).toBe(false)
    expect(inPeriod(new Date(2026, 4, 31), [11, 1], [5, 31])).toBe(true)
    expect(inPeriod(new Date(2026, 5, 1), [11, 1], [5, 31])).toBe(false)
  })

  it('gère une période dans l’année', () => {
    expect(inPeriod(new Date(2026, 3, 15), [4, 1], [5, 31])).toBe(true)
    expect(inPeriod(winter, [4, 1], [5, 31])).toBe(false)
  })
})

describe('closureLevel', () => {
  it('ne concerne pas les sports de neige', () => {
    expect(closureLevel({ mode: 'access', approx: false }, 'skitour')).toBeNull()
    expect(closureLevel({ mode: 'access', approx: false }, 'snowshoe')).toBeNull()
  })

  it('distingue vélo et marche', () => {
    expect(closureLevel({ mode: 'bicycle', approx: false }, 'cycling')).toBe('closed')
    expect(closureLevel({ mode: 'bicycle', approx: false }, 'hiking')).toBeNull()
    expect(closureLevel({ mode: 'foot', approx: false }, 'hiking')).toBe('closed')
    expect(closureLevel({ mode: 'motor', approx: false }, 'cycling')).toBe('motor')
    expect(closureLevel({ mode: 'motor', approx: false }, 'hiking')).toBeNull()
  })

  it('une date estimée n’est qu’approximative', () => {
    expect(closureLevel({ mode: 'access', approx: true }, 'cycling')).toBe('approx')
    expect(closureLevel({ mode: 'seasonal', approx: true }, 'hiking')).toBe('approx')
  })
})

describe('matchClosures', () => {
  it('retrouve la portion du tracé couverte, en vigueur en hiver', () => {
    const hits = matchClosures(geom, [closure()], winter, 'cycling')
    expect(hits).toHaveLength(1)
    expect(hits[0].level).toBe('closed')
    expect(hits[0].fromM).toBeCloseTo(765, -2)
    expect(hits[0].toM - hits[0].fromM).toBeGreaterThan(1400)
    expect(hits[0].name).toBe('Col test')
  })

  it('ne dit rien hors période', () => {
    expect(matchClosures(geom, [closure()], summer, 'cycling')).toEqual([])
  })

  it('ne retient pas une voie qui ne fait que croiser le tracé', () => {
    const crossing = closure({ coords: [[6.02, 46.49], [6.02, 46.51]] })
    expect(matchClosures(geom, [crossing], winter, 'cycling')).toEqual([])
  })

  it('ne retient pas une voie éloignée', () => {
    expect(matchClosures(geom, [closure({ coords: [[6.01, 46.51], [6.03, 46.51]] })], winter, 'cycling')).toEqual([])
  })

  it('fusionne deux fermetures du même tronçon, la plus grave l’emporte', () => {
    const hits = matchClosures(geom, [closure({ mode: 'motor' }), closure({ mode: 'bicycle' })], winter, 'cycling')
    expect(hits).toHaveLength(1)
    expect(hits[0].level).toBe('closed')
  })
})
