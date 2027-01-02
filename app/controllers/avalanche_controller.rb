# GET /api/avalanche?lat&lng — bulletin d'avalanche du SLF à la position (`AvalancheBulletin`).
class AvalancheController < ApplicationController
  before_action :require_login!

  def show
    lat = Float(params[:lat], exception: false)
    lng = Float(params[:lng], exception: false)
    return head :bad_request unless lat&.between?(-90, 90) && lng&.between?(-180, 180)

    bulletin = AvalancheBulletin.at(lat, lng)
    return head :service_unavailable unless bulletin

    render json: bulletin
  end
end
