# Proxy Open-Meteo pour le vent le long d'un itinéraire (créateur). Public, comme
# WeatherForecastController : la vue partagée d'un itinéraire est sans session.
class RouteWindController < ApplicationController
  before_action :skip_session

  CACHE_TTL = 30.minutes
  MAX_DAYS = 16

  # ?points=lat,lng;lat,lng&from=2026-01-01&to=2026-01-01
  def show
    points = parse_points
    from = parse_date(params[:from])
    to = parse_date(params[:to])
    return head :bad_request if points.empty? || from.nil? || to.nil? || to < from || (to - from) > MAX_DAYS

    key = "route_wind:v2:#{from}:#{to}:#{points.map { |p| p.join(',') }.join(';')}"
    series = Rails.cache.fetch(key, expires_in: CACHE_TTL, skip_nil: true) do
      RouteWindService.new(points: points, from: from, to: to).call
    end
    return head :no_content if series.nil?

    expires_in CACHE_TTL, public: true
    render json: { series: series }
  end

  private

  # Arrondis à 2 décimales (~1 km, bien plus fin que le modèle) pour partager le cache.
  def parse_points
    params[:points].to_s.split(';').first(RouteWindService::MAX_POINTS).filter_map do |pair|
      lat, lng = pair.split(',').map { |v| Float(v, exception: false) }
      [lat.round(2), lng.round(2)] if lat && lng && lat.abs <= 90 && lng.abs <= 180
    end
  end

  def parse_date(value)
    Date.iso8601(value.to_s)
  rescue Date::Error
    nil
  end

  def skip_session
    request.session_options[:skip] = true
  end
end
