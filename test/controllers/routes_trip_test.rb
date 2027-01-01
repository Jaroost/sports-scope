require "test_helper"

class RoutesTripTest < ActionDispatch::IntegrationTest
  setup do
    @user = User.create!(email: "trip-#{SecureRandom.hex(4)}@example.com", keycloak_uid: "kc-#{SecureRandom.hex(4)}")
    get "/auth/handoff", params: { token: SessionHandoff.issue!(@user), next: "/dashboard" }
  end

  def point(i, extra = {})
    { lng: 7.0 + i * 0.001, lat: 47.0 }.merge(extra)
  end

  def create_trip
    post "/api/routes", as: :json, params: {
      name: "Tour", stage_cuts: [ 10 ], geometry: (0..20).map { |i| [ 7.0 + i * 0.001, 47.0, 500 ] },
      waypoints: [ point(0, stage: { key: "a", date: "2027-05-01" }), point(10, stage: { key: "b" }), point(20) ]
    }
    assert_response :created
    response.parsed_body["route"]
  end

  test "la liste ne montre que le voyage, avec ses jours" do
    create_trip
    get "/api/routes", params: { page: 1 }, as: :json

    assert_equal 1, response.parsed_body["total"]
    assert_equal 2, response.parsed_body["routes"].first["days"].size
  end

  test "les extrémités verrouillées d'un jour ne bougent pas" do
    day = create_trip["days"].last
    patch "/api/routes/#{day['id']}", as: :json, params: { waypoints: [ point(11), point(20) ] }

    assert_response :unprocessable_entity
  end

  test "l'arrivée du dernier jour est libre et remonte dans le voyage" do
    trip = create_trip
    day = trip["days"].last
    patch "/api/routes/#{day['id']}", as: :json, params: {
      waypoints: [ point(10, stage: { key: "b" }), point(22) ],
      geometry: (10..22).map { |i| [ 7.0 + i * 0.001, 47.0, 500 ] }
    }

    assert_response :success
    assert_equal 23, Route.find(trip["id"]).geometry.size
  end

  test "un enregistrement périmé est refusé" do
    trip = create_trip
    patch "/api/routes/#{trip['id']}", as: :json, params: { name: "Autre", base_updated_at: "2020-01-01T00:00:00Z" }

    assert_response :conflict
  end

  test "renommer le voyage renomme ses jours ; un jour ne se supprime pas seul" do
    trip = create_trip
    patch "/api/routes/#{trip['id']}", as: :json, params: { name: "Jura" }
    assert_equal "Jura · Day 1", Route.find(trip["id"]).days.first.name

    delete "/api/routes/#{trip['days'].first['id']}", as: :json
    assert_response :unprocessable_entity
  end

  test "les dates ne sont pas publiées sur le lien partagé" do
    trip = create_trip
    reset!
    get "/api/routes/shared/#{trip['share_token']}", as: :json

    assert_equal({ "key" => "a" }, response.parsed_body.dig("route", "waypoints", 0, "stage"))
    assert_nil response.parsed_body.dig("route", "days")
  end

  test "la page de partage d'un voyage liste les jours avec leurs liens" do
    trip = create_trip
    get "/routes/#{trip['share_token']}"

    assert_response :success
    assert_select ".route-summary-days tr", 3
    trip["days"].each do |day|
      assert_select "a[href=?]", "/api/routes/shared/#{day['share_token']}/gpx"
    end
    assert_includes response.body, "01.05.2027"
  end
end
