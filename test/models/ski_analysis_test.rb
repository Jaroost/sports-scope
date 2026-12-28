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

  test "compte dans la file les arrêts de moins d'une minute" do
    result = SkiAnalysis.compute(streams(
      [ 120, -2, 10 ],
      [ 20, 0, 0 ], [ 10, 0, 2 ], [ 30, 0, 0 ], [ 10, 0, 2 ], [ 15, 0, 0 ],  # la file avance
      [ 200, 1.2, 3 ]
    ))

    assert_equal [ 65 ], result["lifts"].map { |l| l["wait"] }
  end

  test "répartit la descente par difficulté et mesure le cardio" do
    data = streams([ 90, -2, 11 ])
    data["heartrate"] = (0..90).map { |i| 100 + i }
    track = SkiAnalysis::Track.new(data)

    sums = SkiAnalysis.by_difficulty(track, [ [ 0, 30, "easy" ], [ 30, 90, nil ] ])

    assert_equal({ "distance" => 330, "drop" => 60, "duration" => 30 }, sums["easy"])
    assert_equal 120, sums["off"]["drop"]
    run = SkiAnalysis.run(track, 0, 90)
    assert_operator run["maxHr"], :>, run["avgHr"]
  end

  test "découpe une descente selon la couleur de la piste suivie" do
    # Plein nord, 1 point ≈ 11 m : piste bleue, puis rouge, puis hors piste.
    data = streams([ 90, -2, 11 ])
    data["latlng"] = (0..90).map { |i| [ 46.0 + i * 0.0001, 7.0 ] }
    index = {}
    [ [ "easy", 46.0, 46.003 ], [ "intermediate", 46.003, 46.006 ] ].each do |kind, from, to|
      segment = [ { "kind" => kind }, [ from, 7.0 ], [ to, 7.0 ] ]
      ((from / SkiAnalysis::CELL_DEG).floor..(to / SkiAnalysis::CELL_DEG).floor).each do |y|
        (index[[ "piste", y, (7.0 / SkiAnalysis::CELL_DEG).floor ]] ||= []) << segment
      end
    end

    sections = SkiAnalysis.sections(SkiAnalysis::Track.new(data), { "startIdx" => 0, "endIdx" => 90 }, index)

    assert_equal [ "easy", "intermediate", nil ], sections.map { |s| s[2] }
    assert_equal [ 0, 90 ], [ sections.first[0], sections.last[1] ]
    assert_equal sections[0..-2].map { |s| s[1] }, sections[1..].map { |s| s[0] }
  end
end
