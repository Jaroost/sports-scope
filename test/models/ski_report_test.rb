require "test_helper"

class SkiReportTest < ActiveSupport::TestCase
  setup do
    @user = User.create!(email: "ski-#{SecureRandom.hex(4)}@example.com",
                         keycloak_uid: "kc-ski-#{SecureRandom.hex(4)}")
  end

  # Une descente de 600 m de long, à `speed` m/s.
  def outing(started_at, speed)
    time = (0..(600 / speed)).to_a
    @user.imported_activities.create!(
      name: "Ski", activity_type: "AlpineSki", started_at: started_at,
      streams: {
        "time" => { "data" => time }, "distance" => { "data" => time.map { |t| t * speed } },
        "altitude" => { "data" => time.map { |t| 2000 - t * speed * 0.3 } },
        "latlng" => { "data" => time.map { |t| [ 46.0 + t * speed * 0.000009, 7.0 ] } }
      }
    )
  end

  # Sans base des pistes (voir TourReportTest).
  def without_piste_catalog
    saved = { SkiAnalysis => :way_index, SkiReport => :catalog? }.map { |mod, name| [ mod, name, mod.method(name) ] }
    SkiAnalysis.define_singleton_method(:way_index) { |_| nil }
    SkiReport.define_singleton_method(:catalog?) { false }
    yield
  ensure
    saved&.each { |mod, name, original| mod.define_singleton_method(name, original) }
  end

  test "tient les records et le meilleur temps d'une descente" do
    fast = outing(Time.zone.local(2026, 1, 10, 9), 10)
    mine = outing(Time.zone.local(2026, 12, 20, 9), 6)

    report = without_piste_catalog { SkiReport.new(@user).for(mine, "imported") }

    best = report[:runBests][1]
    assert_equal [ fast.id.to_s, false ], best.values_at(:id, :current)
    assert_equal fast.id.to_s, report[:records][:all][:maxSpeed][:id]
    assert_equal mine.id.to_s, report[:records][:season][:maxSpeed][:id]
    assert_equal({ today: [], season: 0, all: 0 }, report[:domain])
  end

  test "compte les pistes parcourues et signale les nouvelles" do
    entry = lambda do |id, day, *pistes|
      SkiReport::Entry.new("imported", id, "Ski", Time.zone.local(2026, 1, day),
                           { "runs" => [ { "index" => 1, "pistes" => pistes } ] })
    end
    piste = ->(ref, lat) { { "name" => nil, "ref" => ref, "difficulty" => "easy", "at" => [ lat, 7.0 ] } }
    report = SkiReport.new(@user)
    # Même numéro 40 km plus loin : une autre piste.
    report.instance_variable_set(:@entries, [ entry.("2", 2, piste.("1", 46.0), piste.("1", 46.4)),
                                              entry.("1", 1, piste.("1", 46.001)) ])

    domain = report.domain("imported", "2")

    assert_equal [ false, true ], domain[:today].map { |p| p["new"] }
    assert_equal 2, domain[:all]
  end
end
