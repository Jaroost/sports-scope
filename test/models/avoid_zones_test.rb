require "test_helper"

class AvoidZonesTest < ActiveSupport::TestCase
  test "garde les zones valides et borne le rayon" do
    zones = AvoidZones.sanitize([
      { "id" => "a", "name" => " Carrefour ", "lng" => "6.9", "lat" => 46.9, "radius_m" => 99_999 },
      { "id" => "b", "lng" => 6.9, "lat" => 46.9, "radius_m" => "x", "autre" => 1 }
    ])

    assert_equal [ 2000, 100 ], zones.map { |z| z["radius_m"] }
    assert_equal "Carrefour", zones.first["name"]
    assert_equal %w[id name lng lat radius_m], zones.last.keys
  end

  test "écarte les coordonnées absentes, hors bornes et les doublons" do
    zones = AvoidZones.sanitize([ "x", { "lng" => 200, "lat" => 1 }, { "lat" => 1 },
                                  { "id" => "a", "lng" => 1, "lat" => 1 }, { "id" => "a", "lng" => 2, "lat" => 2 } ])

    assert_equal [ "a" ], zones.map { |z| z["id"] }
  end
end
