// Les pistes de descente alentour sur la carte de navigation, à la couleur de leur difficulté.
import type { GeoJSONSource, Map as MapLibreMap, ExpressionSpecification } from 'maplibre-gl'
import { pisteColor } from './skiRuns'
import type { PisteWay } from './skiPisteNow'

const SOURCE = 'nav-ski-pistes'
const CASING = 'nav-ski-pistes-casing'
const LINE = 'nav-ski-pistes'

export function pisteFeatures(ways: PisteWay[]) {
  return {
    type: 'FeatureCollection' as const,
    features: ways.map((way) => ({
      type: 'Feature' as const,
      properties: { color: pisteColor(way.difficulty) },
      geometry: { type: 'LineString' as const, coordinates: way.coords },
    })),
  }
}

/**
 * Pose, met à jour ou replace les couches (idempotent : un changement de fond les efface).
 * `beforeId` : la couche sous laquelle rester, pour ne jamais couvrir le tracé.
 */
export function drawSkiPistes(
  map: MapLibreMap,
  ways: PisteWay[],
  width: (px: number) => ExpressionSpecification,
  beforeId?: string,
) {
  const source = map.getSource(SOURCE) as GeoJSONSource | undefined
  if (!source && !ways.length) return
  if (source) source.setData(pisteFeatures(ways))
  else map.addSource(SOURCE, { type: 'geojson', data: pisteFeatures(ways) })

  const layout = { 'line-join': 'round' as const, 'line-cap': 'round' as const }
  if (!map.getLayer(CASING)) {
    map.addLayer({ id: CASING, type: 'line', source: SOURCE, layout, paint: { 'line-color': '#ffffff', 'line-width': width(7), 'line-opacity': 0.8 } }, beforeId)
  } else if (beforeId) map.moveLayer(CASING, beforeId)
  if (!map.getLayer(LINE)) {
    map.addLayer({ id: LINE, type: 'line', source: SOURCE, layout, paint: { 'line-color': ['get', 'color'], 'line-width': width(4), 'line-opacity': 0.9 } }, beforeId)
  } else if (beforeId) map.moveLayer(LINE, beforeId)
}
