import { describe, it, expect, beforeEach } from 'vitest'
import { DRAFT_MAX_AGE_MS, draftKey, readDraft, sameDraftContent, writeDraft, type RouteDraftData } from './routeDraft'

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v) },
    removeItem: (k: string) => { map.delete(k) },
  } as unknown as Storage
}

const data = (over: Partial<RouteDraftData> = {}): RouteDraftData => ({
  name: 'Tour', avgSpeed: null, sport: 'cycling', profile: 'p',
  waypoints: [{ lng: 6, lat: 46 }], markers: [], climbNames: [], acceptedUturns: [], ...over,
})

describe('routeDraft', () => {
  let storage: Storage
  const key = draftKey('1', null)
  beforeEach(() => { storage = memoryStorage() })

  it('sépare les comptes et les itinéraires', () => {
    expect(new Set([draftKey('1', null), draftKey('2', null), draftKey('1', 5)]).size).toBe(3)
  })

  it('relit ce qui a été écrit', () => {
    writeDraft(storage, key, data(), 1000)
    expect(readDraft(storage, key, 2000)).toEqual({ savedAt: 1000, data: data() })
  })

  it('efface un brouillon vidé', () => {
    writeDraft(storage, key, data())
    writeDraft(storage, key, data({ waypoints: [] }))
    expect(readDraft(storage, key)).toBeNull()
  })

  it('oublie un brouillon périmé ou illisible', () => {
    writeDraft(storage, key, data(), 0)
    expect(readDraft(storage, key, DRAFT_MAX_AGE_MS + 1)).toBeNull()
    storage.setItem(key, '{')
    expect(readDraft(storage, key)).toBeNull()
  })

  it('compare le contenu sans la vitesse', () => {
    expect(sameDraftContent(data(), data({ avgSpeed: 30 }))).toBe(true)
    expect(sameDraftContent(data(), data({ name: 'Autre' }))).toBe(false)
  })
})
