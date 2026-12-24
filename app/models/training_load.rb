# Modèle « forme / fatigue » (Performance Management Chart) : à partir du TSS
# quotidien de toutes les activités, on dérive par moyennes mobiles exponentielles :
#   • CTL (Chronic Training Load, 42 j)  → « forme de fond » (fitness)
#   • ATL (Acute Training Load,   7 j)   → « fatigue »
#   • TSB (Training Stress Balance)      → CTL − ATL = « fraîcheur / forme du jour »
#
# Le TSS de chaque sortie est calculé en cascade (couverture complète) :
#   1. puissance : IF = NP / FTP(date), TSS = h × IF² × 100      (le plus fiable)
#   2. FC        : IF = FC_moy / LTHR,  TSS = h × IF² × 100      (repli)
#   3. estimation: IF par défaut selon le sport                  (dernier recours)
#
# NP est pré-stocké par activité (`normalized_power`) ; le TSS, lui, se calcule ici
# car il dépend de seuils modifiables (FTP variable dans le temps, LTHR). On ne
# charge donc JAMAIS les streams ici (colonnes de résumé + NP seulement).
module TrainingLoad
  module_function

  CTL_DAYS = 42
  ATL_DAYS = 7
  INTENSITY_CAP = 1.5 # borne l'IF pour éviter des TSS absurdes sur données bancales

  # Ratio charge aiguë / chronique (ACWR) : fenêtres de moyenne du TSS quotidien.
  ACWR_ACUTE_DAYS = 7
  ACWR_CHRONIC_DAYS = 28

  # Fenêtre (jours) de la répartition du temps par zone d'intensité : ~6 semaines,
  # comme la FTP, pour refléter l'entraînement RÉCENT et non l'historique complet.
  ZONE_WINDOW_DAYS = 42

  # Facteur d'intensité par défaut (sorties sans puissance ni FC), par sport.
  # TSS/h ≈ IF² × 100 : vélo≈49, course≈56, ski≈30, rando≈25.
  ESTIMATED_IF = {
    'cycling' => 0.70, 'running' => 0.75, 'ski' => 0.55,
    'skitour' => 0.55, 'nordic' => 0.55,
    'hiking' => 0.50, 'swimming' => 0.70, 'other' => 0.60
  }.freeze

  # ── Puissance normalisée (NP) ───────────────────────────────────────────────
  # Moyenne mobile 30 s de la puissance, élevée à la puissance 4, moyennée, puis
  # racine 4e. Suppose un échantillonnage ~1 Hz (Strava/FIT). NULL si pas de watts.
  def normalized_power(streams)
    watts = PeakPowerCurve.stream_values(streams, 'watts')
    return nil unless watts.is_a?(Array) && watts.length >= 30

    clean = watts.map { |x| x.is_a?(Numeric) && x.finite? ? x.to_f : 0.0 }
    window = 30
    rolling = []
    sum = 0.0
    clean.each_with_index do |val, i|
      sum += val
      sum -= clean[i - window] if i >= window
      rolling << sum / window if i >= window - 1
    end
    return nil if rolling.empty?

    np = (rolling.sum { |r| r**4 } / rolling.length)**0.25
    np.finite? && np.positive? ? np.round(1) : nil
  end

  # Durée de vie des analyses mises en cache. La clé est versionnée (activités +
  # seuils athlète) donc l'invalidation est immédiate ; le TTL ne sert qu'à borner
  # la taille du store pour les versions périmées.
  CACHE_TTL = 12.hours
  # À incrémenter quand la FORME du payload change : sans ça, les entrées déjà en
  # cache (12 h) resserviraient sans les nouveaux champs. v2 = ajout de `weight_kg`
  # aux seuils (estimation du TSS d'un itinéraire, cf. routeLoad.ts) ;
  # v3 = ajout de `typical_speed_samples` ; v4 = ajout de `started_at` par activité
  # (le front en fait l'heure de la dernière sortie du jour pour dater le « réalisé ») ;
  # v5 = ajout de `distance_m` par activité et par jour (total km de la semaine) ;
  # v6 = ajout de `lo`/`hi` (bornes bpm/W) à chaque zone d'intensité ;
  # v7 = LTHR estimé sur les courbes cardio persistées (+ `lthr_method`, `lthr_stale`).
  # v8 = TSS natation à l'allure (source `pace`, couverture `pace`).
  CACHE_VERSION = 'v8'

  # ── Payload complet consommé par le front ───────────────────────────────────
  # Mis en cache : recalcul lourd (union des 2 tables + EWMA quotidiennes). La clé
  # inclut la version des activités ET des seuils → invalidé dès qu'une sortie ou
  # un seuil (FTP/LTHR) change.
  def summary(user)
    Rails.cache.fetch(cache_key(user, 'summary'), expires_in: CACHE_TTL) { compute_summary(user) }
  end

  def compute_summary(user)
    rows = load_rows(user)
    return empty_summary if rows.empty?

    ftp_at = build_ftp_resolver(user)
    lthr_info = lthr(user, rows)
    css = SwimMetrics.css(user)&.dig(:s_per_100)

    daily = Hash.new(0.0)
    daily_activities = Hash.new { |h, k| h[k] = [] }
    coverage = Hash.new(0)
    rows.each do |row|
      date = parse_date(row['started_at'])
      next unless date

      res = activity_tss(row, ftp: ftp_at.call(date), lthr: lthr_info[:value], css: css)
      next unless res

      daily[date] += res[:tss]
      coverage[res[:source]] += 1
      daily_activities[date] << {
        source: row['source'], external_id: row['external_id'],
        name: row['name'], tss: res[:tss], source_tss: res[:source],
        # Type Strava (Ride, Run, Hike…) : le front en dérive l'icône du sport, comme sur
        # la liste des activités récentes (cf. activityIcon).
        activity_type: row['activity_type'],
        # Heure de départ (ISO) : le front compare la plus tardive du jour à la date de
        # création d'un plan pour décider s'il a réellement été réalisé (cf. WeekPlanner).
        started_at: iso_time(row['started_at']),
        # Distance (m) : cumulée par jour (cf. attach_activities) pour le total km
        # hebdomadaire. 0 quand la sortie n'en porte pas (home-trainer, natation…).
        distance_m: numeric(row['distance_m'])&.round || 0
      }
    end
    return empty_summary if daily.empty?

    series = performance_management(daily)
    attach_activities(series, daily_activities)
    current = series.last

    {
      current: current.merge(form_zone: form_zone(current[:tsb]), acwr_zone: acwr_zone(current[:acwr])),
      series: series,
      zones: zone_distribution(user, ftp_at: ftp_at, lthr: lthr_info[:value]),
      coverage: {
        power: coverage['power'], hr: coverage['hr'], pace: coverage['pace'],
        estimated: coverage['estimated'], total: coverage.values.sum
      },
      thresholds: {
        ftp_current: ftp_at.call(Time.zone.today),
        # Poids athlète : le front en a besoin pour estimer la puissance (donc le TSS)
        # d'un itinéraire à partir de sa vitesse et de son D+.
        weight_kg: FtpEstimator.weight_kg(user),
        lthr: lthr_info[:value],
        lthr_source: lthr_info[:source],
        lthr_auto: lthr_info[:auto],
        # Comment l'estimation a été obtenue (`lthr_20min`, `lthr_60min`,
        # `hr_max_proxy`) : c'est ce qui distingue une mesure d'un ordre de grandeur,
        # et le front n'avertit que dans le second cas.
        lthr_method: lthr_info[:method],
        lthr_stale: lthr_info[:stale],
        typical_speed_kmh: typical_cycling_speed(rows),
        # Nombre de sorties derrière la médiane : le front en fait un indice de
        # fiabilité avant de proposer cette vitesse.
        typical_speed_samples: cycling_speeds(rows).length,
        longest_ride_min: longest_recent_ride_min(rows)
      }
    }
  end

  # TSS par activité, indexé par [source, external_id], pour toutes les sorties de
  # l'utilisateur — sert à afficher la charge de chaque séance (tableau de bord).
  # Réutilise les mêmes résolveurs de seuils que la charge d'entraînement (FTP
  # variable dans le temps, LTHR) et ne charge jamais les streams (colonnes de
  # résumé + NP, comme `summary`). Renvoie {} si aucune activité.
  def tss_by_activity(user)
    Rails.cache.fetch(cache_key(user, 'tss_by_activity'), expires_in: CACHE_TTL) { compute_tss_by_activity(user) }
  end

  def compute_tss_by_activity(user)
    rows = load_rows(user)
    return {} if rows.empty?

    ftp_at = build_ftp_resolver(user)
    lthr_value = lthr(user, rows)[:value]
    css = SwimMetrics.css(user)&.dig(:s_per_100)
    rows.each_with_object({}) do |row, acc|
      date = parse_date(row['started_at'])
      next unless date

      res = activity_tss(row, ftp: ftp_at.call(date), lthr: lthr_value, css: css)
      next unless res

      acc[[row['source'], row['external_id'].to_s]] = { tss: res[:tss], source: res[:source] }
    end
  end

  # TSS d'UNE activité (page de détail). Renvoie { tss:, source: } ou nil. Passe
  # par `tss_by_activity` (une passe sur toutes les sorties) car les seuils
  # dépendent de l'historique complet (FTP glissante, auto-LTHR) : le coût est le
  # même que pour une seule activité.
  def tss_for(user, source, external_id)
    tss_by_activity(user)[[source, external_id.to_s]]
  end

  # Forme (fraîcheur) de l'athlète À L'ENTRÉE d'une séance datée — le contexte
  # « étais-je frais ou cramé ce jour-là ? » sur la page d'activité. On prend le
  # point de série de la VEILLE : ce jour-là n'inclut pas encore le TSS de la séance,
  # donc son TSB décrit bien l'état AVANT l'effort. Réutilise la série déjà mise en
  # cache (`summary`). L'ACWR, lui, décrit un risque de pic de charge SUR LES JOURS
  # QUI SUIVENT la séance (moyenne acute/chronic incluant le TSS du jour) : on le lit
  # donc sur le jour même, pas la veille. Renvoie { ctl:, atl:, tsb:, form_zone:,
  # acwr:, acwr_zone: } ou nil si la date tombe hors de l'historique de forme.
  def form_on(user, date)
    day = parse_date(date)
    return nil unless day

    series = summary(user)[:series]
    return nil if series.blank?

    entering = (day - 1).iso8601
    point = series.find { |p| p[:date] == entering }
    # Séance au tout premier jour d'historique : pas de veille, on prend le jour même
    # (la forme de fond part de zéro, valeur indicative).
    point ||= series.find { |p| p[:date] == day.iso8601 }
    return nil unless point

    same_day = series.find { |p| p[:date] == day.iso8601 } || point

    {
      ctl: point[:ctl], atl: point[:atl], tsb: point[:tsb], form_zone: form_zone(point[:tsb]),
      acwr: same_day[:acwr], acwr_zone: acwr_zone(same_day[:acwr])
    }
  end

  # ── TSS d'une activité (cascade puissance → FC → estimation) ─────────────────
  # Natation : l'allure rapportée à la CSS passe avant le cardio, peu fiable dans l'eau.
  def activity_tss(row, ftp:, lthr:, css: nil)
    secs = row['moving_time_s'].to_i
    return nil if secs <= 0

    hours = secs / 3600.0
    swim = swim_tss(row, secs, css)
    return swim if swim

    np = numeric(row['normalized_power'])
    if np&.positive? && ftp&.positive?
      return tss_from_if(hours, np / ftp, 'power')
    end

    hr = numeric(row['average_heartrate']) unless row['hr_ignored']
    if hr&.positive? && lthr&.positive?
      return tss_from_if(hours, hr / lthr, 'hr')
    end

    intensity = ESTIMATED_IF[PerformanceRecords.sport_category(row['activity_type'])] || ESTIMATED_IF['other']
    tss_from_if(hours, intensity, 'estimated')
  end

  # sTSS : h × IF³ × 100, IF = vitesse moyenne / vitesse critique (le cube traduit la
  # résistance de l'eau). nil sans CSS ni distance, ou hors natation.
  def swim_tss(row, secs, css)
    return nil unless css&.positive? && SwimMetrics.swim?(row['activity_type'])

    distance = numeric(row['distance_m'])
    return nil unless distance&.positive?

    intensity = (distance / secs / (100.0 / css)).clamp(0.0, INTENSITY_CAP)
    { tss: (secs / 3600.0 * intensity**3 * 100).round(1), source: 'pace', intensity: intensity.round(3) }
  end

  def tss_from_if(hours, intensity, source)
    intensity = intensity.clamp(0.0, INTENSITY_CAP)
    { tss: (hours * intensity**2 * 100).round(1), source: source, intensity: intensity.round(3) }
  end

  # ── Moyennes mobiles exponentielles CTL/ATL/TSB, jour par jour ───────────────
  def performance_management(daily)
    from = daily.keys.min
    to = Time.zone.today
    k_ctl = 1 - Math.exp(-1.0 / CTL_DAYS)
    k_atl = 1 - Math.exp(-1.0 / ATL_DAYS)

    ctl = 0.0
    atl = 0.0
    loads = []
    series = []
    (from..to).each do |day|
      tss = daily[day] || 0.0
      loads << tss
      ctl += (tss - ctl) * k_ctl
      atl += (tss - atl) * k_atl
      series << {
        date: day.iso8601, tss: tss.round(1),
        ctl: ctl.round(1), atl: atl.round(1), tsb: (ctl - atl).round(1),
        acwr: acwr_at(loads)
      }
    end
    series
  end

  # Ratio charge aiguë / chronique (rolling) : moyenne du TSS quotidien sur 7 j sur la
  # moyenne sur 28 j (jours de repos = 0 inclus). nil tant qu'on n'a pas 28 j
  # d'historique (artefact de démarrage) ou si la charge chronique est nulle.
  # `loads` = TSS quotidiens dans l'ordre chronologique, jusqu'au jour courant.
  def acwr_at(loads)
    return nil if loads.length < ACWR_CHRONIC_DAYS

    acute = loads.last(ACWR_ACUTE_DAYS).sum / ACWR_ACUTE_DAYS.to_f
    chronic = loads.last(ACWR_CHRONIC_DAYS).sum / ACWR_CHRONIC_DAYS.to_f
    return nil unless chronic.positive?

    (acute / chronic).round(2)
  end

  # Zone de risque de l'ACWR (« sweet spot » 0,8–1,3). Clés interprétées côté front.
  def acwr_zone(acwr)
    return nil if acwr.nil?
    return 'detraining' if acwr < 0.8
    return 'optimal' if acwr <= 1.3
    return 'caution' if acwr <= 1.5

    'high_risk'
  end

  # ── Répartition du temps par zone d'intensité (FC & puissance), 6 dernières
  # semaines. FC : un seul seuil courant (LTHR) → on cumule les histogrammes puis on
  # classe une fois. Puissance : la FTP varie dans le temps → on classe chaque sortie
  # avec la FTP de sa date, puis on cumule les secondes par zone. Vélo uniquement pour
  # la puissance. Renvoie nil pour un canal sans données ou sans seuil. ─────────────
  def zone_distribution(user, ftp_at:, lthr:)
    cutoff = ZONE_WINDOW_DAYS.days.ago.to_date
    hr_hist = Hash.new(0.0)
    power_zone_secs = Hash.new(0.0)

    zone_rows(user, cutoff).each do |a|
      ZoneDistribution.merge_zone_seconds(hr_hist, a[:hr_histogram])
      next unless PerformanceRecords.sport_category(a[:activity_type]) == 'cycling'

      ZoneDistribution.merge_zone_seconds(
        power_zone_secs,
        ZoneDistribution.bucketize(a[:power_histogram], ftp_at.call(a[:date]),
                                   ZoneDistribution::POWER_ZONES, ZoneDistribution::POWER_BUCKET)
      )
    end

    hr_zone_secs = ZoneDistribution.bucketize(hr_hist, lthr, ZoneDistribution::HR_ZONES, ZoneDistribution::HR_BUCKET)
    {
      window_days: ZONE_WINDOW_DAYS,
      hr: ZoneDistribution.present(hr_zone_secs, ZoneDistribution::HR_ZONES, lthr),
      # Bornes en watts exprimées avec la FTP COURANTE (celle affichée en référence) :
      # le classement, lui, a utilisé la FTP de la date de chaque sortie.
      power: ZoneDistribution.present(power_zone_secs, ZoneDistribution::POWER_ZONES, ftp_at.call(Time.zone.today))
    }
  end

  # Activités récentes (les 2 sources) réduites à ce qu'il faut pour les zones :
  # date, type, et les deux histogrammes pré-calculés. On `select` explicitement pour
  # ne PAS charger la colonne `streams` (volumineuse).
  def zone_rows(user, cutoff)
    cols = %i[started_at activity_type hr_histogram power_histogram]
    strava = user.strava_activities.counted.where(started_at: cutoff..).select(cols)
    imported = user.imported_activities.where(started_at: cutoff..).select(cols)
    (strava.to_a + imported.to_a).filter_map do |a|
      date = a.started_at&.to_date
      next unless date

      { date: date, activity_type: a.activity_type,
        hr_histogram: a.hr_histogram || {}, power_histogram: a.power_histogram || {} }
    end
  end

  # ── Répartition par zone d'intensité d'UNE activité (onglet « Zones » du détail) ─
  # Reprend les histogrammes pré-calculés de la sortie et les MÊMES seuils courants
  # que la page performance (LTHR courant, FTP de la date de la sortie), pour une
  # répartition cohérente entre les deux pages. Puissance : seulement pour le vélo.
  # `recent` : même forme, mais sur les ZONE_WINDOW_DAYS derniers jours (`summary`,
  # déjà en cache) — sert au front à situer CETTE séance face aux habitudes récentes,
  # plutôt que de la lire seule. Renvoie `{ hr:, power:, lthr:, ftp:, recent: }` —
  # hr/power nil si le canal manque, recent nil sans historique récent.
  def zones_for_activity(user, activity)
    return nil unless activity

    lthr_value = lthr(user, load_rows(user))[:value]
    date = activity.started_at&.to_date || Time.zone.today
    cycling = PerformanceRecords.sport_category(activity.activity_type) == 'cycling'
    ftp = cycling ? build_ftp_resolver(user).call(date) : nil

    hr_secs = ZoneDistribution.bucketize(
      activity_histogram(activity, 'heartrate', ZoneDistribution::HR_BUCKET),
      lthr_value, ZoneDistribution::HR_ZONES, ZoneDistribution::HR_BUCKET
    )
    power_secs = cycling ? ZoneDistribution.bucketize(
      activity_histogram(activity, 'watts', ZoneDistribution::POWER_BUCKET),
      ftp, ZoneDistribution::POWER_ZONES, ZoneDistribution::POWER_BUCKET
    ) : {}

    recent = summary(user)[:zones]

    {
      hr: ZoneDistribution.present(hr_secs, ZoneDistribution::HR_ZONES, lthr_value),
      power: ZoneDistribution.present(power_secs, ZoneDistribution::POWER_ZONES, ftp),
      lthr: lthr_value,
      ftp: ftp,
      recent: recent && { hr: recent[:hr], power: recent[:power], window_days: recent[:window_days] }
    }
  end

  # Histogramme d'un canal pour une sortie : le pré-calculé (store_streams!) s'il
  # existe, sinon recalculé à la volée depuis les streams (sorties consultées avant
  # que le backfill d'histogrammes n'ait tourné). {} sans streams.
  def activity_histogram(activity, channel, bucket)
    stored = channel == 'heartrate' ? activity.hr_histogram : activity.power_histogram
    return stored if stored.present?
    return {} unless activity.effective_streams.is_a?(Hash)

    ZoneDistribution.histogram(activity.effective_streams, channel, bucket)
  end

  # Attache à chaque point de série les activités du jour (triées par TSS décroissant),
  # pour permettre au front d'ouvrir la séance principale au clic. Jours de repos → [].
  # La distance du jour est la somme de celles des activités : le front en cumule les
  # jours de la semaine pour afficher le total km à côté du total TSS.
  def attach_activities(series, daily_activities)
    by_iso = daily_activities.transform_keys(&:iso8601)
    series.each do |point|
      acts = by_iso[point[:date]] || []
      point[:activities] = acts.sort_by { |a| -a[:tss] }
      point[:distance_m] = acts.sum { |a| a[:distance_m].to_i }
    end
    series
  end

  # Zone de forme (TSB) — clés interprétées côté front (couleur + libellé + aide).
  def form_zone(tsb)
    return 'very_fresh' if tsb >= 20
    return 'fresh' if tsb >= 5
    return 'neutral' if tsb >= -10
    return 'productive' if tsb >= -30

    'overreaching'
  end

  # ── Seuils ───────────────────────────────────────────────────────────────────
  # FTP effective à une date : valeur manuelle à partir de sa date de saisie, sinon
  # l'estimation auto (fenêtre glissante) du mois de l'activité, sinon l'estimation
  # tous-temps. Retourne un lambda (date -> watts|nil).
  def build_ftp_resolver(user)
    acts = FtpEstimator.cycling_power_activities(user)
    monthly = FtpEstimator.history(acts).map { |p| [Date.parse("#{p[:date]}-01"), p[:watts]] }
    alltime = FtpEstimator.estimate_between(acts, nil, nil)&.dig(:watts)
    manual = FtpEstimator.manual_ftp(user)
    manual_at = parse_date(FtpEstimator.manual_at(user))

    lambda do |date|
      return manual if manual&.positive? && manual_at && date >= manual_at

      applicable = monthly.select { |month_start, _| month_start <= date }.max_by(&:first)
      applicable&.last || alltime || (manual&.positive? ? manual : nil)
    end
  end

  # LTHR effectif (bpm) : valeur manuelle si renseignée, sinon estimation.
  #
  # Trois rangs, du plus fiable au moins fiable, et `method` dit lequel a servi :
  #   1. `manual` — une valeur de test, saisie dans les préférences ;
  #   2. `lthr_20min` / `lthr_60min` — `LthrEstimator`, sur les courbes cardio
  #      persistées des sorties vélo (une vraie mesure d'effort soutenu) ;
  #   3. `hr_max_proxy` — le vieux repli grossier ci-dessous, pour qui n'a pas de
  #      courbe cardio à vélo : coureur à pied, ou sorties Strava dont les streams
  #      n'ont jamais été récupérés.
  #
  # `auto` reste le bpm brut de l'estimation (le front l'affiche tel quel).
  def lthr(user, rows)
    # Sans l'historique : c'est la valeur du jour qui sert au TSS, et la série
    # mensuelle a son propre appel depuis la page Performances.
    summary = LthrEstimator.summary(user, with_history: false)
    manual = summary[:manual][:bpm]
    estimated = summary.dig(:auto, :bpm)
    auto = estimated || auto_lthr(rows)
    value = manual&.positive? ? manual : auto

    {
      value: value,
      auto: auto,
      source: (manual&.positive? ? 'manual' : (auto ? 'auto' : nil)),
      method: if manual&.positive?
                nil
              else
                estimated ? summary.dig(:auto, :method) : (auto ? 'hr_max_proxy' : nil)
              end,
      # Seulement quand l'estimation a dû sortir de la fenêtre glissante : un seuil
      # de l'hiver dernier reste utilisable, mais le front doit pouvoir le dire.
      stale: estimated ? summary.dig(:current, :stale) : false
    }
  end

  # Vitesses moyennes (m/s) des sorties vélo, telles qu'enregistrées. Attention :
  # la catégorie « cycling » agrège route ET VTT (cf. PerformanceRecords::SPORT_MATCHERS),
  # la médiane qui en découle mélange donc les deux pratiques.
  def cycling_speeds(rows)
    rows.filter_map do |r|
      next unless PerformanceRecords.sport_category(r['activity_type']) == 'cycling'

      v = numeric(r['average_speed'])
      v if v&.positive?
    end
  end

  # Vitesse « habituelle » à vélo (km/h) = médiane des vitesses moyennes des sorties
  # vélo. Sert à traduire une durée recommandée en distance approximative, et à
  # proposer une vitesse réaliste dans le créateur d'itinéraire. nil sans data.
  def typical_cycling_speed(rows)
    speeds = cycling_speeds(rows)
    return nil if speeds.empty?

    sorted = speeds.sort
    mid = sorted.length / 2
    median = sorted.length.odd? ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2.0
    (median * 3.6).round(1) # m/s → km/h
  end

  # Plus longue sortie vélo récente (min, ~90 derniers jours) — repère de durabilité
  # pour juger si une grosse distance visée est atteignable. nil sans data.
  def longest_recent_ride_min(rows)
    cutoff = 90.days.ago.to_date
    durations = rows.filter_map do |r|
      next unless PerformanceRecords.sport_category(r['activity_type']) == 'cycling'

      date = parse_date(r['started_at'])
      next unless date && date >= cutoff

      secs = r['moving_time_s'].to_i
      secs if secs.positive?
    end
    return nil if durations.empty?

    (durations.max / 60.0).round
  end

  # Dernier repli, quand `LthrEstimator` n'a rien : aucune sortie **vélo** ne porte
  # de courbe cardio persistée — coureur à pied, ou activités Strava dont les
  # streams n'ont jamais été récupérés (la courbe se calcule à partir d'eux).
  #
  # Deux approximations empilées, d'où son rang : `average_heartrate` sous-estime la
  # FC max, on l'approxime par le plus haut des FC moyennes /0,92, puis
  # LTHR ≈ 0,9 × FC max. Grossier mais borné — et surtout disponible sans streams,
  # ce qui reste sa seule raison d'exister.
  def auto_lthr(rows)
    max_hr = rows.filter_map { |r| numeric(r['average_heartrate']) unless r['hr_ignored'] }.max
    return nil unless max_hr&.positive?

    (max_hr / 0.92 * 0.9).round
  end

  # ── Helpers ──────────────────────────────────────────────────────────────────
  def load_rows(user)
    columns = ['name', 'started_at', 'moving_time_s', 'average_heartrate', 'activity_type', 'normalized_power',
               'average_speed', 'distance_m',
               # Canal cardio écarté : le TSS ne doit pas retomber sur la FC moyenne du résumé.
               "COALESCE(stream_exclusions->'channels' @> '\"heartrate\"'::jsonb, false) AS hr_ignored"]
    union = UserActivities.union_sql(user_id: user.id, columns: columns)
    UserActivities.select_all("SELECT * FROM (#{union}) rows", 'TrainingLoad#load_rows')
  end

  def empty_summary
    { current: nil, series: [], zones: nil, coverage: { power: 0, hr: 0, pace: 0, estimated: 0, total: 0 }, thresholds: {} }
  end

  def parse_date(value)
    return value.to_date if value.respond_to?(:to_date) && !value.is_a?(String)
    return nil if value.blank?

    Time.zone.parse(value.to_s)&.to_date
  rescue ArgumentError
    nil
  end

  # Horodatage complet en ISO8601 (avec l'heure), pour comparer au created_at d'un
  # plan côté front. nil si non parsable.
  def iso_time(value)
    return value.iso8601 if value.respond_to?(:iso8601) && !value.is_a?(String)
    return nil if value.blank?

    Time.zone.parse(value.to_s)&.iso8601
  rescue ArgumentError
    nil
  end

  def numeric(value)
    return value.to_f if value.is_a?(Numeric)
    return value.to_f if value.is_a?(String) && value.match?(/\A-?\d+(\.\d+)?\z/)

    nil
  end

  # Clé de cache versionnée : dépend des activités (via UserActivities.data_version)
  # ET des seuils athlète (FTP/LTHR/poids), puisque le TSS/la FTP en découlent.
  def cache_key(user, scope)
    athlete = FtpEstimator.athlete(user)
    [
      'training_load', CACHE_VERSION, scope, user.id,
      UserActivities.data_version(user.id),
      Digest::MD5.hexdigest(athlete.to_json)
    ].join('/')
  end
end
