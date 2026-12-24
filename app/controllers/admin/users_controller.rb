# Liste des comptes, point d'entrée du « Voir comme » (cf. Impersonation).
module Admin
  class UsersController < BaseController
    LIMIT = 50

    # GET /admin/users
    def index
      @query = params[:q].to_s.strip
      scope = User.where.not(id: current_user.id)
      if @query.present?
        like = "%#{User.sanitize_sql_like(@query)}%"
        scope = scope.where("display_name ILIKE :q OR email ILIKE :q", q: like)
      end
      @users = scope.order(:display_name, :email).limit(LIMIT)
    end

    # POST /admin/users/:id/impersonate
    def impersonate
      target = User.find(params[:id])
      # Pas entre administrateurs : ce serait agir sous le nom d'un pair.
      if target == current_user || full_access?(target)
        return redirect_to admin_users_path, alert: t("impersonation.forbidden_target")
      end

      start_impersonation!(target)
      redirect_to root_path
    end
  end
end
