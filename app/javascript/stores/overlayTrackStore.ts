// Tracé d'une AUTRE sortie, superposé à celui de l'activité affichée : demandé depuis
// l'historique d'un segment (`SegmentEfforts`), dessiné par `ActivityMapCard`. Un seul
// à la fois.
import { ref, shallowRef } from 'vue'
import type { SegmentEffort } from '../segmentTypes'

export const OVERLAY_TRACK_COLOR = '#7b2cbf'

export interface OverlayTrack {
  key: string
  name: string
  coords: [number, number][] // [lng, lat]
}

export function overlayTrackKey(effort: SegmentEffort): string {
  return `${effort.source}-${effort.external_id}`
}

class OverlayTrackStore {
  readonly track = shallowRef<OverlayTrack | null>(null)
  readonly loadingKey = ref<string | null>(null)
  readonly failedKey = ref<string | null>(null)

  // Numéro de la dernière demande : une réponse dépassée est ignorée.
  private request = 0

  async toggle(effort: SegmentEffort, label: string) {
    const key = overlayTrackKey(effort)
    const shown = this.track.value?.key === key
    this.clear()
    if (shown) return

    const request = this.request
    this.loadingKey.value = key
    try {
      const base = effort.source === 'imported' ? '/api/imported_activities' : '/strava/activities'
      const res = await fetch(`${base}/${effort.external_id}/streams`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await res.json()
      const latlng = (json.streams?.latlng?.data ?? []) as ([number, number] | null)[]
      const coords = latlng
        .filter((p): p is [number, number] => !!p)
        .map(([lat, lng]): [number, number] => [lng, lat])
      if (coords.length < 2) throw new Error('no track')
      if (request === this.request) this.track.value = { key, name: label, coords }
    } catch {
      if (request === this.request) this.failedKey.value = key
    } finally {
      if (request === this.request) this.loadingKey.value = null
    }
  }

  clear() {
    this.request += 1
    this.track.value = null
    this.loadingKey.value = null
    this.failedKey.value = null
  }
}

export const overlayTrackStore = new OverlayTrackStore()
