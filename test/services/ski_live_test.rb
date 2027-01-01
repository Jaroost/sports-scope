require "test_helper"

class SkiLiveTest < ActiveSupport::TestCase
  # Une remontée précédée d'une attente, puis la descente : [epoch, lat, lng, alt, dist, v].
  def day
    rows = []
    t = 1_000
    dist = 0
    add = lambda do |alt, speed|
      t += 2
      dist += speed * 2
      rows << [ t, nil, nil, alt, dist, speed ]
    end
    60.times { add.call(1000, 0) }
    100.times { |i| add.call(1000 + i * 3, 3) }
    100.times { |i| add.call(1297 - i * 3, 10) }
    rows
  end

  test "descentes, dénivelé et attente" do
    summary = SkiLive.summary(day)

    assert_equal 1, summary[:runs]
    assert_in_delta 297, summary[:drop], 15
    assert_in_delta 120, summary[:waitTotal], 10
    assert_equal summary[:waitTotal], summary[:waitLast]
    assert_equal summary[:waitTotal], summary[:waitAvg]
  end

  test "sans trace, aucune attente" do
    summary = SkiLive.summary([ "n'importe quoi", [ 1, 2 ] ])

    assert_equal 0, summary[:runs]
    assert_nil summary[:waitAvg]
    assert_empty summary[:pistes]
  end

  test "D− par couleur, le reste hors piste" do
    runs = [ { "byDifficulty" => { "easy" => { "drop" => 100 }, "expert" => { "drop" => 40 }, "off" => { "drop" => 10 } } },
             { "byDifficulty" => { "easy" => { "drop" => 50 }, "advanced" => { "drop" => 5 } } },
             { "byDifficulty" => nil } ]

    assert_equal({ "blue" => 150, "black" => 45, "off" => 10 }, SkiLive.pistes(runs))
  end
end
