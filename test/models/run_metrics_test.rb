require "test_helper"

class RunMetricsTest < ActiveSupport::TestCase
  # Un échantillon par seconde à `speed` m/s.
  def streams(seconds, speed, jump_at: nil)
    time = (0..seconds).to_a
    distance = time.map { |t| t * speed + (jump_at && t >= jump_at ? 800 : 0) }
    { "time" => { "data" => time }, "distance" => { "data" => distance } }
  end

  test "meilleurs temps sur les distances couvertes" do
    assert_equal({ "1000" => 250.0, "5000" => 1250.0 }, RunMetrics.best_times(streams(1500, 4.0)))
  end

  test "un saut de distance ne fabrique pas de record" do
    assert_equal({ "1000" => 250.0 }, RunMetrics.best_times(streams(600, 4.0, jump_at: 300)))
  end

  test "rien sans flux ou sortie trop courte" do
    assert_equal({}, RunMetrics.best_times({}))
    assert_equal({}, RunMetrics.best_times(streams(100, 4.0)))
  end

  test "le D+ d'une natation ne compte pas" do
    row = { "activity_type" => "Swim", "total_elevation_gain" => 40 }
    assert_nil PerformanceRecords.sport_row(row)["total_elevation_gain"]
  end
end
