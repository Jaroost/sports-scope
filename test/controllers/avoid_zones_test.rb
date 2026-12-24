require "test_helper"

class AvoidZonesControllerTest < ActionDispatch::IntegrationTest
  def sign_in
    user = User.create!(email: "avoid-#{SecureRandom.hex(4)}@example.com",
                        keycloak_uid: "kc-avoid-#{SecureRandom.hex(4)}")
    get "/auth/handoff", params: { token: SessionHandoff.issue!(user), next: "/dashboard" }
    user
  end

  def put_zones(body)
    put "/api/avoid_zones", params: body.to_json,
                            headers: { "CONTENT_TYPE" => "application/json", "Accept" => "application/json" }
  end

  test "réservé aux comptes connectés" do
    get "/api/avoid_zones", headers: { "Accept" => "application/json" }

    assert_response :unauthorized
  end

  test "enregistre la liste assainie et la rend" do
    user = sign_in
    put_zones(zones: [ { id: "a", name: "Pont", lng: 6.9, lat: 46.99, radius_m: 250 }, { lng: "x" } ])

    assert_response :success
    assert_equal [ "Pont" ], response.parsed_body["zones"].map { |z| z["name"] }
    assert_equal 250, user.reload.avoid_zones.first["radius_m"]
  end

  test "un corps mal formé n'efface pas les zones" do
    user = sign_in
    put_zones(zones: [ { id: "a", lng: 6.9, lat: 46.99 } ])
    put_zones(zones: "tout")

    assert_response :bad_request
    assert_equal 1, user.reload.avoid_zones.size
  end
end
