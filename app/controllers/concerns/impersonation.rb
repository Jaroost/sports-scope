# « Voir comme » : un administrateur navigue avec le compte d'un autre utilisateur.
#
# `session[:user_id]` devient celui de la cible (tout `current_user` suit), et
# `session[:impersonator_id]` garde l'administrateur. Lecture seule tant que les
# modifications ne sont pas activées depuis le bandeau.
module Impersonation
  extend ActiveSupport::Concern

  included do
    before_action :guard_impersonation
    helper_method :impersonating?, :impersonation_writable?
  end

  private

  def impersonating?
    session[:impersonator_id].present?
  end

  def impersonation_writable?
    session[:impersonation_write] == true
  end

  def impersonator
    @impersonator ||= User.find_by(id: session[:impersonator_id]) if impersonating?
  end

  def full_access?(user)
    user.present? && Ability.new(user).can?(:manage, :all)
  end

  def start_impersonation!(target)
    admin = current_user
    switch_session(target.id)
    session[:impersonator_id] = admin.id
    log_impersonation("start", admin.id, target.id)
  end

  def stop_impersonation!
    admin = impersonator
    log_impersonation("stop", admin.id, session[:user_id])
    switch_session(admin.id)
  end

  # Session neuve à chaque changement d'identité ; seule la langue suit.
  def switch_session(user_id)
    locale = session[:locale]
    reset_session
    session[:locale] = locale
    session[:user_id] = user_id
    @current_user = @impersonator = @current_ability = nil
  end

  def log_impersonation(event, admin_id, target_id)
    Rails.logger.info("[impersonation] #{event} admin=#{admin_id} user=#{target_id}")
  end

  def guard_impersonation
    return unless impersonating?

    # Droits retirés entre-temps, ou compte disparu : on ferme la session.
    unless full_access?(impersonator) && current_user
      reset_session
      @current_user = @impersonator = nil
      return
    end

    # Rien de ces pages ne doit rester dans un cache (le service worker le respecte).
    response.headers["Cache-Control"] = "no-store"

    return if request.get? || request.head?

    if impersonation_writable?
      log_impersonation("write #{request.request_method} #{request.path}", impersonator.id, current_user.id)
    else
      refuse_impersonated_request(t("impersonation.read_only"))
    end
  end

  # Un formulaire revient sur sa page avec un message ; un `fetch` reçoit un 403.
  def refuse_impersonated_request(message)
    if request.headers["Sec-Fetch-Mode"] == "navigate"
      redirect_back fallback_location: root_path, alert: message
    else
      render json: { error: message }, status: :forbidden
    end
  end
end
