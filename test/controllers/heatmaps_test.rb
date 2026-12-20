require "test_helper"

# Cartes publiques ou privées servies au créateur : l'emprise est validée avant tout calcul, et
# la carte de chaleur — donnée de compte — exige une session.
class HeatmapsApiTest < ActionDispatch::IntegrationTest
  test "la carte de chaleur exige d'être connecté" do
    get "/api/heatmap", params: { bbox: "46,6,46.1,6.1", sport: "cycling" }, headers: { "Accept" => "application/json" }

    assert_response :unauthorized
  end

  test "les fermetures refusent une emprise absente ou trop large" do
    get "/api/road_closures"
    assert_response :bad_request

    get "/api/road_closures", params: { bbox: "40,0,50,10" }
    assert_response :bad_request

    get "/api/road_closures", params: { bbox: "46,6,45,5" }
    assert_response :bad_request
  end
end
