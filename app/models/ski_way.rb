# Piste de descente ou remontée mécanique d'OpenStreetMap, rechargée par `poi-sync`
# (deploy/osm-pois/ski.sh) dans la base `osm`. `category` : `piste` | `lift` ; `kind` : la
# difficulté (`easy`, `intermediate`…) ou le type de remontée. `coords` : JSON [[lng, lat], …].
class SkiWay < OsmRecord
  self.table_name = "ski_ways"
  self.primary_key = nil

  MAX_RESULTS = 20_000

  scope :overlapping, ->(south, west, north, east) {
    where("max_lat >= ? AND min_lat <= ? AND max_lng >= ? AND min_lng <= ?", south, north, west, east)
      .limit(MAX_RESULTS)
  }
end
