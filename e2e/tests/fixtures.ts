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
  // Filet : toute route d'API non prévue répond 404 (enregistré en premier = prioritaire en dernier).
  await page.route(/127\.0\.0\.1:\d+\/(api|strava|preferences)\//, (r) => r.fulfill(json({}, 404)))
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
  await page.route('**/api/{pois,heatmap,road_closures,weather,ski_network,named_segments}*', (r) => r.fulfill(json({})))
  // Prévision figée autour de l'horloge des tests : la pastille météo du départ.
  const hours = Array.from({ length: 48 }, (_, i) => Date.parse('2026-06-20T00:00:00Z') / 1000 + i * 3600)
  const every = (v: number) => hours.map(() => v)
  await page.route('**/api/route_wind*', (r) => r.fulfill(json({ series: [
    { times: hours, speed: every(12), direction: every(230), temp: every(18), precip: every(0), code: every(2) },
  ] })))
  await page.route('**/preferences/chart_layouts*', (r) => r.fulfill(json({})))
}

// ─── Analyse d'activité ──────────────────────────────────────────────────────
// Sortie vélo d'1 h 15 sur le tracé de référence : flux au pas de 5 s, déterministes.
function activityStreams() {
  const n = 900
  const pts = GEOMETRY
  const at = (i: number) => pts[Math.min(pts.length - 1, Math.floor((i / (n - 1)) * (pts.length - 1)))]
  const time = Array.from({ length: n }, (_, i) => i * 5)
  const distance = Array.from({ length: n }, (_, i) => Math.round((i / (n - 1)) * 28400))
  const altitude = Array.from({ length: n }, (_, i) => Math.round(at(i)[2] + 8 * Math.sin(i / 7)))
  const velocity = Array.from({ length: n }, (_, i) => +(6.2 + 1.8 * Math.sin(i / 40) + 0.6 * Math.cos(i / 9)).toFixed(2))
  const watts = Array.from({ length: n }, (_, i) => Math.round(190 + 70 * Math.sin(i / 40) + 25 * Math.cos(i / 6)))
  const hr = Array.from({ length: n }, (_, i) => Math.round(120 + 40 * (i / n) + 8 * Math.sin(i / 30)))
  const cadence = Array.from({ length: n }, (_, i) => Math.round(84 + 9 * Math.sin(i / 25)))
  const latlng = Array.from({ length: n }, (_, i) => [at(i)[1], at(i)[0]])
  const wrap = (data: number[] | number[][]) => ({ data })
  return { time: wrap(time), distance: wrap(distance), altitude: wrap(altitude), velocity_smooth: wrap(velocity),
    watts: wrap(watts), heartrate: wrap(hr), cadence: wrap(cadence), latlng: wrap(latlng) }
}

const ACTIVITY = {
  id: 1, source: 'fit', tss: 78, tss_source: 'power', intensity_factor: 0.78, normalized_power: 214, new_distance_m: 6200,
  friends_visible: null, new_ranges: [], filename: 'sortie.fit', name: 'Sortie Chaumont', type: 'Ride', sport_type: 'Ride',
  start_date: '2026-06-14T07:30:00Z', start_date_local: '2026-06-14T09:30:00Z', distance: 28400, moving_time: 4440,
  elapsed_time: 4500, total_elevation_gain: 710, average_speed: 6.4, max_speed: 11.2, average_heartrate: 141, max_heartrate: 172,
  average_watts: 198, max_watts: 612, average_cadence: 85, max_cadence: 110, start_latlng: [46.9918, 6.9293],
  end_latlng: [47.048, 6.98], created_at: '2026-06-14T12:00:00Z', stream_exclusions: {}, strava_upload_status: null,
  strava_upload_error: null, strava_activity_id: null, strava_can_upload: false, strava_linked: false, laps: [], swim: null,
}

export async function mockActivity(page: Page) {
  await mockBackend(page)
  await page.route('**/api/imported_activities/1', (r) => r.fulfill(json({ activity: ACTIVITY })))
  await page.route('**/api/imported_activities/1/streams', (r) => r.fulfill(json({ streams: activityStreams(), stream_exclusions: {}, ignored_streams: {} })))
  // Même forme que `TrainingLoad.zones_for_activity`.
  const channel = (bounds: number[], shares: number[]) => ({
    total_seconds: 4440,
    zones: shares.map((pct, i) => ({ zone: `z${i + 1}`, pct, seconds: Math.round((4440 * pct) / 100), lo: bounds[i], hi: bounds[i + 1] ?? null })),
  })
  await page.route('**/api/imported_activities/1/zones', (r) => r.fulfill(json({ ftp: 260, lthr: 168, recent: null,
    power: channel([0, 143, 195, 234, 273, 312, 390], [12, 38, 24, 16, 6, 3, 1]),
    hr: channel([0, 130, 148, 160, 172], [20, 45, 22, 11, 2]) })))
}

export async function openActivity(page: Page, opts: { theme?: 'light' | 'dark'; lang?: 'fr' | 'en' } = {}) {
  await mockActivity(page)
  const q = new URLSearchParams({ c: 'ActivityDetail', props: JSON.stringify({ activityId: 1, source: 'imported' }) })
  if (opts.theme) q.set('theme', opts.theme)
  if (opts.lang) q.set('lang', opts.lang)
  await page.goto(`/e2e/harness/index.html?${q}`)
  await page.locator('canvas').first().waitFor({ state: 'visible' })
  await page.waitForLoadState('networkidle')
  await page.waitForTimeout(1500) // animations Chart.js et fitBounds de la carte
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
  if (opts.route !== false) await page.locator('.departure-weather').first().waitFor({ state: 'attached' })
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
