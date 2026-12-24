require "test_helper"

# Le départ vers Keycloak n'est accepté qu'avec un jeton CSRF
# (omniauth-rails_csrf_protection) : sans lui, un site tiers pourrait lancer la
# connexion à la place de l'utilisateur.
class LoginRequestTest < ActionDispatch::IntegrationTest
  setup do
    @forgery_protection = ActionController::Base.allow_forgery_protection
    ActionController::Base.allow_forgery_protection = true
  end

  teardown do
    ActionController::Base.allow_forgery_protection = @forgery_protection
  end

  test "sans jeton CSRF, la connexion est refusée" do
    post "/auth/keycloak"

    assert_response :redirect
    assert_match "/auth/failure", response.location
    assert_match "InvalidAuthenticityToken", response.location
  end

  test "la connexion ne se lance pas en GET" do
    get "/auth/keycloak"

    assert_response :not_found
  end
end
