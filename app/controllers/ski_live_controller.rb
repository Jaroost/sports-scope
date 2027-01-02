# POST /api/ski_live — la trace de la journée en cours, envoyée par la page de navigation de
# l'appli compagnon (`skiLive.ts`), contre les chiffres de ski (`SkiLive`). Sans état.
class SkiLiveController < ApplicationController
  MAX_BODY_BYTES = 6.megabytes

  before_action :require_login!

  def create
    points = payload
    return render json: { error: "malformed" }, status: :bad_request unless points

    render json: SkiLive.summary(points, user: current_user)
  end

  private

  # JSON `{points: [...]}`, le plus souvent gzippé (une journée pèse près d'un Mo). La taille
  # est bornée avant et après décompression.
  def payload
    body = request.raw_post.to_s
    return nil if body.bytesize > MAX_BODY_BYTES

    if body.start_with?("\x1F\x8B".b)
      body = Zlib::GzipReader.new(StringIO.new(body)).read(MAX_BODY_BYTES + 1).to_s
      return nil if body.bytesize > MAX_BODY_BYTES
    end
    parsed = JSON.parse(body.force_encoding(Encoding::UTF_8))
    parsed["points"] if parsed.is_a?(Hash) && parsed["points"].is_a?(Array)
  rescue JSON::ParserError, Zlib::Error
    nil
  end
end
