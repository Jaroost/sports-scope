require "test_helper"

class SkiLiveApiTest < ActionDispatch::IntegrationTest
  def sign_in
    user = User.create!(email: "ski-#{SecureRandom.hex(4)}@example.com",
                        keycloak_uid: "kc-ski-#{SecureRandom.hex(4)}")
    get "/auth/handoff", params: { token: SessionHandoff.issue!(user), next: "/dashboard" }
  end

  def post_body(body)
    post "/api/ski_live", params: body,
                          headers: { "CONTENT_TYPE" => "application/octet-stream", "Accept" => "application/json" }
  end

  test "trace gzippée ou non" do
    sign_in
    json = { points: [ [ 1000, 46.1, 7.2, 1500, 0, 0 ] ] }.to_json

    [ json, ActiveSupport::Gzip.compress(json) ].each do |body|
      post_body(body)
      assert_response :success
      assert_equal 0, response.parsed_body["runs"]
    end
  end

  test "corps illisible et anonyme refusés" do
    post_body("{}")
    assert_response :unauthorized

    sign_in
    post_body("pas du json")
    assert_response :bad_request
  end
end
