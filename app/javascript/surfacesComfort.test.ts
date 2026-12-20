import { describe, expect, it } from 'vitest'
import { buildWaySegments, comfortOf, wayPaintExpression } from './surfaces'
import type { EdgeClass } from './surfaces'
import type { Coord } from './routeHelpers'

// Quatre arêtes de ~760 m d'ouest en est.
const geom: Coord[] = Array.from({ length: 5 }, (_, i) => [6 + i * 0.01, 46.5, 500] as Coord)
const cls = (way: EdgeClass['way']): EdgeClass => ({ surface: 'paved', way })

describe('comfortOf', () => {
  it('vaut 1 sur des pistes et sentiers, 0 sur des routes', () => {
    expect(comfortOf(geom, [cls('cycleway'), cls('path'), cls('track'), cls('cycleway')])?.score).toBeCloseTo(1)
    expect(comfortOf(geom, [cls('road'), cls('road'), cls('road'), cls('road')])?.score).toBeCloseTo(0)
  })

  it('compte les rues pour moitié', () => {
    const c = comfortOf(geom, [cls('street'), cls('street'), cls('street'), cls('street')])!
    expect(c.score).toBeCloseTo(0.5)
    expect(c.shared).toBeCloseTo(1)
  })

  it('ignore ce qui n’est rattaché à aucune voie', () => {
    const c = comfortOf(geom, [cls('other'), cls('cycleway'), cls('other'), cls('other')])!
    expect(c.calm).toBeCloseTo(1)
    expect(comfortOf(geom, [cls('other'), cls('other'), cls('other'), cls('other')])).toBeNull()
  })
})

describe('buildWaySegments', () => {
  it('regroupe les arêtes consécutives de même type', () => {
    const f = buildWaySegments(geom.map((c) => [c[0], c[1]] as [number, number]), ['road', 'road', 'path', 'path'])
    expect(f).toHaveLength(2)
    expect(f[0].properties.way).toBe('road')
    expect(f[0].geometry.coordinates).toHaveLength(3)
    expect(f[1].properties.way).toBe('path')
  })

  it('fournit une expression de couleur par type', () => {
    expect(wayPaintExpression()[0]).toBe('match')
  })
})
