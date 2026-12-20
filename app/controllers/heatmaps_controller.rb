# Carte de chaleur des sorties du compte, pour la surcouche « Mes sorties » du créateur.
class HeatmapsController < ApplicationController
  before_action :require_login!

  MAX_SPAN_DEG = 3.0

  # GET /api/heatmap?sport=cycling&bbox=sud,ouest,nord,est
  def show
    south, west, north, east = bbox = params[:bbox].to_s.split(',').map { |v| Float(v, exception: false) }
    valid = bbox.size == 4 && bbox.all? && north >= south && east >= west &&
            north - south <= MAX_SPAN_DEG && east - west <= MAX_SPAN_DEG && south.abs <= 85 && west.abs <= 180
    return head :bad_request unless valid

    render json: PersonalHeatmap.new(current_user, params[:sport].to_s).call(south, west, north, east)
  end
end
