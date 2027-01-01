import { describe, expect, it } from 'vitest'
import { liveActivity, liveStreams, liveStreamsFor, liveSummary } from './liveActivity'
import type { LiveSample } from './liveActivity'

// 60 s à 5 m/s puis 10 s à l'arrêt, sans capteur de puissance.
const samples: LiveSample[] = Array.from({ length: 70 }, (_, i) => [
  1000 + i, 46.9, 6.9, i === 0 ? null : 500, Math.min(i, 59) * 5, i < 60 ? 5 : 0, i < 60 ? 140 : 100, null, i < 60 ? 80 : 0,
])

describe('liveStreams', () => {
  it('met les mesures sous la forme des flux d’activité', () => {
    const streams = liveStreams(samples)
    expect(streams.time.data.slice(0, 3)).toEqual([0, 1, 2])
    expect(streams.altitude.data[0]).toBe(500)
    expect(streams.watts).toBeUndefined()
    expect(streams.grade_smooth.data).toHaveLength(70)
  })

  it('écarte la cadence à pied', () => {
    expect(liveStreamsFor(liveStreams(samples), 'trail').cadence).toBeUndefined()
    expect(liveStreamsFor(liveStreams(samples), 'ebike').cadence).toBeDefined()
  })

  it('ne rend rien sans mesure', () => {
    expect(liveStreams([])).toEqual({})
    expect(liveSummary([], {})).toBeNull()
  })
})

describe('liveSummary', () => {
  const summary = liveSummary(samples, liveStreams(samples))!

  it('distingue temps roulé et temps écoulé', () => {
    expect(summary.movingS).toBe(60)
    expect(summary.elapsedS).toBe(70)
    expect(summary.distanceM).toBe(295)
    expect(summary.maxHeartrate).toBe(140)
    expect(summary.averageCadence).toBe(80)
    expect(summary.averageWatts).toBeNull()
    expect(summary.current.heartrate).toBe(100)
  })

  it('donne une fiche d’activité', () => {
    expect(liveActivity(samples, summary).start_date).toBe(new Date(1_000_000).toISOString())
    expect(liveActivity(samples, summary).type).toBe('Ride')
    expect(liveActivity(samples, summary, 'alpine_ski').type).toBe('AlpineSki')
  })
})
