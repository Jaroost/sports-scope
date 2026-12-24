require "test_helper"

class ImpersonationTest < ActionDispatch::IntegrationTest
  setup do
    @admin = create_user("admin", admin: true)
    @target = create_user("target")
  end

  test "un non-administrateur n'accède ni à la liste ni au démarrage" do
    sign_in(create_user("plain"))

    get "/admin/users"
    assert_redirected_to "/"

    post "/admin/users/#{@target.id}/impersonate"
    assert_nil session[:impersonator_id]
  end

  test "l'administrateur voit le site comme la cible puis revient" do
    sign_in(@admin)
    get "/admin/users"
    assert_response :success

    post "/admin/users/#{@target.id}/impersonate"
    assert_equal @target.id, session[:user_id]
    assert_equal @admin.id, session[:impersonator_id]

    get "/"
    assert_select ".impersonation-banner"
    assert_equal "no-store", response.headers["Cache-Control"]

    delete "/impersonation"
    assert_equal @admin.id, session[:user_id]
    assert_nil session[:impersonator_id]
  end

  test "lecture seule par défaut, modifications après activation" do
    sign_in(@admin)
    post "/admin/users/#{@target.id}/impersonate"

    patch "/api/athlete", params: { athlete: { ftp_manual: 250 } }, as: :json
    assert_response :forbidden
    assert_nil @target.reload.preferences_with_defaults.dig("athlete", "ftp_manual")

    patch "/impersonation", params: { write: true }
    patch "/api/athlete", params: { athlete: { ftp_manual: 250 } }, as: :json
    assert_response :success
    assert_equal 250, @target.reload.preferences_with_defaults.dig("athlete", "ftp_manual")
  end

  test "pas de passage de session vers l'appli, même modifications activées" do
    sign_in(@admin)
    post "/admin/users/#{@target.id}/impersonate"
    patch "/impersonation", params: { write: true }

    post "/api/session_handoff", as: :json
    assert_response :forbidden
  end

  test "le retour OAuth Strava ne lie rien au compte visité" do
    sign_in(@admin)
    post "/admin/users/#{@target.id}/impersonate"
    patch "/impersonation", params: { write: true }

    OmniAuth.config.test_mode = true
    OmniAuth.config.mock_auth[:strava] = OmniAuth::AuthHash.new(
      provider: "strava", uid: "42", credentials: { token: "t", refresh_token: "r", expires_at: 1.hour.from_now.to_i }
    )
    get "/auth/strava/callback"

    assert_nil @target.reload.strava_uid
  ensure
    OmniAuth.config.test_mode = false
    OmniAuth.config.mock_auth.delete(:strava)
  end

  test "un autre administrateur ne peut pas être visité" do
    other = create_user("other-admin", admin: true)
    sign_in(@admin)

    post "/admin/users/#{other.id}/impersonate"
    assert_equal @admin.id, session[:user_id]
  end

  test "des droits retirés en cours de route ferment la session" do
    sign_in(@admin)
    post "/admin/users/#{@target.id}/impersonate"
    @admin.update!(admin: false)

    get "/"
    assert_nil session[:user_id]
    assert_nil session[:impersonator_id]
  end

  private

  def create_user(suffix, **attrs)
    User.create!(email: "imp-#{suffix}@example.com", keycloak_uid: "kc-imp-#{suffix}", **attrs)
  end

  def sign_in(user)
    get "/auth/handoff", params: { token: SessionHandoff.issue!(user) }
  end
end
