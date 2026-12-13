# Vitesses selon la pente de l'utilisateur, pour le temps estimé du créateur (cf. SpeedModel).
class SpeedModelsController < ApplicationController
  before_action :require_login!

  # GET /api/speed_model?sport=cycling|mtb|hiking
  def show
    render json: SpeedModel.for_user(current_user, params[:sport].to_s)
  end
end
