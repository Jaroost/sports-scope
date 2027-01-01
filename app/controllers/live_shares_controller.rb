# Partage de position en direct (voir LiveShare). Deux faces :
# - le propriétaire (connecté) démarre / arrête et pousse sa position depuis la page de
#   navigation (`show`, `create`, `destroy`, `position`) ;
# - l'appli compagnon crée le partage avec la session, puis pousse et arrête avec la seule
#   clé du partage (`push`, `finish`) : sans cookie, donc aussi sans carte et en arrière-plan ;
# - n'importe qui avec le lien lit la page (`page`) et son flux JSON (`feed`), sans compte.
class LiveSharesController < ApplicationController
  before_action :require_login!, only: %i[show create destroy position route]
  before_action :no_store
  # Le flux public ne rend qu'une position : on n'ouvre pas de session (pas de Set-Cookie
  # sur une réponse que rien ne doit mettre en cache, et rien à y lier).
  before_action :skip_session, only: %i[feed push history finish samples clear_samples sample_feed ski_feed]
  # Pas de session ici : la clé du partage, en en-tête, fait foi. Un site tiers ne la
  # connaît pas, le jeton CSRF n'aurait rien à protéger.
  skip_forgery_protection only: %i[push history finish samples clear_samples]
  before_action :require_write_key!, only: %i[push history finish samples clear_samples]

  # GET /api/live_share — l'état du partage du compte (ou { active: false }).
  def show
    # Le jeton CSRF : l'appli lance `create` depuis une page sans balise meta.
    render json: share_json(current_user.live_share).merge(csrf_token: form_authenticity_token)
  end

  # POST /api/live_share — démarre (jeton neuf : l'ancien lien meurt).
  def create
    share = LiveShare.start_for!(current_user)
    render json: share_json(share).merge(token: share.token, write_key: share.write_key), status: :created
  end

  # POST /api/live/:token/position — comme `position`, la clé remplaçant la session.
  # Sans `lat` ni `lng` : simple signe de vie.
  def push
    return render json: { active: false }, status: :gone unless @share.live?
    return head(:no_content).tap { @share.keep_alive! } if params[:lat].nil? && params[:lng].nil?

    record_position(@share)
  end

  # POST /api/live/:token/trail { points: [[lng, lat, epoch], …] } — le trajet déjà fait.
  def history
    return render json: { active: false }, status: :gone unless @share.live?

    @share.prepend_trail!(params[:points])
    head :no_content
  end

  # POST /api/live/:token/samples { points: [...], reset? } — mesures des capteurs
  # (format : LiveShare::SAMPLE_SIZE), envoyées seulement si l'appli les partage.
  def samples
    return render json: { active: false }, status: :gone unless @share.live?

    # Le corps brut et non `params`, qui retire les `null` des tableaux : une mesure sans
    # puissance ni cadence perdrait ses colonnes.
    body = JSON.parse(request.raw_post)
    @share.record_samples!(body["points"], reset: body["reset"] == true, sport: body["sport"])
    head :no_content
  end

  # DELETE /api/live/:token/samples — capteurs coupés : on efface ce qui a été reçu.
  def clear_samples
    @share.clear_samples! if @share.live?
    head :no_content
  end

  # DELETE /api/live/:token
  def finish
    @share.stop! if @share.live?
    render json: { active: false }
  end

  # DELETE /api/live_share — arrête ; le lien affiche « partage terminé ».
  def destroy
    current_user.live_share&.stop!
    render json: { active: false }
  end

  # POST /api/live_share/position { lat, lng, speed_mps?, heading?, at? } (at = epoch s)
  def position
    share = current_user.live_share
    return render json: { active: false }, status: :gone unless share&.live?

    record_position(share)
  end

  # POST /api/live_share/route { key, route: [[lng, lat, altitude?], …] } — l'itinéraire suivi.
  def route
    share = current_user.live_share
    return render json: { active: false }, status: :gone unless share&.live?

    share.follow_route!(params[:route], params[:key])
    head :no_content
  end

  # GET /live/:token — la page publique (carte). Toujours 200 : un jeton inconnu et un
  # partage terminé se ressemblent, la page le dit via le flux.
  def page
    @token = params[:token].to_s[0, 64]
  end

  # GET /api/live/:token
  def feed
    share = LiveShare.find_live(params[:token])
    return render json: { error: "ended" }, status: :not_found unless share

    render json: share.public_json(known_route: params[:route])
  end

  # GET /api/live/:token/samples?since=<epoch>
  def sample_feed
    share = LiveShare.find_live(params[:token])
    return render json: { error: "ended" }, status: :not_found unless share

    since = params[:since].to_i
    body = share.samples_since(since)
    # Les seuils classent les efforts (sprints, seuil…) : seulement avec des capteurs partagés,
    # et à la première lecture.
    body[:thresholds] = effort_thresholds(share) if since.zero? && body[:points].any?
    render json: body
  end

  # GET /api/live/:token/ski — analyse par descente, à ski et en snowboard.
  def ski_feed
    share = LiveShare.find_live(params[:token])
    return render json: { error: "ended" }, status: :not_found unless share
    return head(:no_content) unless share.downhill?

    # Public et recalculée sur toute la sortie : une fois par arrivage de mesures.
    analysis = Rails.cache.fetch([ "live_share_ski", share.token, share.samples_from, share.samples_at ],
                                 expires_in: 10.minutes) { share.ski_analysis }
    render json: { analysis: analysis }
  end

  private

  def effort_thresholds(share)
    Rails.cache.fetch([ "live_share_thresholds", share.token ], expires_in: 1.hour) do
      thresholds = TrainingLoad.summary(share.user)[:thresholds] || {}
      { ftp: thresholds[:ftp_current], lthr: thresholds[:lthr] }
    end
  end

  def record_position(share)
    ok = share.record_fix!(
      lat: params[:lat], lng: params[:lng],
      speed_mps: params[:speed_mps], heading: params[:heading], at: params[:at],
    )
    ok ? head(:no_content) : render(json: { error: "invalid_position" }, status: :unprocessable_entity)
  end

  def require_write_key!
    @share = LiveShare.find_by(token: params[:token].to_s)
    return if @share&.writable_by?(request.headers["X-Live-Key"])

    render json: { error: "ended" }, status: :not_found
  end

  # Le jeton est dans l'URL : sans cela, chaque tuile de carte demandée à un tiers
  # porterait la page (donc le jeton) en `Referer`.
  def no_store
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Robots-Tag"] = "noindex, nofollow"
  end

  def skip_session
    request.session_options[:skip] = true
  end

  def share_json(share)
    return { active: false } unless share&.live?

    { active: true, url: live_share_page_url(token: share.token), expires_at: share.expires_at.iso8601,
      last_fix_at: share.fix_at&.iso8601, route_key: share.route_key }
  end
end
