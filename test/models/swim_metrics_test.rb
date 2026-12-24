require "test_helper"

class SwimMetricsTest < ActiveSupport::TestCase
  def streams(times, distances, extra = {})
    { "time" => { "data" => times }, "distance" => { "data" => distances } }.merge(extra)
  end

  test "meilleurs temps, repos au mur compris" do
    # 100 m à 1 m/s, 30 s de pause, puis 100 m à 1,25 m/s.
    bests = SwimMetrics.best_times(streams([0, 100, 130, 210], [0, 100, 100, 200]))
    assert_equal 40.0, bests["50"]
    assert_equal 80.0, bests["100"]
    assert_equal 210.0, bests["200"]
    assert_nil bests["400"]
  end

  test "pas de record en eau libre ni sur une vitesse impossible" do
    gps = { "latlng" => { "data" => [[46.0, 6.0]] } }
    assert_empty SwimMetrics.best_times(streams([0, 100], [0, 100], gps))
    assert_empty SwimMetrics.best_times(streams([0, 5], [0, 100]))
  end

  test "CSS depuis les 200 et 400 m, bornée" do
    assert_equal 100.0, SwimMetrics.css_from(180, 380)
    assert_nil SwimMetrics.css_from(180, 181)
    assert_nil SwimMetrics.css_from(nil, 380)
  end

  test "TSS à l'allure : une heure à la CSS vaut 100" do
    row = { "activity_type" => "Swim", "moving_time_s" => 3600, "distance_m" => 3600.0, "average_heartrate" => 150 }
    result = TrainingLoad.activity_tss(row, ftp: nil, lthr: 160, css: 100.0)
    assert_equal "pace", result[:source]
    assert_in_delta 100.0, result[:tss], 0.1
    assert_equal "hr", TrainingLoad.activity_tss(row, ftp: nil, lthr: 160)[:source]
  end
end
