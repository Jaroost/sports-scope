require "test_helper"

class SkiAnalysisTest < ActiveSupport::TestCase
  # Profil à 1 point / s : [durée, variation d'altitude par s, mètres par s].
  def streams(*phases)
    time, altitude, distance = [ 0 ], [ 2000.0 ], [ 0.0 ]
    phases.each do |seconds, climb, speed|
      seconds.times do
        time << time.last + 1
        altitude << altitude.last + climb
        distance << distance.last + speed
      end
    end
    { "time" => time, "altitude" => altitude, "distance" => distance }
  end

  test "situe les arrêts : sur la piste, au pied et au sommet de la remontée" do
    result = SkiAnalysis.compute(streams(
      [ 60, -2, 10 ], [ 90, 0, 0 ], [ 60, -2, 10 ],  # descente avec un arrêt
      [ 120, 0, 0 ],                                 # file d'attente
      [ 200, 1.2, 3 ],                               # remontée
      [ 180, 0, 0 ],                                 # au sommet
      [ 120, -2, 10 ]
    ))

    assert_equal %w[run queue top], result["stops"].map { |s| s["place"] }
    assert_equal [ 90, 120, 180 ], result["stops"].map { |s| s["duration"] }
  end
end
