require "test_helper"

class AvalancheBulletinTest < ActiveSupport::TestCase
  SQUARE = { "type" => "Polygon", "coordinates" => [ [ [ 7, 46 ], [ 8, 46 ], [ 8, 47 ], [ 7, 47 ], [ 7, 46 ] ] ] }.freeze

  test "a point is inside or outside a region" do
    assert AvalancheBulletin.covers?(SQUARE, 7.5, 46.5)
    assert_not AvalancheBulletin.covers?(SQUARE, 6.5, 46.5)
  end

  test "keeps the highest rating and the problems with their elevation" do
    summary = AvalancheBulletin.summary([ {
      "regions" => [ { "name" => "Préalpes" } ],
      "validTime" => { "endTime" => "2027-01-02T16:00:00Z" },
      "dangerRatings" => [
        { "mainValue" => "moderate" },
        { "mainValue" => "considerable", "customData" => { "CH" => { "subdivision" => "minus" } } }
      ],
      "avalancheProblems" => [ { "problemType" => "wind_slab", "elevation" => { "lowerBound" => "1400" }, "aspects" => [ "N" ] } ]
    } ])

    assert_equal 3, summary[:level]
    assert_equal "minus", summary[:subdivision]
    assert_equal [ { type: "wind_slab", above: 1400, below: nil, aspects: [ "N" ] } ], summary[:problems]
  end

  test "no region covers the point" do
    assert_equal({ covered: false }, AvalancheBulletin.summary([]))
  end
end
