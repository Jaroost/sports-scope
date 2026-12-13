# Part de routes nouvelles de tracés candidats (générateur de boucles du créateur).
class ExploredSharesController < ApplicationController
  before_action :require_login!

  MAX_TRACKS = 16
  MAX_POINTS = 4_000
  # Au-delà, ce n'est plus un tracé : on évite un rééchantillonnage sans fin.
  MAX_SPAN_DEG = 5

  def create
    tracks = Array(params[:tracks]).first(MAX_TRACKS).map { |t| clean(t) }
    render json: { shares: ExploredShare.new(current_user, params[:sport].to_s).call(tracks) }
  end

  MAX_EDGE_POINTS = 20_000

  # { sport, track: [[lng, lat], …] } — un drapeau (1 = route nouvelle) par arête du tracé.
  def edges
    track = Array(params[:track]).first(MAX_EDGE_POINTS + 1)
    return head :unprocessable_entity if track.length > MAX_EDGE_POINTS

    points = track.filter_map do |p|
      lng, lat = Array(p).first(2).map { |v| Float(v.to_s, exception: false) }
      [lng, lat] if lng && lat && lng.abs <= 180 && lat.abs <= 85
    end
    return head :unprocessable_entity unless points.length == track.length

    render json: { flags: ExploredShare.new(current_user, params[:sport].to_s).edge_flags(points) }
  end

  MAX_RADIUS_M = 120_000

  # ?sport=&lat=&lng=&radius_m= — carte grossière du déjà-fait autour du départ.
  def show
    lat = Float(params[:lat].to_s, exception: false)
    lng = Float(params[:lng].to_s, exception: false)
    return head :bad_request unless lat && lng && lat.abs <= 85 && lng.abs <= 180

    radius = params[:radius_m].to_f.clamp(1_000, MAX_RADIUS_M)
    render json: { blocks: ExploredShare.new(current_user, params[:sport].to_s).blocks(lat, lng, radius) }
  end

  private

  def clean(track)
    points = Array(track).first(MAX_POINTS).filter_map do |p|
      lng, lat = Array(p).first(2).map { |v| Float(v.to_s, exception: false) }
      [lng, lat] if lng && lat && lng.abs <= 180 && lat.abs <= 85
    end
    return [] if points.empty?

    span = points.transpose.map { |v| v.max - v.min }.max
    span > MAX_SPAN_DEG ? [] : points
  end
end
