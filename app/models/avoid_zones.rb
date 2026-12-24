# Zones que le routage du compte évite (`users.avoid_zones`) : des disques transmis à BRouter
# (`nogos`) à chaque calcul. Ce module est la liste blanche de ce qui est enregistré.
module AvoidZones
  MAX = 100
  MIN_RADIUS_M = 20
  MAX_RADIUS_M = 2000
  DEFAULT_RADIUS_M = 100

  def self.sanitize(list)
    Array(list).filter_map { |z| zone(z) }.uniq { |z| z["id"] }.first(MAX)
  end

  def self.zone(raw)
    return unless raw.is_a?(Hash)

    lng = coordinate(raw["lng"], 180)
    lat = coordinate(raw["lat"], 90)
    return unless lng && lat

    radius = Float(raw["radius_m"], exception: false) || DEFAULT_RADIUS_M
    radius = DEFAULT_RADIUS_M unless radius.finite?
    id = raw["id"].to_s[/\A[\w-]{1,40}\z/] || SecureRandom.hex(6)
    { "id" => id, "name" => raw["name"].to_s.strip.first(60), "lng" => lng, "lat" => lat,
      "radius_m" => radius.round.clamp(MIN_RADIUS_M, MAX_RADIUS_M) }
  end
  private_class_method :zone

  def self.coordinate(value, max)
    n = Float(value, exception: false)
    n.round(6) if n&.finite? && n.abs <= max
  end
  private_class_method :coordinate
end
