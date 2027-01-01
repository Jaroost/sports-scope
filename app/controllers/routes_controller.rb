class RoutesController < ApplicationController
  # `shared` is public (token-based) so a shared navigation link works without
  # an account. Every other action stays scoped to the signed-in owner.
  before_action :require_login!, except: %i[shared export_gpx_shared preview_shared]

  DEFAULT_PER_PAGE = 20
  MAX_PER_PAGE = 200
  # Plafond de tracés renvoyés à la carte d'ensemble — même raison que côté
  # activités : au-delà, le rendu MapLibre devient lourd.
  MAX_MAP_ROUTES = 500
  MAX_WAYPOINTS = 500
  # Plafond de sécurité : au-delà le tracé est éclairci sur toute sa longueur, jamais coupé.
  MAX_GEOMETRY_POINTS = 100_000
  MAX_NAME_LEN = 80
  # Profils de routage BRouter acceptés (profils de BASE : un profil personnalisé est
  # `base~variable=valeur`, validé par RoutingProfileSpec) — union du catalogue front (brouter.ts /
  # PROFILES_BY_SPORT). Le profil enregistré pilote le tracé BRouter au rechargement.
  ALLOWED_PROFILES = %w[trekking trekking-paved fastbike fastbike-lowtraffic fastbike-quiet-paved shortest gravel hiking-mountain custom-cycling custom-mtb custom-hiking preset-cycling-trekking preset-cycling-fast preset-cycling-fast-quiet preset-cycling-shortest preset-mtb-gravel preset-mtb-trekking preset-mtb-shortest preset-hiking-mountain preset-hiking-easy preset-hiking-shortest skitour snowshoe nordic].freeze
  ALLOWED_ACTIVITIES = Route::ACTIVITIES
  # Repères posés à la main (cf. routeMarkers.ts côté front) — types acceptés et
  # libellé GPX associé (repli quand l'utilisateur n'a pas saisi de libellé).
  MARKER_KINDS = %w[start finish parking].freeze
  MARKER_GPX_NAMES = { "start" => "Départ", "finish" => "Arrivée", "parking" => "Parking" }.freeze

  # GET /api/routes
  # Trois formes de réponse selon les params :
  #   - `?page=…`  : page filtrée + méta de pagination (liste des itinéraires)
  #   - `?map=1`   : tous les itinéraires du filtre (plafonnés), pour la carte d'ensemble
  #   - aucun      : historique complet, sans pagination — le sélecteur d'itinéraire
  #                  de la navigation (NavRoutePicker) liste tout d'un coup.
  def index
    return render json: routes_map_payload if params[:map].present?

    scope = filtered_routes_scope
    total = current_user.routes.top_level.count

    if params[:page].blank?
      return render json: {
        routes: scope.order(updated_at: :desc).map { |r| serialize_summary(r) },
        opened: opened_routes_summaries,
        total: total,
        filtered_total: scope.count,
      }
    end

    filtered_total = scope.count
    per_page = routes_per_page
    total_pages = filtered_total.zero? ? 0 : (filtered_total.to_f / per_page).ceil
    # Page bornée à [1, total_pages] pour éviter un offset au-delà des données.
    page = params[:page].to_i
    page = 1 if page < 1
    page = total_pages if total_pages.positive? && page > total_pages

    records = scope.order(updated_at: :desc).offset((page - 1) * per_page).limit(per_page)
    render json: {
      routes: records.map { |r| serialize_summary(r) },
      opened: opened_routes_summaries,
      total: total,
      filtered_total: filtered_total,
      page: page,
      per_page: per_page,
      total_pages: total_pages,
      # Types présents dans TOUT l'historique (pas seulement la page) — alimente
      # le menu du filtre.
      activities: current_user.routes.top_level.distinct.pluck(:activity).compact.sort,
    }
  end

  # GET /api/routes/:id
  def show
    route = current_user.routes.find_by(id: params[:id])
    return head :not_found unless route
    render json: { route: serialize_owned(route) }
  end

  # GET /api/routes/shared/:token
  # Public, read-only lookup by unguessable token — powers shared navigation
  # links for signed-out recipients.
  def shared
    route = Route.find_by(share_token: params[:token])
    return head :not_found unless route
    record_open(route)
    # `owned` : le propriétaire qui ouvre son propre lien doit pouvoir repasser en
    # édition depuis la vue en lecture seule. Faux pour un visiteur non connecté.
    # `speed_model` : celui de l'auteur, pour que le visiteur lise les mêmes heures.
    owned = current_user&.id == route.user_id
    payload = serialize_full(route).merge(owned: owned, speed_model: speed_model(route))
    payload.delete(:days) unless owned
    # Les dates d'un voyage disent quand on n'est pas chez soi : pour le propriétaire seul.
    payload[:waypoints] = payload[:waypoints].map { |w| w["stage"] ? w.merge("stage" => w["stage"].slice("key")) : w } unless owned
    render json: { route: payload }
  end

  # POST /api/routes
  def create
    attrs = sanitize_attrs(params)
    return render json: { error: "name required" }, status: :unprocessable_entity if attrs[:name].blank?
    route = Route.transaction do
      created = current_user.routes.create!(attrs)
      TripSync.split(created, params[:stage_cuts]) if TripSync.trip?(created.waypoints)
      created
    end
    render json: { route: serialize_owned(route.reload) }, status: :created
  rescue ActiveRecord::RecordInvalid, TripSync::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # PATCH /api/routes/:id
  def update
    route = current_user.routes.find_by(id: params[:id])
    return head :not_found unless route
    # Master et jours se réécrivent l'un l'autre : un onglet resté ouvert écraserait le
    # travail fait dans un autre.
    if params[:base_updated_at].present? && params[:base_updated_at] != route.updated_at.iso8601
      return render json: { error: t("routes.trip.error_stale") }, status: :conflict
    end
    attrs = sanitize_attrs(params)
    # `compact` sert à ignorer les champs absents d'un PATCH partiel ; mais sur
    # avg_speed_kmh (« suivre le profil ») et share_map_style (« pas de consigne au
    # destinataire »), `nil` est une valeur signifiante qu'il faut pouvoir réécrire —
    # on la réinjecte quand la clé était bien dans la charge utile.
    changes = attrs.compact.merge(attrs.slice(:avg_speed_kmh, :share_map_style))
    route.parent_id ? update_day(route, changes) : update_root(route, changes)
    render json: { route: serialize_owned(route.reload) }
  rescue ActiveRecord::RecordInvalid, TripSync::Invalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  # DELETE /api/routes/:id
  def destroy
    route = current_user.routes.find_by(id: params[:id])
    return head :not_found unless route
    # Un jour se retire en supprimant son jalon dans le voyage.
    return render json: { error: t("routes.trip.error_delete_day") }, status: :unprocessable_entity if route.parent_id
    route.destroy
    head :no_content
  end

  # GET /api/routes/:id/gpx
  def export_gpx
    route = current_user.routes.find_by(id: params[:id])
    return head :not_found unless route
    send_gpx(route)
  end

  # GET /api/routes/shared/:token/gpx — public, no login required
  def export_gpx_shared
    route = Route.find_by(share_token: params[:token])
    unless route
      redirect_to root_path, alert: t("routes.error_shared_not_found") and return
    end
    send_gpx(route)
  end

  # GET /api/routes/shared/:token/preview.png — public, no login required.
  # Vignette Open Graph de la page de partage : c'est un crawler (WhatsApp, Slack…)
  # qui la récupère, jamais un utilisateur connecté. Le rendu est mémoïsé sur
  # `updated_at` : une modification du tracé produit une nouvelle entrée de cache,
  # l'ancienne expire d'elle-même.
  def preview_shared
    route = Route.find_by(share_token: params[:token])
    return head :not_found unless route

    png = Rails.cache.fetch([ "route-og-preview", route.id, route.updated_at.to_i ]) do
      RoutePreviewImage.render(route)
    end
    # Pas de géométrie exploitable : l'icône de l'app fait un aperçu acceptable.
    return redirect_to "/icon.png", allow_other_host: false unless png

    expires_in 1.week, public: true
    send_data png, type: "image/png", disposition: "inline"
  end

  # POST /api/routes/:id/duplicate
  def duplicate
    src = current_user.routes.find_by(id: params[:id])
    return head :not_found unless src
    requested = params[:name].to_s.strip.first(MAX_NAME_LEN).presence
    copy_name = requested || "#{src.name} (copie)".first(MAX_NAME_LEN)
    # La copie d'un voyage garde ses jalons mais pas ses dates.
    waypoints = src.waypoints.map do |w|
      next w unless w["stage"]
      src.parent_id ? w.except("stage") : w.merge("stage" => w["stage"].except("date"))
    end
    new_route = current_user.routes.create!(
      name: copy_name,
      profile: src.profile,
      activity: src.activity,
      waypoints: waypoints,
      geometry: src.geometry,
      voice_hints: src.voice_hints,
      pois: src.pois,
      markers: src.markers,
      climb_names: src.climb_names,
      accepted_uturns: src.accepted_uturns,
      distance_m: src.distance_m,
      elevation_gain_m: src.elevation_gain_m,
      elevation_loss_m: src.elevation_loss_m,
      # La copie hérite de la vitesse propre à l'original (nil = réglage du profil).
      avg_speed_kmh: src[:avg_speed_kmh],
    )
    copy_days(src, new_route)
    render json: { route: serialize_owned(new_route.reload) }, status: :created
  rescue ActiveRecord::RecordInvalid => e
    render json: { error: e.message }, status: :unprocessable_entity
  end

  private

  def update_root(route, changes)
    Route.transaction do
      route.update!(changes)
      if changes.key?(:waypoints) || changes.key?(:geometry)
        TripSync.split(route, params[:stage_cuts]) if TripSync.trip?(route.waypoints) || route.days.exists?
      elsif route.days.exists?
        TripSync.propagate(route)
      end
    end
  end

  # Un jour partage le tracé du voyage : sport, profil et vitesse sont ceux du master, et ses
  # jonctions avec les jours voisins ne bougent pas.
  def update_day(day, changes)
    changes = changes.except(:activity, :profile, :avg_speed_kmh, :share_map_style)
    check_locked_ends!(day, changes[:waypoints]) if changes.key?(:waypoints)
    Route.transaction do
      day.update!(changes)
      TripSync.merge(day)
    end
  end

  def check_locked_ends!(day, waypoints)
    master = day.parent
    last_day = day.stage_position == master.days.size - 1 && !master.waypoints.last["stage"]
    moved = ->(a, b) { (a["lat"] - b["lat"]).abs > 1e-7 || (a["lng"] - b["lng"]).abs > 1e-7 }
    broken = waypoints.size < 2 ||
             (day.stage_position.positive? && moved.call(waypoints.first, day.waypoints.first)) ||
             (!last_day && moved.call(waypoints.last, day.waypoints.last))
    raise TripSync::Invalid, t("routes.trip.error_locked_end") if broken
  end

  def copy_days(src, copy)
    src.days.each do |day|
      stage = day.waypoints.first["stage"].except("date")
      copy.days.create!(
        day.attributes.slice("stage_key", "stage_position", "stage_time", "activity", "profile", "avg_speed_kmh",
                             "geometry", "voice_hints", "pois", "markers", "climb_names", "accepted_uturns",
                             "distance_m", "elevation_gain_m", "elevation_loss_m")
           .merge(user: current_user, name: stage["title"].presence || TripSync.default_day_name(copy, day.stage_position),
                  waypoints: [ day.waypoints.first.merge("stage" => stage), *day.waypoints.drop(1) ]),
      )
    end
  end

  # Mémorise qu'un utilisateur connecté a ouvert l'itinéraire d'un AUTRE via un lien
  # partagé, pour l'exposer dans la catégorie « récemment ouverts » du sélecteur de
  # navigation. On ignore ses propres itinéraires (déjà listés) et les anonymes.
  # Rafraîchit `last_opened_at` à chaque réouverture (une ligne par paire user/route).
  def record_open(route)
    return unless current_user && route.user_id != current_user.id

    # Upsert atomique (ON CONFLICT sur l'index unique user/route) : évite la course
    # entre deux ouvertures simultanées, qui violerait l'unicité avec un
    # find_or_initialize + save. Écriture de tracé, on ne veut pas faire échouer la
    # requête publique si ça rate.
    now = Time.current
    OpenedRoute.upsert(
      { user_id: current_user.id, route_id: route.id, last_opened_at: now, created_at: now, updated_at: now },
      unique_by: %i[user_id route_id],
    )
  rescue StandardError => e
    Rails.logger.warn("[routes] record_open failed: #{e.message}")
  end

  # Résumés des itinéraires ouverts (les plus récents d'abord), dédupliqués des
  # itinéraires possédés au cas où l'utilisateur en serait devenu propriétaire depuis.
  def opened_routes_summaries
    current_user.opened_routes
                .where.not(route_id: current_user.routes.select(:id))
                .includes(:route)
                .order(last_opened_at: :desc)
                .filter_map { |o| serialize_summary(o.route).merge(last_opened_at: o.last_opened_at.iso8601) if o.route }
  end

  def sanitize_attrs(p)
    # Only include keys that were actually present in the payload so PATCH
    # requests with partial bodies (e.g. just `name` for an inline rename) do
    # not clobber waypoints/geometry with empty defaults.
    out = {}
    out[:name] = p[:name].to_s.strip.first(MAX_NAME_LEN).presence if p.key?(:name)
    out[:profile] = RoutingProfileSpec.normalize(p[:profile], ALLOWED_PROFILES) || "trekking" if p.key?(:profile)
    out[:activity] = ALLOWED_ACTIVITIES.include?(p[:activity].to_s) ? p[:activity] : "cycling" if p.key?(:activity)
    out[:waypoints] = clean_waypoints(p[:waypoints]) if p.key?(:waypoints)
    out[:geometry] = clean_geometry(p[:geometry]) if p.key?(:geometry)
    out[:voice_hints] = clean_voice_hints(p[:voice_hints]) if p.key?(:voice_hints)
    out[:pois] = clean_pois(p[:pois]) if p.key?(:pois)
    out[:markers] = clean_markers(p[:markers]) if p.key?(:markers)
    out[:climb_names] = clean_climb_names(p[:climb_names]) if p.key?(:climb_names)
    out[:accepted_uturns] = clean_accepted_uturns(p[:accepted_uturns]) if p.key?(:accepted_uturns)
    out[:distance_m] = p[:distance_m].to_f.then { |v| v.positive? ? v : nil } if p.key?(:distance_m)
    out[:elevation_gain_m] = p[:elevation_gain_m].to_f.then { |v| v.positive? ? v : nil } if p.key?(:elevation_gain_m)
    out[:elevation_loss_m] = p[:elevation_loss_m].to_f.then { |v| v.positive? ? v : nil } if p.key?(:elevation_loss_m)
    # Vitesse retenue par le créateur pour CET itinéraire (peut différer de son profil).
    # Hors bornes → nil, c'est-à-dire « retomber sur le réglage du profil ».
    out[:avg_speed_kmh] = p[:avg_speed_kmh].to_f.then { |v| Route::SPEED_RANGE.cover?(v) ? v : nil } if p.key?(:avg_speed_kmh)
    # Fond de carte imposé aux destinataires du lien. Valeur inconnue → nil, c'est-à-dire
    # « pas de consigne », le visiteur garde son propre fond.
    if p.key?(:share_map_style)
      out[:share_map_style] = Route::SHARE_MAP_STYLES.include?(p[:share_map_style].to_s) ? p[:share_map_style] : nil
    end
    out
  end

  def clean_waypoints(raw)
    return [] unless raw.is_a?(Array)
    stage_keys = Set.new
    raw.take(MAX_WAYPOINTS).map do |w|
      h = w.respond_to?(:to_unsafe_h) ? w.to_unsafe_h : w
      lat = h["lat"] || h[:lat]
      lng = h["lng"] || h[:lng]
      next nil unless lat.is_a?(Numeric) && lng.is_a?(Numeric)
      next nil if lat.abs > 90 || lng.abs > 180
      wp = { "lat" => lat.to_f, "lng" => lng.to_f }
      wp["free"] = true if h["free"] || h[:free]
      wp["uturn_ok"] = true if h["uturn_ok"] || h[:uturn_ok]
      stage = clean_stage(h["stage"] || h[:stage], stage_keys)
      wp["stage"] = stage if stage
      path = clean_waypoint_path(h["path"] || h[:path])
      if wp["free"] && path
        wp["path"] = path
        forks = clean_waypoint_forks(h["forks"] || h[:forks])
        wp["forks"] = forks if forks
      end
      wp
    end.compact
  end

  # Jalon d'un voyage : `key` identifie le jour d'un enregistrement à l'autre (unique).
  def clean_stage(raw, keys)
    h = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    return unless h.is_a?(Hash)

    key = h["key"].to_s
    return unless key.match?(/\A[a-zA-Z0-9_-]{1,32}\z/) && keys.add?(key)

    stage = { "key" => key }
    date = parse_date(h["date"].to_s)
    stage["date"] = date.iso8601 if date
    stage["time"] = h["time"] if h["time"].to_s.match?(/\A([01]\d|2[0-3]):[0-5]\d\z/)
    title = h["title"].to_s.strip.first(MAX_NAME_LEN)
    stage["title"] = title if title.present?
    stage["effort"] = h["effort"] if %w[easy hard].include?(h["effort"])
    stage
  end

  MAX_WAYPOINT_PATH_POINTS = 2000

  # Chemin suivi par le tronçon entrant d'un point libre (swissPaths.ts) : [[lng, lat], …].
  # Écarté en entier s'il est mal formé ou trop long — jamais tronqué.
  def clean_waypoint_path(raw)
    return unless raw.is_a?(Array) && raw.size.between?(2, MAX_WAYPOINT_PATH_POINTS)
    valid = raw.all? do |p|
      p.is_a?(Array) && p.size == 2 && p.all?(Numeric) && p[0].abs <= 180 && p[1].abs <= 90
    end
    raw.map { |lng, lat| [ lng.to_f, lat.to_f ] } if valid
  end

  # Embranchements de ce chemin : [[lng, lat, cap d'une autre branche, …], …].
  def clean_waypoint_forks(raw)
    return unless raw.is_a?(Array) && raw.size.between?(1, MAX_WAYPOINT_PATH_POINTS)
    valid = raw.all? do |f|
      f.is_a?(Array) && f.size.between?(3, 12) && f.all?(Numeric) && f[0].abs <= 180 && f[1].abs <= 90
    end
    raw if valid
  end

  MAX_ACCEPTED_UTURNS = 200

  # Demi-tours du tracé que l'auteur a marqués comme délibérés et qui ne tombent
  # PAS sur un point d'étape — ceux-là portent le flag `uturn_ok` sur le waypoint
  # (clean_waypoints). Ancrés par coordonnée, réappariés au demi-tour détecté par
  # proximité à chaque recalcul du tracé (detectUturnAnomalies, routeHelpers.ts).
  def clean_accepted_uturns(raw)
    return [] unless raw.is_a?(Array)
    raw.take(MAX_ACCEPTED_UTURNS).filter_map do |item|
      h = item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item
      next unless h.is_a?(Hash)
      lat = h["lat"] || h[:lat]
      lng = h["lng"] || h[:lng]
      next unless lat.is_a?(Numeric) && lng.is_a?(Numeric)
      next if lat.abs > 90 || lng.abs > 180
      { "lat" => lat.to_f, "lng" => lng.to_f }
    end
  end

  def clean_geometry(raw)
    return [] unless raw.is_a?(Array)
    points = raw.map do |pt|
      next nil unless pt.is_a?(Array) && pt.length >= 2
      lng, lat, ele = pt[0], pt[1], pt[2]
      next nil unless lng.is_a?(Numeric) && lat.is_a?(Numeric)
      next nil if lat.abs > 90 || lng.abs > 180
      [lng.to_f, lat.to_f, ele.is_a?(Numeric) ? ele.to_f : nil]
    end.compact
    Route.downsample(points, MAX_GEOMETRY_POINTS)
  end

  MAX_VOICE_HINTS = 20_000
  MAX_POIS = 2_000
  MAX_MARKERS = 50
  MAX_CLIMB_NAMES = 200
  MAX_CLIMB_NAME_LEN = 60

  def clean_voice_hints(raw)
    return [] unless raw.is_a?(Array)
    raw.take(MAX_VOICE_HINTS).map do |h|
      hh = h.respond_to?(:to_unsafe_h) ? h.to_unsafe_h : h
      next nil unless hh.is_a?(Hash)
      lng = hh["lng"] || hh[:lng]
      lat = hh["lat"] || hh[:lat]
      cmd = hh["cmd"] || hh[:cmd]
      angle = hh["angle"] || hh[:angle]
      exit_number = hh["exit_number"] || hh[:exit_number]
      next nil unless lng.is_a?(Numeric) && lat.is_a?(Numeric)
      next nil if lat.abs > 90 || lng.abs > 180
      { "lng" => lng.to_f, "lat" => lat.to_f, "cmd" => cmd.to_i, "angle" => angle.to_f, "exit_number" => exit_number.to_i }
    end.compact
  end

  def clean_pois(raw)
    return [] unless raw.is_a?(Array)
    raw.take(MAX_POIS).filter_map do |item|
      h = item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item
      next unless h.is_a?(Hash)
      name = (h["name"] || h[:name]).to_s.strip.first(100)
      type = (h["type"] || h[:type]).to_s.gsub(/[^a-zA-Z0-9_]/, "").first(50)
      lat  = h["lat"]  || h[:lat]
      lng  = h["lng"]  || h[:lng]
      next unless lat.is_a?(Numeric) && lng.is_a?(Numeric)
      next if lat.abs > 90 || lng.abs > 180
      { "name" => name, "type" => type, "lat" => lat.to_f, "lng" => lng.to_f }
    end
  end

  # Repères posés à la main : `kind` restreint (MARKER_KINDS), coordonnées bornées,
  # `label` libre optionnel, `address` libre optionnelle (détectée côté front via
  # Nominatim /reverse à la pose, cf. usePlaceSearch.ts). Distinct de clean_pois — ces
  # repères ne sont jamais écrasés par la recherche de POI.
  def clean_markers(raw)
    return [] unless raw.is_a?(Array)
    raw.take(MAX_MARKERS).filter_map do |item|
      h = item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item
      next unless h.is_a?(Hash)
      kind = (h["kind"] || h[:kind]).to_s
      next unless MARKER_KINDS.include?(kind)
      lat = h["lat"] || h[:lat]
      lng = h["lng"] || h[:lng]
      next unless lat.is_a?(Numeric) && lng.is_a?(Numeric)
      next if lat.abs > 90 || lng.abs > 180
      marker = { "kind" => kind, "lat" => lat.to_f, "lng" => lng.to_f }
      label = (h["label"] || h[:label]).to_s.strip.first(100)
      marker["label"] = label if label.present?
      address = (h["address"] || h[:address]).to_s.strip.first(200)
      marker["address"] = address if address.present?
      marker
    end
  end

  # Noms donnés à la main aux cols détectés. Ancrés par coordonnées (le sommet du
  # col au moment du renommage) ET par sa position le long du tracé (`km`) plutôt
  # que par index de géométrie : les cols sont recalculés à chaque affichage (cf.
  # detectClimbs côté front), un index ne survivrait pas à un recalcul du tracé. Le
  # `km` lève l'ambiguïté d'un aller-retour ou d'une boucle qui repasse à quelques
  # mètres d'un sommet déjà grimpé, sans rapport avec lui — la seule proximité
  # spatiale ne suffit pas à départager (cf. attachClimbNames, routeHelpers.ts). Une
  # entrée sans nom (effacée par l'utilisateur) n'est pas conservée.
  def clean_climb_names(raw)
    return [] unless raw.is_a?(Array)
    raw.take(MAX_CLIMB_NAMES).filter_map do |item|
      h = item.respond_to?(:to_unsafe_h) ? item.to_unsafe_h : item
      next unless h.is_a?(Hash)
      lat = h["lat"] || h[:lat]
      lng = h["lng"] || h[:lng]
      km = h["km"] || h[:km]
      next unless lat.is_a?(Numeric) && lng.is_a?(Numeric) && km.is_a?(Numeric)
      next if lat.abs > 90 || lng.abs > 180
      name = (h["name"] || h[:name]).to_s.strip.first(MAX_CLIMB_NAME_LEN)
      next if name.blank?
      { "lat" => lat.to_f, "lng" => lng.to_f, "km" => km.to_f, "name" => name }
    end
  end

  # Applique les filtres passés en query params. Filtrage en base pour porter sur
  # tout l'historique, pas seulement la page courante. Les bornes de date portent
  # sur `updated_at` (dernière modification), la date affichée dans la liste.
  def filtered_routes_scope
    scope = current_user.routes.top_level.includes(:days)
    if params[:q].present?
      needle = Route.sanitize_sql_like(params[:q].to_s.first(MAX_NAME_LEN))
      # La recherche porte sur le nom ET les lieux traversés (« passe par Gruyères »).
      # `localities::text` cherche dans le rendu texte du tableau jsonb — c'est cette
      # expression exacte qui porte l'index GIN trigram (cf. migration).
      scope = scope.where(
        "routes.name ILIKE :q OR routes.localities::text ILIKE :q",
        q: "%#{needle}%",
      )
    end
    scope = scope.where(activity: params[:sport]) if params[:sport].present?
    scope = scope.where(routes: { distance_m: (params[:min_dist].to_f * 1000).. }) if params[:min_dist].present?
    scope = scope.where(routes: { distance_m: ..(params[:max_dist].to_f * 1000) }) if params[:max_dist].present?
    scope = scope.where(routes: { elevation_gain_m: params[:min_elev].to_f.. }) if params[:min_elev].present?
    scope = scope.where(routes: { elevation_gain_m: ..params[:max_elev].to_f }) if params[:max_elev].present?
    if (from = parse_date(params[:from]))
      scope = scope.where(routes: { updated_at: from.beginning_of_day.. })
    end
    if (to = parse_date(params[:to]))
      scope = scope.where(routes: { updated_at: ..to.end_of_day })
    end
    scope
  end

  # Parse une date ISO (yyyy-mm-dd) issue d'un <input type="date">. Renvoie nil si
  # vide ou invalide — le filtre est alors simplement ignoré.
  def parse_date(value)
    return nil if value.blank?

    Date.iso8601(value)
  rescue ArgumentError
    nil
  end

  def routes_per_page
    per = params[:per].to_i
    per = DEFAULT_PER_PAGE if per <= 0
    [per, MAX_PER_PAGE].min
  end

  # Carte d'ensemble : tous les itinéraires du filtre, hors pagination. Plafonné —
  # au-delà, MapLibre rame à afficher les polylignes ; on garde les plus récents.
  def routes_map_payload
    scope = filtered_routes_scope
    records = scope.order(updated_at: :desc).limit(MAX_MAP_ROUTES)
    {
      routes: records.map { |r| serialize_summary(r) },
      filtered_total: scope.count,
      max: MAX_MAP_ROUTES,
    }
  end

  def serialize_summary(route)
    {
      id: route.id,
      name: route.name,
      distance_m: route.distance_m,
      elevation_gain_m: route.elevation_gain_m,
      elevation_loss_m: route.elevation_loss_m,
      profile: route.profile,
      activity: route.activity,
      # Colonne brute, pas la valeur effective : `null` dit au front « cet itinéraire
      # suit le réglage du profil », ce qui lui permet de continuer à recalculer ses
      # estimations quand on bouge le curseur de vitesse de la liste.
      avg_speed_kmh: route[:avg_speed_kmh],
      duration_factor: route.duration_factor(speed_model(route)),
      share_token: route.share_token,
      # Fond imposé par l'auteur aux destinataires du lien (nil = choix du visiteur).
      # Dans le résumé : la liste des itinéraires règle aussi ce réglage.
      share_map_style: route.share_map_style,
      preview_segments: route.preview_segments,
      # Pays traversés (codes ISO), déduits des localités près du tracé : sert à pré-cocher
      # un fond hors-ligne par pays. Peut être vide (tracé jamais traité, aucune localité).
      countries: route.countries || [],
      map_polyline: route.map_polyline,
      updated_at: route.updated_at.iso8601,
      days: route.parent_id ? [] : route.days.map { |d| serialize_day(d) },
    }
  end

  # Un seul calcul par pratique et par requête.
  def speed_model(route)
    (@speed_models ||= {})[[ route.user_id, route.activity ]] ||= SpeedModel.for_user(route.user, route.activity)
  end

  def serialize_full(route)
    serialize_summary(route).merge(
      waypoints: route.waypoints || [],
      geometry: route.geometry || [],
      voice_hints: route.voice_hints || [],
      pois: route.pois || [],
      markers: route.markers || [],
      climb_names: route.climb_names || [],
      accepted_uturns: route.accepted_uturns || [],
    )
  end

  # Pour le propriétaire : le voyage et ses jours en plus.
  def serialize_owned(route)
    parent = route.parent
    return serialize_full(route).merge(parent: nil) unless parent

    last = route.stage_position == parent.days.size - 1 && !parent.waypoints.last["stage"]
    serialize_full(route).merge(
      parent: { id: parent.id, name: parent.name, days: parent.days.map { |d| serialize_day(d) } },
      stage_position: route.stage_position,
      locked_start: route.stage_position.positive?,
      locked_end: !last,
    )
  end

  def serialize_day(day)
    {
      id: day.id,
      name: day.name,
      position: day.stage_position,
      date: day.stage_date&.iso8601,
      time: day.stage_time,
      distance_m: day.distance_m,
      elevation_gain_m: day.elevation_gain_m,
      elevation_loss_m: day.elevation_loss_m,
      avg_speed_kmh: day[:avg_speed_kmh],
      duration_factor: day.duration_factor(speed_model(day)),
      share_token: day.share_token,
      activity: day.activity,
      # Départ, pour la prévision météo du jour.
      start: day.waypoints.first&.values_at("lng", "lat"),
      updated_at: day.updated_at.iso8601,
    }
  end

  def send_gpx(route)
    send_data build_gpx(route, step: gpx_densify_step),
              filename: "#{route.name.parameterize.presence || 'route'}#{params[:step] ? '-dense': ''}.gpx",
              type: "application/gpx+xml"
  end

  # Pas de ré-échantillonnage (en mètres) pour l'export GPX, ou nil pour laisser
  # la géométrie native. Utile pour les simulateurs de position GPS (extensions
  # « location override ») qui téléportent d'un trackpoint au suivant : sans
  # points intermédiaires, les longs tronçons (surtout les segments « libres »
  # tracés en ligne droite) provoquent de gros sauts. À ne PAS activer pour un
  # export vers une montre (limite de points sur certains GPS).
  #   ?dense=1   → pas par défaut de 10 m
  #   ?step=5    → pas personnalisé (borné à [1, 1000] m)
  # Réservé aux admins (can :manage, :all) : un GPX dense est inadapté aux vraies
  # montres (limite de points), on ne l'expose donc pas au tout-venant. Pour un
  # export partagé (non connecté), current_ability n'accorde rien → toujours nil.
  def gpx_densify_step
    return nil unless can?(:manage, :all)
    return params[:step].to_f.clamp(1.0, 1000.0) if params[:step].present?
    return 10.0 if ActiveModel::Type::Boolean.new.cast(params[:dense])

    nil
  end

  # Namespace de l'extension propriétaire embarquée dans le GPX. Les apps tierces
  # (Strava, Garmin, Komoot…) ignorent les <extensions> d'un namespace inconnu,
  # donc le fichier reste un GPX 1.1 valide ailleurs ; côté Sports Scope on s'en
  # sert pour ré-importer les waypoints d'origine avec leur flag « libre ».
  GPX_NS = "https://sports.logicraft.ch/gpx/1"

  def build_gpx(route, step: nil)
    pts = Array(route.geometry)
    pts = densify_geometry(pts, step) if step
    wps = Array(route.waypoints)
    name = ERB::Util.html_escape(route.name)
    parts = []
    parts << '<?xml version="1.0" encoding="UTF-8"?>'
    parts << %(<gpx version="1.1" creator="Sports Scope" xmlns="http://www.topografix.com/GPX/1/1" xmlns:ss="#{GPX_NS}">)
    parts << "  <metadata><name>#{name}</name></metadata>"
    # Repères posés à la main → waypoints GPX nommés. Placés avant <trk> (ordre
    # imposé par le schéma GPX 1.1 : metadata, wpt*, rte*, trk*).
    parts.concat(build_gpx_markers(route.markers))
    parts << "  <trk><name>#{name}</name><trkseg>"
    pts.each do |pt|
      lng, lat, ele = pt
      next unless lng && lat
      seg = %(    <trkpt lat="#{lat}" lon="#{lng}">)
      seg << "<ele>#{ele}</ele>" if ele
      seg << "</trkpt>"
      parts << seg
    end
    parts << "  </trkseg></trk>"
    parts.concat(build_gpx_extensions(wps))
    parts << "</gpx>"
    parts.join("\n")
  end

  # Repères posés à la main (départ / arrivée / parking) → <wpt> GPX nommés. Le nom
  # est le libellé saisi, sinon le libellé du type. `sym` reste indicatif : peu de
  # lecteurs le respectent, mais le nom passe partout (montre, Garmin, Komoot).
  def build_gpx_markers(markers)
    Array(markers).filter_map do |m|
      lat = m["lat"] || m[:lat]
      lng = m["lng"] || m[:lng]
      kind = (m["kind"] || m[:kind]).to_s
      next unless lat && lng
      label = (m["label"] || m[:label]).to_s.strip
      label = MARKER_GPX_NAMES.fetch(kind, kind) if label.empty?
      name = ERB::Util.html_escape(label)
      %(  <wpt lat="#{lat}" lon="#{lng}"><name>#{name}</name><sym>#{ERB::Util.html_escape(kind)}</sym></wpt>)
    end
  end

  # Waypoints d'origine (sommets cliqués) + flag « libre » : la trace <trkpt>
  # ci-dessus ne dit pas lesquels étaient libres, donc on les rejoue ici pour un
  # aller-retour fidèle. La géométrie n'a pas à être stockée : BRouter la
  # reconstruit à l'identique depuis les waypoints (les tronçons libres sont
  # tracés en ligne droite via le paramètre `straight`).
  def build_gpx_extensions(wps)
    rows = wps.filter_map do |w|
      lat = w["lat"] || w[:lat]
      lng = w["lng"] || w[:lng]
      next unless lat && lng
      attrs = %(lat="#{lat}" lon="#{lng}")
      attrs << ' free="true"' if w["free"] || w[:free]
      attrs << ' uturn_ok="true"' if w["uturn_ok"] || w[:uturn_ok]
      path = clean_waypoint_path(w["path"] || w[:path])
      attrs << %( path="#{path.map { |p| p.join(",") }.join(" ")}") if path
      forks = path && clean_waypoint_forks(w["forks"] || w[:forks])
      attrs << %( forks="#{forks.map { |f| f.join(",") }.join(" ")}") if forks
      "      <ss:wp #{attrs}/>"
    end
    return [] if rows.empty?
    ["  <extensions>", "    <ss:waypoints>", *rows, "    </ss:waypoints>", "  </extensions>"]
  end

  # Ré-échantillonne la polyligne à pas ~constant (`step` mètres) par interpolation
  # linéaire. Seules lat/lng/ele sont interpolées — c'est exactement ce qu'attend un
  # simulateur de position (la position intermédiaire est bien ~sur la droite entre
  # deux points). Les points d'origine sont conservés ; on n'insère qu'entre eux.
  def densify_geometry(pts, step)
    pts = pts.select { |lng, lat, _| lng && lat }
    return pts if pts.size < 2

    out = [pts.first]
    pts.each_cons(2) do |a, b|
      d = haversine(a, b)
      n = (d / step).floor
      (1...n).each do |i|
        t = i.to_f / n
        out << lerp_point(a, b, t)
      end
      out << b
    end
    out
  end

  def lerp_point(a, b, t)
    lng = a[0] + (b[0] - a[0]) * t
    lat = a[1] + (b[1] - a[1]) * t
    ele = (a[2] && b[2]) ? a[2] + (b[2] - a[2]) * t : (a[2] || b[2])
    [lng, lat, ele]
  end

  # Distance en mètres entre deux points [lng, lat, ...].
  def haversine(a, b)
    r = 6_371_000.0
    lat1 = a[1] * Math::PI / 180
    lat2 = b[1] * Math::PI / 180
    dlat = lat2 - lat1
    dlng = (b[0] - a[0]) * Math::PI / 180
    h = Math.sin(dlat / 2)**2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlng / 2)**2
    2 * r * Math.asin(Math.sqrt(h))
  end
end
