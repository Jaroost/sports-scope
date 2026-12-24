# Natation : meilleurs temps par distance et vitesse critique de nage (CSS), l'équivalent
# de la FTP. Les meilleurs temps sont stockés par sortie (`swim_bests`), la CSS se calcule
# à la lecture. Tout ce qui décrit une seule sortie (séries, SWOLF, nages) vit côté front
# (`swim.ts`).
module SwimMetrics
  module_function

  DISTANCES = [50, 100, 200, 400, 1500].freeze
  # Plus vite que le record du monde du 50 m : une erreur de capteur, pas un temps.
  MIN_S_PER_100 = 40.0
  CSS_RANGE = (50..300) # secondes aux 100 m
  RECENT_DAYS = 90
  # Tolérance sur le bout de distance manquant : une montre en bassin de 25 yd ou un
  # compteur arrondi annonce 199,9 m pour un 200.
  DISTANCE_SLACK_M = 0.5

  def swim?(activity_type)
    t = activity_type.to_s.downcase
    t.include?("swim") || t.include?("nage")
  end

  # Meilleurs temps d'une sortie. Bassin seulement : en eau libre, les sauts du GPS
  # fabriqueraient des records. Le repos au mur compte (temps écoulé).
  def best_times(streams)
    return {} unless streams.is_a?(Hash)

    latlng = PeakPowerCurve.stream_values(streams, "latlng")
    return {} if latlng&.any?

    time = PeakPowerCurve.stream_values(streams, "time")
    dist = PeakPowerCurve.stream_values(streams, "distance")
    return {} unless time && dist

    points = time.zip(dist).select { |t, d| t && d }
    return {} if points.size < 2

    DISTANCES.each_with_object({}) do |target, out|
      seconds = fastest(points, target)
      out[target.to_s] = seconds.round(1) if seconds
    end
  end

  # Plus court temps pour couvrir `target` mètres (deux pointeurs). Le départ est pris
  # sur le dernier échantillon encore à `target` de l'arrivée, puis interpolé : sans ça
  # un échantillonnage espacé (Strava) rallongerait le temps.
  def fastest(points, target, min_s_per_100 = MIN_S_PER_100)
    best = nil
    i = 0
    need = target - DISTANCE_SLACK_M
    points.each do |t1, d1|
      next if d1 - points[i][1] < need

      i += 1 while d1 - points[i + 1][1] >= need
      t0, d0 = points[i]
      nxt_t, nxt_d = points[i + 1]
      excess = d1 - d0 - target
      t0 += (nxt_t - t0) * excess.fdiv(nxt_d - d0) if excess.positive? && nxt_d > d0
      seconds = (t1 - t0).to_f
      next if seconds < target * min_s_per_100 / 100

      best = seconds if best.nil? || seconds < best
    end
    best
  end

  # CSS = (T400 − T200) / 2, en secondes aux 100 m. nil hors de toute plausibilité.
  def css_from(t200, t400)
    return nil unless t200 && t400

    css = (t400 - t200) / 2.0
    CSS_RANGE.cover?(css) ? css.round(1) : nil
  end

  # CSS de l'athlète : saisie à la main, sinon estimée sur les meilleurs 200 et 400 m des
  # 90 derniers jours, sinon de tout l'historique. { s_per_100:, source: } ou nil.
  def css(user, rows = nil)
    manual = user.preferences.is_a?(Hash) ? user.preferences.dig("athlete", "css_manual").to_i : 0
    return { s_per_100: manual.to_f, source: "manual" } if CSS_RANGE.cover?(manual)

    rows ||= rows_for(user)
    cutoff = RECENT_DAYS.days.ago
    recent = rows.select { |r| r["started_at"] && r["started_at"].to_time >= cutoff }
    [[recent, "recent"], [rows, "alltime"]].each do |set, source|
      value = css_from(best_in(set, 200)&.first, best_in(set, 400)&.first)
      return { s_per_100: value, source: source } if value
    end
    nil
  end

  # [temps, ligne] du meilleur temps sur `distance`, ou nil.
  def best_in(rows, distance)
    rows.filter_map do |r|
      value = parse(r["swim_bests"])[distance.to_s]
      [value.to_f, r] if value.to_f.positive?
    end.min_by(&:first)
  end

  def rows_for(user)
    union = UserActivities.union_sql(user_id: user.id, columns: %w[name started_at activity_type swim_bests])
    UserActivities.select_all("SELECT * FROM (#{union}) rows", "SwimMetrics#rows_for")
                  .select { |r| swim?(r["activity_type"]) }
  end

  def parse(value)
    return value if value.is_a?(Hash)

    value.present? ? JSON.parse(value) : {}
  rescue JSON::ParserError
    {}
  end

  # Calcule les meilleurs temps des sorties qui ont des streams mais pas encore de
  # valeur (importées ou consultées avant cet ajout). `updated_at` est bumpé pour
  # invalider les caches versionnés par `UserActivities.data_version`.
  def backfill(user)
    [user.strava_activities, user.imported_activities].each do |scope|
      ids = scope.where("activity_type ~* 'swim|nage'").where(swim_bests: {}).with_streams.pluck(:id)
      ids.each do |id|
        record = scope.find(id)
        bests = best_times(record.effective_streams)
        record.update_columns(swim_bests: bests, updated_at: Time.current) if bests.any?
      end
    end
  end

  # Ce que la page d'une sortie ne peut pas calculer seule : la CSS et le rang de ses
  # meilleurs temps dans tout l'historique.
  def report(user, record, source)
    backfill(user)
    record.reload
    rows = rows_for(user)
    external_id = (source == "strava" ? record.strava_id : record.id).to_s
    bests = record.swim_bests.map do |distance, seconds|
      times = rows.filter_map { |r| parse(r["swim_bests"])[distance]&.to_f }
      others = rows.reject { |r| r["source"] == source && r["external_id"].to_s == external_id }
      previous = best_in(others, distance)&.first
      { distance: distance.to_i, seconds: seconds, rank: times.count { |t| t < seconds } + 1,
        count: times.size, previous_best: previous }
    end
    { css: css(user, rows), bests: bests.sort_by { |b| b[:distance] } }
  end
end
