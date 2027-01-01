require "test_helper"

class LiveSharesTest < ActionDispatch::IntegrationTest
  setup do
    user = User.create!(email: "live@example.test", keycloak_uid: "kc-live", display_name: "Camille Test")
    @share = LiveShare.start_for!(user)
    @key = @share.write_key
    ActionController::Base.allow_forgery_protection = true
  end

  teardown { ActionController::Base.allow_forgery_protection = false }

  def push(params = {}, key: @key)
    post "/api/live/#{@share.token}/position", params: params, as: :json,
         headers: { "X-Live-Key" => key, "User-Agent" => "Dart/3.12 (dart:io)" }
  end

  test "la clé du partage suffit, sans session ni CSRF" do
    push({ lat: 46.99, lng: 6.93, speed_mps: 5 })
    assert_response :no_content
    assert_in_delta 46.99, @share.reload.lat
  end

  test "un signe de vie prolonge le lien sans toucher à la position" do
    travel 3.hours
    push
    assert_response :no_content
    travel 3.hours
    assert @share.reload.live?
    assert_nil @share.lat
  end

  test "sans nouvelles, le lien finit par expirer" do
    travel LiveShare::IDLE_TTL + 1.minute
    push({ lat: 46.99, lng: 6.93 })
    assert_response :gone
  end

  test "une mauvaise clé ne pousse ni n'arrête rien" do
    push({ lat: 46.99, lng: 6.93 }, key: "autre")
    assert_response :not_found
    delete "/api/live/#{@share.token}", headers: { "X-Live-Key" => "autre" }
    assert_response :not_found
    assert @share.reload.live?
  end

  test "l'arrêt avec la clé coupe le flux public" do
    delete "/api/live/#{@share.token}", headers: { "X-Live-Key" => @key }
    assert_response :success
    get "/api/live/#{@share.token}"
    assert_response :not_found
  end
end
