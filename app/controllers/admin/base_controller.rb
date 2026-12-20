# Socle des pages d'administration : connecté, et accès total.
module Admin
  class BaseController < ApplicationController
    before_action :require_login!
    before_action :require_full_access!

    private

    # Accès total : rôle Keycloak « Administrator » (roles.json → "all"), ou le
    # booléen admin de compat. On s'appuie sur CanCanCan comme le reste de l'app.
    def require_full_access!
      authorize! :manage, :all
    end
  end
end
