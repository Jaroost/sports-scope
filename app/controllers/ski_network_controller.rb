# Réseau à skis, en raquettes ou de fond (`kind`) d'une emprise, pour le suivi dans le navigateur (skiPaths.ts). Donnée
# publique de swisstopo : pas de compte requis, comme le créateur.
class SkiNetworkController < ApplicationController
  MAX_SPAN_DEG = 1.0

  # GET /api/ski_network?bbox=sud,ouest,nord,est[&kind=ski|snowshoe|nordic]
  def index
    south, west, north, east = bbox = params[:bbox].to_s.split(",").map { |v| Float(v, exception: false) }
    valid = bbox.size == 4 && bbox.all? && north >= south && east >= west &&
            north - south <= MAX_SPAN_DEG && east - west <= MAX_SPAN_DEG
    return head :bad_request unless valid

    kind = params[:kind].presence || "ski"
    return head :bad_request unless SkiSegment::KINDS.include?(kind)

    rows = SkiSegment.overlapping(south, west, north, east, kind).pluck(:direction, :coords)
    render json: { segments: rows.map { |direction, coords| [ direction, JSON.parse(coords) ] } }
  rescue ActiveRecord::StatementInvalid, ActiveRecord::ConnectionNotEstablished
    # Pas encore synchronisé.
    head :service_unavailable
  end
end
