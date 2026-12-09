# Part de routes nouvelles de tracés candidats (générateur de boucles du créateur).
class ExploredSharesController < ApplicationController
  before_action :require_login!

  MAX_TRACKS = 12
  MAX_POINTS = 4_000
  # Au-delà, ce n'est plus un tracé : on évite un rééchantillonnage sans fin.
  MAX_SPAN_DEG = 5

  def create
    tracks = Array(params[:tracks]).first(MAX_TRACKS).map { |t| clean(t) }
    render json: { shares: ExploredShare.new(current_user, params[:sport].to_s).call(tracks) }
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
