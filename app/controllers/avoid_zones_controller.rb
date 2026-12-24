# Zones à éviter du compte (/api/avoid_zones), cf. AvoidZones. La liste s'enregistre en bloc.
class AvoidZonesController < ApplicationController
  before_action :require_login!

  def show
    render json: { zones: current_user.avoid_zones }
  end

  def update
    # Une liste absente ou mal formée ne doit pas effacer les zones enregistrées.
    return head :bad_request unless params[:zones].is_a?(Array)

    zones = AvoidZones.sanitize(params[:zones].map { |z| z.respond_to?(:to_unsafe_h) ? z.to_unsafe_h : z })
    current_user.update!(avoid_zones: zones)
    render json: { zones: zones }
  end
end
