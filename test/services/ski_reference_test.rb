require "test_helper"

class SkiReferenceTest < ActiveSupport::TestCase
  def run_data(index, duration, paused: 0, from: 46.0)
    { "index" => index, "duration" => duration, "pausedSeconds" => paused, "distance" => 1000,
      "start" => [ from, 7.0 ], "end" => [ from - 0.01, 7.0 ] }
  end

  def report(*past)
    SkiReport.new(nil).tap do |r|
      r.instance_variable_set(:@entries, past.map { |time, runs| SkiReport::Entry.new("imported", "1", "Ski", time, { "runs" => runs }) })
      r.instance_variable_set(:@missing, 0)
    end
  end

  test "compares the latest known run with the best non-stop time of earlier days" do
    now = Time.zone.parse("2027-01-02 11:00")
    past = [ now - 7.days, [ run_data(1, 200), run_data(2, 150, paused: 20), run_data(3, 190) ] ]
    earlier_today = [ now - 1.hour, [ run_data(1, 100) ] ]

    found = report(past, earlier_today).reference_for([ run_data(1, 195), run_data(2, 60, from: 46.5) ], before: now)

    assert_equal 1, found[:run]
    assert_equal 190, found[:best]
    assert_equal 2, found[:count]
  end

  test "is nil without a matching run" do
    assert_nil report.reference_for([ run_data(1, 195) ], before: Time.current)
  end
end
