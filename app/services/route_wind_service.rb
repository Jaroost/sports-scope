# Vent, température et pluie prévus le long d'un itinéraire (Open-Meteo, gratuit, sans clé) : une série
# horaire par point d'échantillonnage, du jour du départ au jour d'arrivée.
# Distinct de WeatherForecastService (12 h à partir de maintenant, un seul point) :
# ici on planifie, le départ peut être dans plusieurs jours (≤ 16, limite du modèle).
class RouteWindService
  FORECAST_URL = 'https://api.open-meteo.com/v1/forecast'
  MAX_POINTS = 24

  def initialize(points:, from:, to:)
    @points = points
    @from = from
    @to = to
  end

  # [{ times: [epoch s], speed: [km/h], direction: [degrés d'où vient le vent],
  #    temp: [°C], precip: [mm/h], code: [code météo WMO] }]
  # dans l'ordre des points, ou nil si indisponible (hors horizon, réseau).
  def call
    response = Faraday.get(FORECAST_URL, params) { |r| r.options.timeout = 8 }
    unless response.success?
      Rails.logger.warn("[route_wind] GET #{FORECAST_URL} #{response.status}")
      return nil
    end

    # Un seul point rend un objet, plusieurs un tableau.
    body = JSON.parse(response.body)
    (body.is_a?(Array) ? body : [body]).map do |location|
      hourly = location.fetch('hourly')
      {
        times: hourly.fetch('time'),
        speed: hourly.fetch('wind_speed_10m'),
        direction: hourly.fetch('wind_direction_10m'),
        # Absents d'une réponse ancienne : le front les traite comme « inconnu ».
        temp: hourly['temperature_2m'],
        precip: hourly['precipitation'],
        code: hourly['weather_code']
      }
    end
  rescue Faraday::Error, JSON::ParserError, KeyError => e
    Rails.logger.warn("[route_wind] fetch failed: #{e.message}")
    nil
  end

  private

  def params
    {
      latitude: @points.map(&:first).join(','),
      longitude: @points.map(&:last).join(','),
      hourly: 'wind_speed_10m,wind_direction_10m,temperature_2m,precipitation,weather_code',
      start_date: @from.iso8601,
      end_date: @to.iso8601,
      timeformat: 'unixtime',
      timezone: 'GMT'
    }
  end
end
