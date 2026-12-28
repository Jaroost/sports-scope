import { describe, expect, it } from 'vitest'
import { detectRideEfforts } from './rideEfforts'

const ride = { sport_type: 'Ride' }

// Flux à 1 Hz construit à partir de blocs [durée en s, valeur].
function streams(key: 'watts' | 'heartrate', blocks: [number, number][]) {
  const values = blocks.flatMap(([s, v]) => Array<number>(s).fill(v))
  return { time: { data: values.map((_, i) => i) }, [key]: { data: values } }
}

const types = (r: ReturnType<typeof detectRideEfforts>) => r!.efforts.map((e) => e.type)

describe('detectRideEfforts', () => {
  it('repère un sprint court et un bloc au seuil', () => {
    const r = detectRideEfforts(
      streams('watts', [[600, 150], [10, 800], [600, 150], [720, 245], [600, 150]]), ride, { ftp: 250 },
    )
    expect(types(r)).toEqual(['sprint', 'threshold'])
    expect(r!.efforts[0].maxPower).toBe(800)
    expect(r!.efforts[1].pct).toBe(98)
    expect(r!.efforts[1].duration).toBeGreaterThanOrEqual(700)
  })

  it('liste les répétitions VO2max sans les doubler d\'un bloc englobant', () => {
    const reps: [number, number][] = []
    for (let i = 0; i < 5; i++) reps.push([240, 280], [60, 150])
    const r = detectRideEfforts(streams('watts', [[600, 150], ...reps, [600, 150]]), ride, { ftp: 250 })
    expect(types(r)).toEqual(['vo2max', 'vo2max', 'vo2max', 'vo2max', 'vo2max'])
  })

  it('ne reliste pas à part les pointes d\'un bloc VO2max', () => {
    const r = detectRideEfforts(
      streams('watts', [[600, 150], [100, 280], [60, 312], [140, 280], [600, 150]]), ride, { ftp: 250 },
    )
    expect(types(r)).toEqual(['vo2max'])
  })

  it('liste les 4 × 6 min d\'une séance seuil', () => {
    const reps: [number, number][] = []
    for (let i = 0; i < 4; i++) reps.push([360, 245], [180, 130])
    const s = [[600, 150], ...reps, [600, 150]] as [number, number][]
    expect(types(detectRideEfforts(streams('watts', s), ride, { ftp: 250 })))
      .toEqual(['threshold', 'threshold', 'threshold', 'threshold'])
  })

  it('rend un rapport vide sur une sortie facile', () => {
    const r = detectRideEfforts(streams('watts', [[1800, 150]]), ride, { ftp: 250 })
    expect(r!.efforts).toEqual([])
    expect(r!.secondsAbove).toBe(0)
  })

  it('sans puissance, s\'en tient au seuil et au tempo par le cardio', () => {
    const r = detectRideEfforts(
      streams('heartrate', [[600, 130], [600, 165], [600, 130]]), ride, { ftp: 250, lthr: 170 },
    )
    expect(r!.basis).toBe('heartrate')
    expect(types(r)).toEqual(['threshold'])
  })

  it('ne s\'applique ni hors vélo ni sans seuil', () => {
    const s = streams('watts', [[1800, 150]])
    expect(detectRideEfforts(s, { sport_type: 'Run' }, { ftp: 250 })).toBeNull()
    expect(detectRideEfforts(s, ride, {})).toBeNull()
  })
})
