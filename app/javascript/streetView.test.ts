import { describe, it, expect } from 'vitest'
import { streetViewUrl } from './streetView'

describe('streetViewUrl', () => {
  it('vise le panorama le plus proche du point', () => {
    expect(streetViewUrl(46.5, 6.1))
      .toBe('https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=46.5,6.1')
  })

  it('oriente la caméra quand un cap est fourni', () => {
    expect(streetViewUrl(46.5, 6.1, 90)).toContain('&heading=90')
    expect(streetViewUrl(46.5, 6.1, 89.6)).toContain('&heading=90')     // arrondi
  })

  it('ramène le cap dans [0, 360[', () => {
    expect(streetViewUrl(46.5, 6.1, -90)).toContain('&heading=270')
    expect(streetViewUrl(46.5, 6.1, 450)).toContain('&heading=90')
  })

  it('omet le cap quand il n’est pas exploitable', () => {
    expect(streetViewUrl(46.5, 6.1, undefined)).not.toContain('heading')
    expect(streetViewUrl(46.5, 6.1, NaN)).not.toContain('heading')
  })
})
