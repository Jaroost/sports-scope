require "test_helper"

class TripSyncTest < ActiveSupport::TestCase
  setup do
    @user = User.create!(email: "trip-#{SecureRandom.hex(4)}@example.com", keycloak_uid: "kc-#{SecureRandom.hex(4)}")
  end

  # Ligne est-ouest : un sommet tous les ~76 m, les points d'étape aux index 0, 10, 20, 30.
  def geometry
    (0..30).map { |i| [ 7.0 + i * 0.001, 47.0, 500.0 + i ] }
  end

  def waypoints(*stages)
    [ 0, 10, 20, 30 ].each_with_index.map do |g, i|
      w = { "lng" => geometry[g][0], "lat" => 47.0 }
      stages[i] ? w.merge("stage" => stages[i]) : w
    end
  end

  def trip(wps = waypoints({ "key" => "a", "date" => "2027-05-01" }, nil, { "key" => "b", "date" => "2027-05-03" }))
    master = @user.routes.create!(name: "Tour", waypoints: wps, geometry: geometry, distance_m: 2300.0,
                                  climb_names: [ { "lng" => 7.025, "lat" => 47.0, "km" => 1.9, "name" => "Col" } ],
                                  markers: [ { "kind" => "parking", "lng" => 7.0, "lat" => 47.001 } ])
    TripSync.split(master, [ 20 ])
    master
  end

  test "un jour par tranche, avec son tracé et sa sortie prévue" do
    first, second = trip.days.to_a

    assert_equal [ "Tour · Day 1", "Tour · Day 2" ], [ first, second ].map(&:name)
    assert_equal [ 21, 11 ], [ first.geometry.size, second.geometry.size ]
    assert_equal [ 3, 2 ], [ first.waypoints.size, second.waypoints.size ]
    assert_nil first.waypoints.last["stage"]
    assert_empty first.climb_names
    assert_in_delta 0.38, second.climb_names.first["km"], 0.05
    assert_equal 1, first.markers.size
    assert_equal [ Date.new(2027, 5, 1), Date.new(2027, 5, 3) ], PlannedRide.order(:planned_on).pluck(:planned_on)
  end

  test "le jour garde son identifiant et son lien d'un enregistrement à l'autre" do
    master = trip
    before = master.days.map { |d| [ d.id, d.share_token ] }
    TripSync.split(master, [ 20 ])

    assert_equal before, master.days.reload.map { |d| [ d.id, d.share_token ] }
  end

  test "découper puis recomposer ne change rien" do
    master = trip
    before = master.reload.attributes.slice("waypoints", "geometry", "markers")
    TripSync.merge(master.days.first)
    master.reload

    assert_equal before, master.attributes.slice("waypoints", "geometry", "markers")
    assert_in_delta 1.9, master.climb_names.first["km"], 0.05
  end

  test "un point ajouté dans un jour remonte dans le voyage" do
    master = trip
    day = master.days.last
    day.update!(waypoints: [ day.waypoints.first, { "lng" => 7.025, "lat" => 47.0 }, day.waypoints.last ])
    TripSync.merge(day)

    assert_equal 5, master.reload.waypoints.size
    assert_equal %w[a b], master.waypoints.filter_map { |w| w.dig("stage", "key") }
  end

  test "retirer le jalon supprime les jours et leurs sorties prévues" do
    master = trip
    master.update!(waypoints: waypoints)
    TripSync.split(master, [])

    assert_empty master.days.reload
    assert_equal 0, PlannedRide.count
  end

  test "un jalon sur le dernier point attend son tracé" do
    master = @user.routes.create!(name: "Tour", waypoints: waypoints({ "key" => "a" }, nil, nil, { "key" => "b" }),
                                  geometry: geometry)
    TripSync.split(master, [ 30 ])

    assert_equal [ "a" ], master.days.map(&:stage_key)
    TripSync.merge(master.days.first)
    assert_equal "b", master.reload.waypoints.last.dig("stage", "key")
  end

  test "deux jours ne partagent pas une date" do
    assert_raises(TripSync::Invalid) do
      trip(waypoints({ "key" => "a", "date" => "2027-05-03" }, nil, { "key" => "b", "date" => "2027-05-03" }))
    end
  end
end
