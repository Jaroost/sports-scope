require "test_helper"

# Natation de bout en bout : import d'une sortie en bassin, CSS, records et page Performances.
class SwimApiTest < ActionDispatch::IntegrationTest
  def sign_in
    user = User.create!(email: "swim-#{SecureRandom.hex(4)}@example.com",
                        keycloak_uid: "kc-swim-#{SecureRandom.hex(4)}")
    get "/auth/handoff", params: { token: SessionHandoff.issue!(user), next: "/dashboard" }
    user
  end

  test "importe une natation puis sert CSS, records et volume" do
    user = sign_in
    # 400 m à 1 m/s, un point toutes les 25 m.
    steps = (0..16).to_a
    post "/api/imported_activities", as: :json, params: {
      name: "Bassin", activity_type: "swimming", started_at: 1.day.ago.iso8601,
      distance_m: 400, moving_time_s: 400, elapsed_time_s: 430,
      streams: { time: { data: steps.map { |i| i * 25 } }, distance: { data: steps.map { |i| i * 25 } } },
      swim: { pool_length: 25, lengths: [{ start: 0, duration: 25, strokes: 20, stroke: "freestyle", lap: 0 },
                                         { start: 25, duration: 0 }] }
    }
    assert_response :created
    activity = user.imported_activities.last
    assert_equal 200.0, activity.swim_bests["200"]
    assert_equal 1, activity.swim["lengths"].size

    get "/api/imported_activities/#{activity.id}/swim"
    assert_response :success
    body = response.parsed_body
    assert_equal({ "s_per_100" => 100.0, "source" => "recent" }, body["css"])
    assert_equal [50, 100, 200, 400], body["bests"].pluck("distance")

    get "/api/imported_activities/#{activity.id}"
    assert_equal "pace", response.parsed_body.dig("activity", "tss_source")

    get "/api/performance"
    group = response.parsed_body.dig("by_sport", "swimming")
    assert_equal 4, group.dig("swim", "bests").size
    assert_equal 26, group.dig("volume", "weekly").size
    assert_equal 400, group.dig("volume", "weekly").sum { |w| w["distance_m"] }
    assert_not_includes group["records"].pluck("key"), "biggest_elevation"

    patch "/api/athlete", as: :json, params: { athlete: { css_manual: 95 } }
    get "/api/imported_activities/#{activity.id}/swim"
    assert_equal({ "s_per_100" => 95.0, "source" => "manual" }, response.parsed_body["css"])
  end
end
