class ProfilesController < ApplicationController
  before_action :require_login!

  # Bornes de validation pour les préférences numériques (cohérentes avec le front).
  RADIUS_RANGE = (200..5000)
  POI_ALERT_RANGE = (20..1000)
  MIN_GRADE_RANGE = (0.0..15.0)
  MIN_GAIN_RANGE = (0..1000)
  MIN_LENGTH_RANGE = (50..5000)
  GRADE_SMOOTHING_RANGE = (10..200)
  MERGE_GAP_RANGE = (0..2000)
  SPEED_RANGE = (3.0..80.0)
  TURN_ANOMALY_RANGE = (30..200)
  SNAP_WARN_RANGE = (10..200)
  NAV_ZOOM_RANGE = (14.0..40.0)
  NAV_FPS_RANGE = (0.5..60.0)
  NAV_LINE_WIDTH_RANGE = (2..200)
  OPACITY_RANGE = (0.0..1.0)
  ROUTE_WIDTH_RANGE = (2..12)
  HEX_COLOR = /\A#[0-9a-fA-F]{6}\z/
  # Bornes basses volontairement courtes : à pied, un virage annoncé 50 m à l'avance
  # laisse déjà 40 secondes de marche.
  NAV_TURN_ALERT_RANGE = (20..500)
  NAV_TURN_HINT_RANGE = (20..500)
  NAV_TURN_URGENT_RANGE = (5..50)
  NAV_TURN_REPEAT_RANGE = (500..10000)
  NAV_TURN_REPEAT_URGENT_RANGE = (500..10000)
  NAV_TURN_REPEAT_COUNT_RANGE = (1..10) # nombre de lectures à la suite du son de virage

  NAV_TURN_NOW_RANGE = (0..50)
  NAV_TURN_GREEN_HOLD_RANGE = (0..500)
  NAV_TURN_GREEN_HOLD_S_RANGE = (2..60)
  NAV_SOUND_VOLUME_RANGE = (0..200)
  NAV_TURN_MARKER_SIZE_RANGE = (5..200)
  NAV_AUTO_REROUTE_COOLDOWN_RANGE = (3..120)
  COUNTRY_CODES_MAX = 100
  FTP_MANUAL_RANGE = (50..600)     # watts plausibles pour une FTP saisie à la main
  WEIGHT_RANGE = (30.0..250.0)     # kg
  LTHR_MANUAL_RANGE = (100..220)   # bpm plausibles pour un seuil FC saisi à la main
  CSS_MANUAL_RANGE = SwimMetrics::CSS_RANGE # s aux 100 m, vitesse critique de nage

  # Objectif d'entraînement et sortie visée (cf. User::DEFAULT_PREFERENCES["training"]).
  # Miroir de `GOALS` / `EVENT_INTENSITY` dans useTrainingPlan.ts : c'est ce couple qui
  # fixe le plancher de fatigue, donc le plafond de charge du jour.
  ALLOWED_TRAINING_GOALS = %w[improve_fast improve_slow maintain peak].freeze
  ALLOWED_EVENT_INTENSITIES = %w[easy tempo race].freeze
  EVENT_DISTANCE_RANGE = (1..1000) # km — d'un critérium à une longue distance

  ALLOWED_MAP_STYLES = %w[cyclosm topo swisstopo swissgrau swissimage liberty ignplan ignortho atbasemap atgrau atortho debasemap degrau detopplus].freeze
  ALLOWED_OVERLAYS = %w[paths labels waymarked_cycling veloland mountainbikeland wanderland wanderwege skitouren schneeschuhrouten nordic_pistes].freeze
  ALLOWED_SPORTS = User::SPORTS

  # Profils BRouter proposés par sport (miroir du catalogue front brouter.ts /
  # PROFILES_BY_SPORT). Un profil n'est accepté que s'il est proposé pour son sport.
  ALLOWED_ROUTE_PROFILES = {
    "cycling" => %w[preset-cycling-trekking preset-cycling-fast preset-cycling-fast-quiet preset-cycling-shortest custom-cycling],
    "mtb" => %w[preset-mtb-gravel preset-mtb-trekking preset-mtb-shortest custom-mtb],
    "hiking" => %w[preset-hiking-mountain preset-hiking-easy preset-hiking-shortest custom-hiking],
    "snowshoe" => %w[snowshoe],
    "nordic" => %w[nordic],
    "skitour" => %w[skitour],
  }.freeze

  # GET /profile — page HTML qui monte l'îlot Vue UserProfile.
  def show
  end

  # DELETE /profile/strava — délie le compte Strava de l'utilisateur courant.
  def unlink_strava
    current_user.detach_strava!
    redirect_to profile_path, notice: t("profile.strava.unlinked")
  end

  # DELETE /profile/strava/activities — supprime toutes les activités Strava de
  # l'utilisateur (et ses runs de backfill de streams). Réversible : tout revient à
  # la prochaine synchronisation. N'affecte pas les imports .fit. Les analyses en
  # cache (charge, FTP, records) s'invalident seules (clé versionnée par le nombre
  # d'activités).
  def delete_strava_activities
    deleted = current_user.strava_activities.delete_all
    current_user.strava_backfill_runs.delete_all
    redirect_to profile_path, notice: t("profile.strava.activities_deleted", count: deleted)
  end

  # PATCH /api/profile/preferences — sauvegarde JSON des préférences.
  def update
    current_user.update!(preferences: sanitize_preferences(params[:preferences]))
    render json: { preferences: current_user.preferences_with_defaults }
  end

  # PATCH /api/athlete — met à jour uniquement les seuils athlète (FTP manuelle, poids),
  # en fusion dans les préférences existantes pour ne rien écraser d'autre.
  def update_athlete
    prefs = current_user.preferences.is_a?(Hash) ? current_user.preferences.deep_dup : {}
    prefs["athlete"] = sanitize_athlete(params[:athlete], current_user)
    current_user.update!(preferences: prefs)
    render json: { athlete: current_user.preferences_with_defaults["athlete"] }
  end

  # PATCH /api/companion_settings/map_style — même patron que `update_athlete` : en
  # fusion, jamais l'objet complet. Ouvre le fond de carte de la navigation guidée au
  # choix depuis l'appli compagnon, hors d'une sortie (elle n'a pas accès à
  # `NavControlsPanel`, masqué dans le WebView — voir le CLAUDE.md du dépôt compagnon).
  # `PATCH /api/profile/preferences` ne convenait pas ici : il attend l'objet complet
  # et assainit le reste, donc un appelant qui n'enverrait que ce réglage écraserait en
  # silence tous les autres (POI, recherche, entraînement…) avec leurs valeurs d'usine.
  def update_navigation_style
    prefs = current_user.preferences.is_a?(Hash) ? current_user.preferences.deep_dup : {}
    prefs["navigation"] ||= {}
    current = prefs["navigation"]["default_style"] || "swissgrau"
    prefs["navigation"]["default_style"] = allowed(params[:id], ALLOWED_MAP_STYLES, current)
    current_user.update!(preferences: prefs)
    render json: { default_style: current_user.preferences_with_defaults.dig("navigation", "default_style") }
  end

  # PATCH /api/profile/friends — réglages d'amis (visibilité par défaut, recherche), en
  # fusion comme `update_athlete` : la page Amis n'a pas l'objet complet de préférences.
  def update_friends
    prefs = current_user.preferences.is_a?(Hash) ? current_user.preferences.deep_dup : {}
    prefs["friends"] = sanitize_friends(params[:friends], current_user)
    current_user.update!(preferences: prefs)
    render json: { friends: current_user.preferences_with_defaults["friends"] }
  end

  # PATCH /api/profile/activity_stats — ordre et visibilité des sections de l'onglet
  # Statistiques d'une activité. En fusion, comme `update_athlete` : l'éditeur de
  # disposition n'a pas l'objet complet de préférences sous la main.
  def update_activity_stats
    prefs = current_user.preferences.is_a?(Hash) ? current_user.preferences.deep_dup : {}
    prefs["activity_stats"] = sanitize_activity_stats(params[:activity_stats], current_user)
    current_user.update!(preferences: prefs)
    render json: { activity_stats: current_user.preferences_with_defaults["activity_stats"] }
  end

  private

  def sanitize_preferences(raw)
    incoming = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : (raw || {})
    incoming = incoming.with_indifferent_access

    poi = incoming[:points_of_interest] || {}
    navigation = incoming[:navigation] || {}
    search = incoming[:search] || {}
    display = incoming[:display] || {}
    navbar = incoming[:navbar] || {}

    {
      "navbar" => {
        "items" => User.normalize_navbar_items(navbar[:items]),
      },
      "points_of_interest" => {
        "show_cemeteries" => to_bool(poi[:show_cemeteries], true),
        "show_bakeries" => to_bool(poi[:show_bakeries], true),
        "show_localities" => to_bool(poi[:show_localities], false),
        "show_water" => to_bool(poi[:show_water], true),
        "show_food" => to_bool(poi[:show_food], false),
        "show_viewpoints" => to_bool(poi[:show_viewpoints], false),
        "show_cols" => to_bool(poi[:show_cols], true),
        "show_toilets" => to_bool(poi[:show_toilets], false),
        "show_picnic" => to_bool(poi[:show_picnic], false),
        "show_parking" => to_bool(poi[:show_parking], false),
        "show_supermarkets" => to_bool(poi[:show_supermarkets], false),
        "show_stations" => to_bool(poi[:show_stations], false),
        "show_fuel" => to_bool(poi[:show_fuel], false),
        "radius_m" => clamp_int(poi[:radius_m], RADIUS_RANGE, 1500),
        "alert_m" => clamp_int(poi[:alert_m], POI_ALERT_RANGE, 100),
      },
      "navigation" => {
        "default_style" => allowed(navigation[:default_style], ALLOWED_MAP_STYLES, "swissgrau"),
        "zoom" => clamp_float(navigation[:zoom], NAV_ZOOM_RANGE, 17),
        "nav_fps" => clamp_float(navigation[:nav_fps], NAV_FPS_RANGE, 8),
        "sound_volume" => clamp_int(navigation[:sound_volume], NAV_SOUND_VOLUME_RANGE, 100),
        "show_climb_card" => to_bool(navigation[:show_climb_card], true),
        "auto_map_style" => to_bool(navigation[:auto_map_style], true),
        "auto_reroute" => to_bool(navigation[:auto_reroute], true),
        "auto_reroute_cooldown_s" => clamp_int(navigation[:auto_reroute_cooldown_s], NAV_AUTO_REROUTE_COOLDOWN_RANGE, 10),
      },
      "search" => {
        "country_codes" => sanitize_country_codes(search[:country_codes]),
        "worldwide_fallback" => to_bool(search[:worldwide_fallback], false),
      },
      "display" => {
        "default_sport" => allowed(display[:default_sport], ALLOWED_SPORTS, "cycling"),
        "show_grade_colors" => to_bool(display[:show_grade_colors], true),
        "show_elevation_chart" => to_bool(display[:show_elevation_chart], true),
        "show_chain_widget" => to_bool(display[:show_chain_widget], true),
        "show_performance_widget" => to_bool(display[:show_performance_widget], true),
        "show_friends_feed" => to_bool(display[:show_friends_feed], true),
        "home_order" => User.normalize_home_order(display[:home_order]),
      },
      "sports" => sanitize_sports(incoming[:sports] || {}),
      "map_switch" => sanitize_map_switch(incoming[:map_switch], current_user),
      # Le formulaire de profil (UserProfile.vue) n'envoie pas les seuils athlète :
      # sanitize_athlete retombe alors sur les valeurs déjà stockées pour ne pas les
      # effacer. Ils se modifient via PATCH /api/athlete (update_athlete).
      "athlete" => sanitize_athlete(incoming[:athlete], current_user),
      # Même contrat de préservation que les seuils athlète : le formulaire de profil
      # ne connaît pas l'objectif d'entraînement (il se règle sur la page Performances
      # et sur le widget d'accueil), et un enregistrement de profil ne doit pas le
      # ramener à « progresser doucement » dans le dos de l'utilisateur.
      "training" => sanitize_training(incoming[:training], current_user),
      # Même contrat de préservation : le formulaire de profil ne connaît pas la
      # disposition de l'onglet Statistiques, qui se compose sur la page d'activité.
      "activity_stats" => sanitize_activity_stats(incoming[:activity_stats], current_user),
      "friends" => sanitize_friends(incoming[:friends], current_user),
    }
  end

  def sanitize_friends(raw, user)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : (raw || {})
    raw = raw.with_indifferent_access
    {
      "default_visibility" => allowed(raw[:default_visibility], User::FRIEND_VISIBILITIES, user.friends_default_visibility),
      "discoverable" => to_bool(raw[:discoverable], user.friends_discoverable?),
    }
  end

  # Clé `sections` absente du payload ⇒ disposition déjà stockée.
  def sanitize_activity_stats(raw, user)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    raw = (raw || {}).with_indifferent_access
    existing = user.preferences.is_a?(Hash) ? (user.preferences["activity_stats"] || {}) : {}
    sections = raw.key?(:sections) ? raw[:sections] : existing["sections"]
    { "sections" => User.normalize_activity_stats_sections(sections) }
  end

  # Assainit l'objectif d'entraînement. Comme pour les seuils athlète, une clé absente
  # du payload retombe sur la valeur déjà stockée.
  #
  # `event` est le seul réglage à trois champs solidaires : une sortie objectif sans
  # date ni distance ne veut rien dire (l'affûtage se compte en jours, et le TSS visé
  # se déduit de la distance). Un événement incomplet vaut donc « pas d'objectif
  # daté » — le repli sur l'objectif générique, qui reste vrai — plutôt qu'un
  # événement à moitié rempli qui ferait dériver l'affûtage.
  def sanitize_training(raw, user)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    raw = (raw || {}).with_indifferent_access
    existing = user.preferences.is_a?(Hash) ? (user.preferences["training"] || {}) : {}

    goal = raw.key?(:goal) ? raw[:goal] : existing["goal"]
    event = raw.key?(:event) ? sanitize_target_event(raw[:event]) : sanitize_target_event(existing["event"])

    {
      "goal" => allowed(goal, ALLOWED_TRAINING_GOALS, "improve_slow"),
      "event" => event,
    }
  end

  def sanitize_target_event(raw)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    return nil unless raw.is_a?(Hash)

    raw = raw.with_indifferent_access
    date = iso_date(raw[:date])
    distance = clamp_int_or_nil(raw[:distance_km], EVENT_DISTANCE_RANGE)
    return nil if date.nil? || distance.nil?

    {
      "date" => date,
      "distance_km" => distance,
      "intensity" => allowed(raw[:intensity], ALLOWED_EVENT_INTENSITIES, "tempo"),
    }
  end

  # Date ISO renormalisée, nil si elle n'en est pas une. Passer par `Date` plutôt que
  # par une expression régulière : « 2026-02-31 » a la bonne forme et n'existe pas.
  def iso_date(value)
    Date.iso8601(value.to_s).iso8601
  rescue ArgumentError, TypeError
    nil
  end

  # Assainit les seuils athlète. Toute clé absente du payload retombe sur la valeur
  # déjà stockée (préservation). `ftp_manual_at` est (re)daté au jour du changement
  # de la FTP manuelle, préservé sinon, effacé quand on retire la valeur.
  def sanitize_athlete(raw, user)
    raw = raw.respond_to?(:to_unsafe_h) ? raw.to_unsafe_h : raw
    raw = (raw || {}).with_indifferent_access
    existing = user.preferences.is_a?(Hash) ? (user.preferences["athlete"] || {}) : {}

    ftp = raw.key?(:ftp_manual) ? clamp_int_or_nil(raw[:ftp_manual], FTP_MANUAL_RANGE) : clamp_int_or_nil(existing["ftp_manual"], FTP_MANUAL_RANGE)
    # Historique des pesées `[{date, kg}]` (trié, une pesée par jour). `weight_kg` en est
    # le dernier poids — gardé pour les lecteurs qui n'ont besoin que de la valeur courante.
    # Absent du payload : préservé tel quel (un poids unique d'avant l'historique reste valable).
    if raw.key?(:weights)
      weights = sanitize_weights(raw[:weights])
      weight = weights.last&.dig("kg")
    else
      weights = sanitize_weights(existing["weights"])
      weight = weights.any? ? weights.last["kg"] : clamp_float_or_nil(existing["weight_kg"], WEIGHT_RANGE)
    end
    lthr = raw.key?(:lthr_manual) ? clamp_int_or_nil(raw[:lthr_manual], LTHR_MANUAL_RANGE) : clamp_int_or_nil(existing["lthr_manual"], LTHR_MANUAL_RANGE)

    css = clamp_int_or_nil(raw.key?(:css_manual) ? raw[:css_manual] : existing["css_manual"], CSS_MANUAL_RANGE)

    {
      "css_manual" => css,
      "ftp_manual" => ftp,
      "ftp_manual_at" => manual_at(raw, existing, :ftp_manual, ftp, "ftp_manual", "ftp_manual_at"),
      "weight_kg" => weight,
      "weights" => weights,
      "lthr_manual" => lthr,
      "lthr_manual_at" => manual_at(raw, existing, :lthr_manual, lthr, "lthr_manual", "lthr_manual_at"),
    }
  end

  MAX_WEIGHTS = 1000

  # Pesées valides, une par date (la dernière saisie l'emporte), triées par date.
  def sanitize_weights(list)
    list = list.values if list.respond_to?(:values) && !list.is_a?(Array)
    by_date = {}
    Array(list).first(MAX_WEIGHTS).each do |entry|
      entry = entry.respond_to?(:to_unsafe_h) ? entry.to_unsafe_h : entry
      next unless entry.is_a?(Hash)

      entry = entry.with_indifferent_access
      date = iso_date(entry[:date])
      kg = clamp_float_or_nil(entry[:kg], WEIGHT_RANGE)
      by_date[date] = { "date" => date, "kg" => kg } if date && kg
    end
    by_date.values.sort_by { |w| w["date"] }
  end

  # Date de saisie d'un seuil manuel : (re)datée au jour du changement de valeur,
  # préservée si inchangée, effacée quand on retire la valeur, intacte si le payload
  # ne touche pas à ce champ (préservation lors d'un save de profil).
  def manual_at(raw, existing, key, value, value_col, at_col)
    return existing[at_col] unless raw.key?(key)
    return nil unless value

    existing[value_col].to_i != value ? Date.current.iso8601 : existing[at_col]
  end

  # Un bloc par sport connu, quoi qu'envoie le client : un sport inconnu est ignoré,
  # un sport manquant retombe entièrement sur ses défauts.
  def sanitize_sports(sports)
    User::DEFAULT_PREFERENCES["sports"].each_with_object({}) do |(sport, defaults), result|
      result[sport] = sanitize_sport(sport, sports[sport] || {}, defaults)
    end
  end

  def sanitize_sport(sport, raw, defaults)
    map = raw[:map] || {}
    route = raw[:route] || {}
    climb = raw[:climb_detection] || {}
    navigation = raw[:navigation] || {}

    {
      "speed" => clamp_float(raw[:speed], SPEED_RANGE, defaults["speed"]),
      "route_profile" => sanitize_route_profile(sport, raw[:route_profile], defaults["route_profile"]),
      "turn_anomaly_m" => clamp_int(raw[:turn_anomaly_m], TURN_ANOMALY_RANGE, defaults["turn_anomaly_m"]),
      "snap_warn_m" => clamp_int(raw[:snap_warn_m], SNAP_WARN_RANGE, defaults["snap_warn_m"]),
      "map" => {
        "overlays" => sanitize_overlays(map[:overlays]),
      },
      "route" => {
        "color" => hex_color(route[:color], defaults.dig("route", "color")),
        "opacity" => clamp_float(route[:opacity], OPACITY_RANGE, defaults.dig("route", "opacity")),
        "width" => clamp_int(route[:width], ROUTE_WIDTH_RANGE, defaults.dig("route", "width")),
      },
      "climb_detection" => {
        "min_grade" => clamp_float(climb[:min_grade], MIN_GRADE_RANGE, defaults.dig("climb_detection", "min_grade")),
        "min_gain_m" => clamp_int(climb[:min_gain_m], MIN_GAIN_RANGE, defaults.dig("climb_detection", "min_gain_m")),
        "min_length_m" => clamp_int(climb[:min_length_m], MIN_LENGTH_RANGE, defaults.dig("climb_detection", "min_length_m")),
        "grade_smoothing_m" => clamp_int(climb[:grade_smoothing_m], GRADE_SMOOTHING_RANGE, defaults.dig("climb_detection", "grade_smoothing_m")),
        "merge_gap_m" => clamp_int(climb[:merge_gap_m], MERGE_GAP_RANGE, defaults.dig("climb_detection", "merge_gap_m")),
      },
      "navigation" => sanitize_sport_navigation(navigation, defaults["navigation"]),
    }
  end

  def sanitize_sport_navigation(navigation, defaults)
    {
      "line_width" => clamp_int(navigation[:line_width], NAV_LINE_WIDTH_RANGE, defaults["line_width"]),
      "line_color" => hex_color(navigation[:line_color], defaults["line_color"]),
      "line_opacity" => clamp_float(navigation[:line_opacity], OPACITY_RANGE, defaults["line_opacity"]),
      "turn_marker_size" => clamp_int(navigation[:turn_marker_size], NAV_TURN_MARKER_SIZE_RANGE, defaults["turn_marker_size"]),
      "turn_marker_color" => hex_color(navigation[:turn_marker_color], defaults["turn_marker_color"]),
      "turn_marker_icon_color" => hex_color(navigation[:turn_marker_icon_color], defaults["turn_marker_icon_color"]),
      "turn_alert_m" => clamp_int(navigation[:turn_alert_m], NAV_TURN_ALERT_RANGE, defaults["turn_alert_m"]),
      "turn_hint_m" => clamp_int(navigation[:turn_hint_m], NAV_TURN_HINT_RANGE, defaults["turn_hint_m"]),
      "turn_urgent_m" => clamp_int(navigation[:turn_urgent_m], NAV_TURN_URGENT_RANGE, defaults["turn_urgent_m"]),
      "turn_now_m" => clamp_int(navigation[:turn_now_m], NAV_TURN_NOW_RANGE, defaults["turn_now_m"]),
      "turn_repeat_count" => clamp_int(navigation[:turn_repeat_count], NAV_TURN_REPEAT_COUNT_RANGE, defaults["turn_repeat_count"]),
      "turn_repeat" => to_bool(navigation[:turn_repeat], defaults["turn_repeat"]),
      "turn_repeat_ms" => clamp_int(navigation[:turn_repeat_ms], NAV_TURN_REPEAT_RANGE, defaults["turn_repeat_ms"]),
      "turn_repeat_urgent_count" => clamp_int(navigation[:turn_repeat_urgent_count], NAV_TURN_REPEAT_COUNT_RANGE, defaults["turn_repeat_urgent_count"]),
      "turn_repeat_urgent" => to_bool(navigation[:turn_repeat_urgent], defaults["turn_repeat_urgent"]),
      "turn_repeat_urgent_ms" => clamp_int(navigation[:turn_repeat_urgent_ms], NAV_TURN_REPEAT_URGENT_RANGE, defaults["turn_repeat_urgent_ms"]),
      "turn_green_hold_m" => clamp_int(navigation[:turn_green_hold_m], NAV_TURN_GREEN_HOLD_RANGE, defaults["turn_green_hold_m"]),
      "turn_green_hold_s" => clamp_int(navigation[:turn_green_hold_s], NAV_TURN_GREEN_HOLD_S_RANGE, defaults["turn_green_hold_s"]),
    }
  end

  # Réglage commun à tous les sports : fond favori, fonds de secours (ordre d'essai) et bascule auto.
  # Clé absente du payload (client plus ancien) ⇒ réglage déjà stocké, pas un effacement.
  def sanitize_map_switch(raw, user)
    raw = user.preferences_with_defaults["map_switch"] unless raw.is_a?(Hash)
    raw = raw.with_indifferent_access
    fallbacks = sanitize_fallback_styles(raw[:fallback_styles])
    current = user.preferences_with_defaults["map_switch"]["default_style"]
    {
      "default_style" => allowed(raw[:default_style], ALLOWED_MAP_STYLES, current),
      "fallback_styles" => fallbacks,
      "auto_switch" => fallbacks.any? && to_bool(raw[:auto_switch], false),
    }
  end

  # Garde uniquement les ids d'overlay connus, dédoublonnés et dans l'ordre reçu.
  # Fonds de secours de la bascule automatique : l'ordre reçu est l'ordre d'essai. Le
  # premier élément (ancien `fallback_style`, chaîne seule) est toléré.
  MAX_FALLBACK_STYLES = 4
  def sanitize_fallback_styles(value)
    Array(value).map(&:to_s).uniq.select { |id| ALLOWED_MAP_STYLES.include?(id) }.first(MAX_FALLBACK_STYLES)
  end

  def sanitize_overlays(value)
    return [] unless value.is_a?(Array)
    value.map(&:to_s).uniq.select { |id| ALLOWED_OVERLAYS.include?(id) }
  end

  # Codes pays (ISO 3166-1 alpha-2) de la priorisation de recherche : on conserve
  # l'ordre reçu (= priorité), normalisé en minuscules, dédoublonné, en ne gardant
  # que les codes bien formés (2 lettres) et borné en longueur. La liste peut être
  # vide (recherche directement mondiale) ; on ne réinjecte pas les défauts ici,
  # sans quoi l'utilisateur ne pourrait jamais tout retirer.
  def sanitize_country_codes(value)
    return User::DEFAULT_PREFERENCES.dig("search", "country_codes") unless value.is_a?(Array)
    value.map { |c| c.to_s.downcase }.uniq.select { |c| c.match?(/\A[a-z]{2}\z/) }.first(COUNTRY_CODES_MAX)
  end

  # N'accepte qu'un profil proposé pour ce sport, sinon repli sur le défaut : pas de
  # combinaison incohérente type rando + profil vélo.
  def sanitize_route_profile(sport, value, default)
    RoutingProfileSpec.normalize(value, ALLOWED_ROUTE_PROFILES.fetch(sport, [])) || default
  end

  def to_bool(value, default)
    return default if value.nil?
    ActiveModel::Type::Boolean.new.cast(value)
  end

  def allowed(value, list, default)
    list.include?(value.to_s) ? value.to_s : default
  end

  # Couleur hexadécimale #rrggbb, normalisée en minuscules ; repli sur le défaut sinon.
  def hex_color(value, default)
    value.to_s.match?(HEX_COLOR) ? value.to_s.downcase : default
  end

  def clamp_int(value, range, default)
    n = Integer(value, exception: false)
    return default if n.nil?
    n.clamp(range.min, range.max)
  end

  def clamp_float(value, range, default)
    n = Float(value, exception: false)
    return default if n.nil?
    n.clamp(range.min, range.max).round(1)
  end

  # Variantes préservant nil : une valeur absente/vide/invalide vaut « non renseigné »
  # (les seuils athlète sont optionnels), au lieu de retomber sur un défaut.
  def clamp_int_or_nil(value, range)
    return nil if value.nil? || value.to_s.strip.empty?
    n = Integer(value, exception: false)
    return nil if n.nil?
    n.clamp(range.min, range.max)
  end

  def clamp_float_or_nil(value, range)
    return nil if value.nil? || value.to_s.strip.empty?
    n = Float(value, exception: false)
    return nil if n.nil?
    n.clamp(range.min, range.max).round(1)
  end
end
