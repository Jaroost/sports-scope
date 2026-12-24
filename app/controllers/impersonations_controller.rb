# Sortie et réglage d'un « Voir comme » en cours. Hors de `Admin::` : pendant la
# substitution, `current_user` n'a pas les droits d'administrateur. Ce qui autorise
# est la présence de `impersonator_id`, revérifiée par `guard_impersonation`.
class ImpersonationsController < ApplicationController
  skip_before_action :guard_impersonation
  before_action :require_impersonation!

  # PATCH /impersonation — active ou coupe les modifications.
  def update
    session[:impersonation_write] = ActiveModel::Type::Boolean.new.cast(params[:write]) == true
    log_impersonation("write=#{session[:impersonation_write]}", impersonator.id, current_user.id)
    redirect_back fallback_location: root_path
  end

  # DELETE /impersonation — retour au compte administrateur.
  def destroy
    stop_impersonation!
    redirect_to admin_users_path
  end

  private

  def require_impersonation!
    redirect_to root_path unless full_access?(impersonator) && current_user
  end
end
