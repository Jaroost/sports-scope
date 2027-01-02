# GET /api/ski_pistes?bbox=sud,ouest,nord,est — pistes de descente OpenStreetMap autour de la
# position (bloc `ski_piste` de l'appli compagnon, `skiPisteNow.ts`). Donnée publique.
class SkiPistesController < ApplicationController
  MAX_SPAN_DEG = 0.5

  def index
    south, west, north, east = bbox = params[:bbox].to_s.split(",").map { |v| Float(v, exception: false) }
    valid = bbox.size == 4 && bbox.all? && north >= south && east >= west &&
            north - south <= MAX_SPAN_DEG && east - west <= MAX_SPAN_DEG
    return head :bad_request unless valid

    rows = SkiWay.overlapping(south, west, north, east).where(category: "piste").pluck(:kind, :name, :ref, :coords)
    render json: {
      pistes: rows.map { |kind, name, ref, coords| { difficulty: kind, name: name.presence, ref: ref.presence, coords: JSON.parse(coords) } }
    }
  rescue ActiveRecord::StatementInvalid, ActiveRecord::ConnectionNotEstablished
    head :service_unavailable
  end
end
