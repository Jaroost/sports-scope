require "test_helper"

class TourAnalysisTest < ActiveSupport::TestCase
  # Profil à 1 point / s : [durée, variation d'altitude par s, mètres par s, FC].
  def streams(*phases)
    time, altitude, distance, hr = [ 0 ], [ 1500.0 ], [ 0.0 ], [ 100 ]
    phases.each do |seconds, climb, speed, bpm = 140|
      seconds.times do
        time << time.last + 1
        altitude << altitude.last + climb
        distance << distance.last + speed
        hr << bpm
      end
    end
    { "time" => time, "altitude" => altitude, "distance" => distance, "heartrate" => hr }
  end

  test "découpe montées, transition au sommet et descente" do
    result = TourAnalysis.compute(streams(
      [ 1800, 0.2, 0.8 ],   # +360 m à peaux, sous le seuil d'arrêt de l'alpin
      [ 600, 0, 0 ],        # sommet
      [ 120, -3, 10 ],      # -360 m
      [ 300, 0, 0 ],        # en bas, on recolle les peaux
      [ 900, 0.2, 0.8 ]     # +180 m
    ))

    assert_equal %w[up down up], result["legs"].map { |l| l["dir"] }
    assert_equal %w[summit bottom], result["stops"].map { |s| s["place"] }
    assert_in_delta 720, result["legs"][0]["vam"], 15
    assert_equal 140, result["legs"][0]["avgHr"]
    assert_in_delta 900, result["time"]["transitions"], 40
    assert_equal 0, result["time"]["pauses"]
    assert_equal 3720, result["time"].values.sum
    assert_equal 2, result["totals"]["ascents"]
  end

  test "les descentes ont les colonnes du tableau alpin" do
    down = TourAnalysis.compute(streams([ 900, 0.2, 0.8 ], [ 120, -3, 10 ]))["legs"].last

    assert_in_delta 10, down["maxSpeed"], 0.5
    assert_equal 0, down["pauses"]
    assert_equal [], down["pistes"]
    assert down.key?("minSpeed") && down.key?("maxGrade")
  end

  test "une pause en pleine montée ne la coupe pas et ne compte pas dans la vitesse" do
    result = TourAnalysis.compute(streams([ 900, 0.2, 0.8 ], [ 900, 0, 0 ], [ 900, 0.2, 0.8 ]))

    assert_equal 1, result["legs"].size
    assert_equal [ "climb" ], result["stops"].map { |s| s["place"] }
    assert_in_delta 720, result["legs"][0]["vam"], 20
    assert_in_delta 480, result["legs"][0]["vamElapsed"], 15
  end

  test "un trou d'enregistrement au sommet est une transition" do
    data = streams([ 900, 0.2, 0.8 ], [ 100, -3, 10 ])
    data["time"] = data["time"].map { |t| t > 900 ? t + 600 : t }

    result = TourAnalysis.compute(data)

    assert_in_delta 600, result["time"]["transitions"], 40
  end

  test "sans relief ni flux, rien à découper" do
    assert_empty TourAnalysis.compute(streams([ 600, 0, 1 ]))["legs"]
    assert_empty TourAnalysis.compute({})["legs"]
  end

  test "reconnaît les sorties de ski de randonnée seulement" do
    assert TourAnalysis.tour?("BackcountrySki")
    assert_not TourAnalysis.tour?("AlpineSki")
    assert_not TourAnalysis.tour?("NordicSki")
  end
end
