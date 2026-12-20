# Fermetures saisonnières des voies d'une emprise, pour l'avertissement du créateur
# (roadClosures.ts). Donnée OpenStreetMap publique : pas de compte requis, comme le réseau de pistes.
class RoadClosuresController < ApplicationController
  # Plus large que le réseau de pistes : un itinéraire de plusieurs jours traverse des degrés.
  MAX_SPAN_DEG = 4.0

  # GET /api/road_closures?bbox=sud,ouest,nord,est
  def index
    south, west, north, east = bbox = params[:bbox].to_s.split(",").map { |v| Float(v, exception: false) }
    valid = bbox.size == 4 && bbox.all? && north >= south && east >= west &&
            north - south <= MAX_SPAN_DEG && east - west <= MAX_SPAN_DEG
    return head :bad_request unless valid

    rows = RoadClosure.overlapping(south, west, north, east)
                      .pluck(:mode, :from_month, :from_day, :to_month, :to_day, :approx, :highway, :name, :coords)
    render json: {
      closures: rows.map do |mode, fm, fd, tm, td, approx, highway, name, coords|
        { mode: mode, from: [ fm, fd ], to: [ tm, td ], approx: approx == 1, highway: highway,
          name: name.presence, coords: JSON.parse(coords) }
      end
    }
  rescue ActiveRecord::StatementInvalid, ActiveRecord::ConnectionNotEstablished
    # Pas encore synchronisé.
    head :service_unavailable
  end
end
