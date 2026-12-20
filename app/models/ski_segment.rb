# Tronçon d'un réseau de pistes, rechargé par `poi-sync` (deploy/osm-pois/ski.sh) dans la
# base `osm`. `kind` : `ski` (swisstopo), `snowshoe` (swisstopo) ou `nordic` (OSM).
#
# `direction` : sens recommandé par rapport à la ligne, tracée de la vallée vers le sommet
# (0 les deux, 1 ou 10 montée, 2 ou 20 descente). `coords` : JSON [[lng, lat], …].
class SkiSegment < OsmRecord
  self.table_name = "ski_segments"
  self.primary_key = nil

  MAX_RESULTS = 8_000

  # Tronçons dont l'emprise recoupe la bbox.
  KINDS = %w[ski snowshoe nordic].freeze

  scope :overlapping, ->(south, west, north, east, kind = "ski") {
    where(kind: kind).where("max_lat >= ? AND min_lat <= ? AND max_lng >= ? AND min_lng <= ?", south, north, west, east)
      .limit(MAX_RESULTS)
  }
end
