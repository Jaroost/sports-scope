# Bulletin d'avalanche du SLF à une position (bloc `avalanche` de l'appli compagnon).
# GeoJSON CAAML public, gardé en cache : il n'est publié que deux fois par jour.
# Suisse et Liechtenstein seulement.
class AvalancheBulletin
  URL = "https://aws.slf.ch/api/bulletin/caaml/fr/geojson".freeze
  CACHE_KEY = "avalanche_bulletin_v1".freeze
  CACHE_TTL = 30.minutes
  LEVELS = %w[low moderate considerable high very_high].freeze

  class << self
    # nil : bulletin indisponible. `{ covered: false }` : aucune région ne couvre le point
    # (hors Suisse, ou pas de bulletin en vigueur — l'été).
    def at(lat, lng, now: Time.current)
      features = fetch
      return nil unless features

      found = features.select { |f| current?(f["properties"], now) && covers?(f["geometry"], lng, lat) }
      summary(found.map { |f| f["properties"] })
    end

    def summary(bulletins)
      ratings = bulletins.flat_map { |b| Array(b["dangerRatings"]) }
      top = ratings.max_by { |r| LEVELS.index(r["mainValue"]).to_i }
      level = top && LEVELS.index(top["mainValue"])
      return { covered: false } unless level

      {
        covered: true,
        level: level + 1,
        subdivision: top.dig("customData", "CH", "subdivision"),
        region: bulletins.first.dig("regions", 0, "name"),
        validUntil: bulletins.filter_map { |b| b.dig("validTime", "endTime") }.max,
        problems: bulletins.flat_map { |b| Array(b["avalancheProblems"]) }.map { |p| problem(p) }.uniq
      }
    end

    def covers?(geometry, lng, lat)
      polygons = case geometry&.dig("type")
      when "Polygon" then [ geometry["coordinates"] ]
      when "MultiPolygon" then geometry["coordinates"]
      else []
      end
      # Anneau extérieur moins les trous : un nombre impair d'anneaux contient le point.
      polygons.any? { |rings| rings.count { |ring| in_ring?(ring, lng, lat) }.odd? }
    end

    private

    def in_ring?(ring, x, y)
      inside = false
      ring.each_cons(2) do |(x1, y1), (x2, y2)|
        inside = !inside if (y1 > y) != (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1
      end
      inside
    end

    def problem(raw)
      {
        type: raw["problemType"],
        # "treeline" et autres bornes non chiffrées : ignorées.
        above: Integer(raw.dig("elevation", "lowerBound").to_s, exception: false),
        below: Integer(raw.dig("elevation", "upperBound").to_s, exception: false),
        aspects: Array(raw["aspects"])
      }
    end

    def current?(properties, now)
      ends = properties&.dig("validTime", "endTime")
      !ends || Time.iso8601(ends) > now
    rescue ArgumentError
      true
    end

    def fetch
      Rails.cache.fetch(CACHE_KEY, expires_in: CACHE_TTL, skip_nil: true) do
        response = Faraday.get(URL) { |r| r.options.timeout = 10 }
        JSON.parse(response.body)["features"] if response.success?
      end
    rescue Faraday::Error, JSON::ParserError => e
      Rails.logger.warn("[avalanche] fetch failed: #{e.message}")
      nil
    end
  end
end
