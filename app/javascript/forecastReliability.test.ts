import { describe, expect, it } from 'vitest'
import { forecastReliability, HORIZON_DAYS } from './forecastReliability'

const now = new Date(2027, 0, 1, 18, 0)
const inDays = (n: number) => new Date(2027, 0, 1 + n, 9, 0)

describe('forecastReliability', () => {
  it('décroît avec l’éloignement', () => {
    const percents = Array.from({ length: HORIZON_DAYS + 1 }, (_, n) => {
      const r = forecastReliability(inDays(n), now)
      return r.kind === 'forecast' ? r.percent : NaN
    })
    expect(percents[0]).toBe(95)
    percents.slice(1).forEach((p, i) => expect(p).toBeLessThanOrEqual(percents[i]))
  })

  it('dit à partir de quand une date lointaine sera prévue', () => {
    expect(forecastReliability(inDays(30), now)).toEqual({ kind: 'beyond', from: '2027-01-16' })
  })

  it('ne note pas un jour passé', () => {
    expect(forecastReliability(inDays(-1), now)).toEqual({ kind: 'past' })
  })
})
