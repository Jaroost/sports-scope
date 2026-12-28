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
