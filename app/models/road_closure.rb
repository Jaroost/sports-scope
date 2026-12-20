# Fermeture saisonnière d'une voie OSM, rechargée par `poi-sync` (deploy/osm-pois/ski.sh,
# `closures_network`) dans la base `osm`.
#
# `mode` : à qui elle s'applique — `access` (tous), `vehicle`, `bicycle`, `foot`, `motor`
# (véhicules à moteur seulement) ou `seasonal` (OSM dit « d'été » / « d'hiver » sans dates).
# La période va du `from_month`/`from_day` au `to_month`/`to_day` inclus, à cheval sur la fin
# d'année quand le début est après la fin. `approx` : dates estimées, non relevées dans OSM.
# `coords` : JSON [[lng, lat], …].
class RoadClosure < OsmRecord
  self.table_name = "road_closures"
  self.primary_key = nil

  MAX_RESULTS = 20_000

  scope :overlapping, ->(south, west, north, east) {
    where("max_lat >= ? AND min_lat <= ? AND max_lng >= ? AND min_lng <= ?", south, north, west, east)
      .limit(MAX_RESULTS)
  }
end
