require "test_helper"

class TourReportTest < ActiveSupport::TestCase
  setup do
    @user = User.create!(email: "tour-#{SecureRandom.hex(4)}@example.com",
                        keycloak_uid: "kc-tour-#{SecureRandom.hex(4)}")
  end

  def outing(started_at, bpm)
    time = (0..1800).to_a
    @user.imported_activities.create!(
      name: "Rando", activity_type: "BackcountrySki", started_at: started_at,
      streams: {
        "time" => { "data" => time }, "altitude" => { "data" => time.map { |t| 1500 + t * 0.25 } },
        "distance" => { "data" => time.map { |t| t * 0.9 } }, "heartrate" => { "data" => time.map { bpm } }
      }
    )
  end

  # Sans base des pistes : la charger ici ferait échouer les tests voisins (la base `osm`
  # n'est pas dupliquée pour les processus parallèles).
  def without_piste_catalog
    saved = { SkiAnalysis => :way_index, SkiReport => :catalog? }.map { |mod, name| [ mod, name, mod.method(name) ] }
    SkiAnalysis.define_singleton_method(:way_index) { |_| nil }
    SkiReport.define_singleton_method(:catalog?) { false }
    yield
  ensure
    saved&.each { |mod, name, original| mod.define_singleton_method(name, original) }
  end

  test "compare les passages d'une même descente, lente comprise" do
    time = (0..600).to_a
    data = {
      "time" => { "data" => time }, "distance" => { "data" => time.map { |t| t * 2.0 } },
      "altitude" => { "data" => time.map { |t| 2000 - t * 0.3 } },
      "latlng" => { "data" => time.map { |t| [ 46.0 + t * 0.000018, 7.0 ] } }
    }
    first, second = [ 1, 2 ].map do |day|
      @user.imported_activities.create!(name: "R", activity_type: "BackcountrySki",
                                        started_at: Time.zone.local(2026, 1, day, 9), streams: data)
    end

    report = without_piste_catalog { TourReport.new(@user).for(second, "imported") }

    assert_in_delta 2, report[:analysis]["legs"].first["maxSpeed"], 0.1
    assert_equal [ second.id.to_s, first.id.to_s ], report[:history][1].map { |p| p[:id] }
    assert_equal [ true, false ], report[:history][1].map { |p| p[:current] }
  end

  test "compare l'efficacité d'une sortie aux autres et cumule la saison" do
    outing(Time.zone.local(2026, 1, 10, 9), 150)
    mine = outing(Time.zone.local(2026, 12, 20, 9), 130)

    report = TourReport.new(@user).for(mine, "imported")

    assert_equal "2026-27", report[:season]
    assert_equal %w[2026-27 2025-26], report[:seasons].map { |s| s[:season] }
    assert_equal [ true, false ], report[:outings].map { |o| o[:current] }
    assert_operator report[:outings][0][:efficiency], :>, report[:outings][1][:efficiency]
    assert_equal TourAnalysis::VERSION, mine.reload.tour_analysis["version"]
  end
end
