import { test as base, expect, type Page } from '@playwright/test'
import { deflateSync } from 'node:zlib'

// Tuile terrarium 256×256 à altitude constante (600 m : R*256 + G + B/256 − 32768).
function crc32(buf: Buffer) {
  let crc = 0xffffffff
  for (const b of buf) {
    crc ^= b
    for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
  }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function solidPng(w: number, h: number, px: number[]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => px).flat())])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// Relief fictif mais continu d'une tuile à l'autre : monte avec la latitude (430 → 1130 m
// de Neuchâtel à Chaumont), avec un peu de relief en dents de scie.
function terrariumTile(z: number, x: number, y: number): Buffer {
  const n = 2 ** z
  const rows: Buffer[] = []
  for (let j = 0; j < 256; j++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + j / 256)) / n))) * 180) / Math.PI
    const bytes = [0]
    for (let i = 0; i < 256; i++) {
      const lng = ((x + i / 256) / n) * 360 - 180
      const m = 430 + Math.min(1, Math.max(0, (lat - 46.99) / 0.058)) * 700 + 30 * Math.sin(lng * 600) * Math.cos(lat * 500)
      const v = Math.round((m + 32768) * 256)
      bytes.push(Math.floor(v / 65536), Math.floor(v / 256) % 256, v % 256, 255)
    }
    rows.push(Buffer.from(bytes))
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(256, 0); ihdr.writeUInt32BE(256, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
const tileCache = new Map<string, Buffer>()

// Tracé de référence : Neuchâtel → Chaumont, avec un profil d'altitude déterministe.
export const WAYPOINTS = [
  { lng: 6.9293, lat: 46.9918 },
  { lng: 6.9560, lat: 47.0160 },
  { lng: 6.9800, lat: 47.0480 },
]

function lerp(a: number, b: number, t: number) { return a + (b - a) * t }

export function leg(from: [number, number], to: [number, number], n = 40, e0 = 430, e1 = 1100): [number, number, number][] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n
    const wobble = Math.sin(t * Math.PI * 4) * 0.0006
    return [lerp(from[0], to[0], t) + wobble, lerp(from[1], to[1], t), Math.round(lerp(e0, e1, t) + Math.sin(t * 9) * 25)]
  })
}

const GEOMETRY = [
  ...leg([WAYPOINTS[0].lng, WAYPOINTS[0].lat], [WAYPOINTS[1].lng, WAYPOINTS[1].lat], 40, 430, 700),
  ...leg([WAYPOINTS[1].lng, WAYPOINTS[1].lat], [WAYPOINTS[2].lng, WAYPOINTS[2].lat], 40, 700, 1100).slice(1),
]

const ROUTE = {
  id: 1, name: 'Neuchâtel – Chaumont', distance_m: 9800, elevation_gain_m: 690, elevation_loss_m: 20,
  profile: 'preset-cycling-trekking', activity: 'cycling', avg_speed_kmh: 18, duration_factor: 1,
  share_token: null, share_map_style: null, preview_segments: [], countries: ['CH'], map_polyline: null,
  updated_at: '2026-01-01T00:00:00Z',
  waypoints: WAYPOINTS, geometry: GEOMETRY, voice_hints: [], pois: [], markers: [], climb_names: [], accepted_uturns: [],
}

const BLANK_STYLE = {
  version: 8, name: 'blank',
  sources: {},
  layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#e4e9df' } }],
}
const PNG_1PX = solidPng(1, 1, [0, 0, 0, 0])
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })

// Rend la page déterministe : aucun réseau externe (fonds de carte → fond uni), BRouter et
// l'API Rails simulés. Une requête d'API non prévue répond 404 `{}` pour ne jamais bloquer.
export async function mockBackend(page: Page) {
  // Horloge figée : l'heure de départ, « demain 9 h », le soleil… dépendent de la date.
  await page.clock.setFixedTime(new Date('2026-06-20T07:00:00Z'))
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => {
    const url = r.request().url()
    const t = url.match(/terrarium\/(\d+)\/(\d+)\/(\d+)\.png/)
    if (t) {
      if (!tileCache.has(url)) tileCache.set(url, terrariumTile(+t[1], +t[2], +t[3]))
      return r.fulfill({ status: 200, contentType: 'image/png', body: tileCache.get(url)! })
    }
    if (/\.json(\?|$)|style/.test(url) && !/\.(png|jpe?g|webp|pbf|mvt)/.test(url)) return r.fulfill(json(BLANK_STYLE))
    if (/\.(png|jpe?g|webp)(\?|$)/.test(url)) return r.fulfill({ status: 200, contentType: 'image/png', body: PNG_1PX })
    return r.fulfill({ status: 204 })
  })
  await page.route('**/brouter?*', (r) => {
    const lonlats = new URL(r.request().url()).searchParams.get('lonlats') ?? ''
    const [a, b] = lonlats.split('|').map((p) => p.split(',').map(Number) as [number, number])
    const coordinates = leg(a, b)
    return r.fulfill(json({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { 'track-length': '4900', messages: [] }, geometry: { type: 'LineString', coordinates } }] }))
  })
  await page.route('**/api/routes/1', (r) => r.fulfill(json({ route: ROUTE })))
  await page.route('**/api/routes', (r) => r.fulfill(json({ routes: [] })))
  await page.route('**/api/speed_model*', (r) => r.fulfill(json({}, 404)))
  await page.route('**/api/routing_profiles*', (r) => r.fulfill(json([])))
  await page.route('**/api/geocode/places*', (r) => r.fulfill(json([])))
  await page.route('**/api/{pois,heatmap,road_closures,route_wind,weather,ski_network,named_segments}*', (r) => r.fulfill(json({})))
  await page.route('**/preferences/chart_layouts*', (r) => r.fulfill(json({})))
}

// Attend que le créateur soit réellement posé : carte chargée, puis réseau et animations calmes.
export async function openBuilder(page: Page, opts: { route?: boolean; theme?: 'light' | 'dark'; lang?: 'fr' | 'en' } = {}) {
  await mockBackend(page)
  const q = new URLSearchParams()
  if (opts.route !== false) q.set('route', '1')
  if (opts.theme) q.set('theme', opts.theme)
  if (opts.lang) q.set('lang', opts.lang)
  await page.goto(`/e2e/harness/index.html?${q}`)
  await page.locator('.maplibregl-canvas').first().waitFor({ state: 'visible' })
  await page.waitForLoadState('networkidle')
  // Laisse la carte finir son fitBounds / ses transitions avant la capture.
  await page.waitForFunction(() => !document.querySelector('.maplibregl-map.maplibregl-map-moving')).catch(() => {})
  await page.waitForTimeout(800)
}

export const test = base.extend<{ errors: string[] }>({
  errors: async ({ page }, use) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await use(errors)
  },
})
export { expect }
