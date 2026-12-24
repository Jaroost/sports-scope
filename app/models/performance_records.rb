# Agrégations « records / analyse de performance » sur l'ensemble des activités
# d'un utilisateur (les deux tables `strava_activities` + `imported_activities`,
# unifiées en lecture par `UserActivities`).
#
# Tout est calculé à partir d'UNE seule lecture des lignes de résumé (sans les
# `streams`, volumineux mais AVEC la petite courbe `peak_powers`) : les activités
# sont regroupées par catégorie de sport (`for_user` renvoie un groupe « all »
# plus un groupe par sport présent), et pour chaque groupe on calcule les records
# absolus (max d'une colonne + l'activité qui le détient), les cumuls, le
# découpage par année, les meilleures périodes et la courbe puissance-max/temps.
#
# La segmentation par sport est essentielle : un gros dénivelé à ski n'a pas la
# même valeur qu'à vélo, on ne veut donc pas mélanger leurs records.
module PerformanceRecords
  module_function

  # Colonnes de résumé chargées pour tout calculer côté Ruby (peak_powers inclus
  # pour dériver la courbe de puissance par sport sans requête supplémentaire).
  SUMMARY_COLUMNS = %w[
    name started_at activity_type distance_m moving_time_s elapsed_time_s
    total_elevation_gain max_speed average_speed max_heartrate max_watts
    average_watts max_cadence peak_powers new_distance_m swim_bests run_bests
  ].freeze

  # Regroupement des `activity_type` Strava/FIT hétérogènes en catégories de sport
  # stables. La casse est ignorée et on cherche par mot-clé (cf. `sport_category`).
  SPORT_MATCHERS = [
    ['cycling',  %w[ride cycl bike velo vtt mtb]],
    ['running',  %w[run trail]],
    # L'ordre compte : « BackcountrySki » et « NordicSki » contiennent aussi « ski ».
    ['skitour',  %w[backcountryski backcountry_ski skitour splitboard]],
    ['nordic',   %w[nordicski nordic_ski cross_country_ski crosscountryski rollerski]],
    ['ski',      %w[ski snowboard]],
    ['hiking',   %w[hike walk hik marche rando]],
    ['swimming', %w[swim nage]]
  ].freeze

  # Chaque record absolu : clé i18n, colonne source, unité (pour le front).
  # Ce sont tous des maxima (« higher is better »).
  ABSOLUTE_METRICS = [
    { key: 'longest_distance',  column: 'distance_m',           unit: 'distance' },
    { key: 'most_new_distance', column: 'new_distance_m',        unit: 'distance' },
    { key: 'longest_duration',  column: 'moving_time_s',        unit: 'duration' },
    { key: 'biggest_elevation', column: 'total_elevation_gain', unit: 'elevation' },
    { key: 'max_speed',         column: 'max_speed',            unit: 'speed' },
    { key: 'max_heartrate',     column: 'max_heartrate',        unit: 'bpm' },
    { key: 'max_power',         column: 'max_watts',            unit: 'watts' },
    { key: 'max_cadence',       column: 'max_cadence',          unit: 'rpm' },
    { key: 'best_pace',         column: 'pace_speed',           unit: 'pace' },
    { key: 'best_ascent_rate',  column: 'ascent_rate',          unit: 'vam' }
  ].freeze

  # Records affichés par onglet : une vitesse max n'a de sens qu'à sport égal, la
  # puissance qu'à vélo, l'allure qu'en course. « all » ne garde que le comparable.
  COMMON_RECORDS = %w[longest_distance most_new_distance longest_duration].freeze
  SPORT_RECORDS = {
    'all'      => [*COMMON_RECORDS, 'biggest_elevation', 'max_heartrate'],
    'cycling'  => [*COMMON_RECORDS, 'biggest_elevation', 'max_speed', 'max_heartrate', 'max_power', 'max_cadence'],
    'running'  => [*COMMON_RECORDS, 'biggest_elevation', 'best_pace', 'max_heartrate'],
    'hiking'   => [*COMMON_RECORDS, 'biggest_elevation', 'best_ascent_rate', 'max_heartrate'],
    'skitour'  => [*COMMON_RECORDS, 'biggest_elevation', 'best_ascent_rate', 'max_speed', 'max_heartrate'],
    'nordic'   => [*COMMON_RECORDS, 'biggest_elevation', 'max_speed', 'max_heartrate'],
    'ski'      => [*COMMON_RECORDS, 'max_speed', 'max_heartrate'],
    'swimming' => ['longest_distance', 'longest_duration', 'max_speed', 'max_heartrate', 'max_cadence'],
    'other'    => [*COMMON_RECORDS, 'biggest_elevation', 'max_heartrate']
  }.freeze

  # En deçà, une allure moyenne ou un D+ horaire ne disent rien (sprint, butte).
  PACE_MIN_DISTANCE_M = 3000
  ASCENT_MIN_GAIN_M = 300
  ASCENT_MIN_TIME_S = 1800

  # Métriques classées pour les « meilleurs efforts » d'une sortie (or/argent/
  # bronze) : distance, dénivelé, durée. Toutes des maxima (« higher is better »).
  EFFORT_METRICS = [
    { key: 'distance',  column: 'distance_m',           unit: 'distance' },
    { key: 'elevation', column: 'total_elevation_gain', unit: 'elevation' },
    { key: 'duration',  column: 'moving_time_s',        unit: 'duration' }
  ].freeze

  CACHE_TTL = 12.hours

  # Payload complet consommé par la page d'analyse : un onglet « all » agrégé +
  # un groupe par sport présent, plus la liste des sports (triée par volume).
  # Mis en cache, clé versionnée par les activités (records = données brutes,
  # aucun seuil athlète en jeu) → invalidé dès qu'une sortie change.
  #
  # `filters` (mêmes que la liste du dashboard) restreint les activités agrégées ;
  # un calcul filtré n'est pas mis en cache (combinaisons illimitées).
  def for_user(user, filters = {})
    normalized = normalize_filters(filters)
    return compute_for_user(user, normalized) if normalized.any?

    key = ['performance_records/v6', SkiAnalysis::VERSION, user.id,
           UserActivities.data_version(user.id)].join('/')
    Rails.cache.fetch(key, expires_in: CACHE_TTL) { compute_for_user(user, {}) }
  end

  def compute_for_user(user, filters = {})
    all_rows = summary_rows(user.id)
    # Menu déroulant du filtre « sport » : tous les types présents dans l'historique
    # (avant filtrage) pour ne jamais perdre une option en cours de filtrage.
    sport_types = all_rows.filter_map { |r| r['activity_type'].presence }.uniq.sort
    rows = apply_filters(all_rows, filters)
    groups = rows.group_by { |r| sport_category(r['activity_type']) }
    # Les graphiques de volume ignorent les bornes de dates : cliquer une barre les
    # pose, et les autres périodes doivent rester visibles pour passer de l'une à l'autre.
    undated = apply_filters(all_rows, filters.except(:from, :to))
    undated_groups = undated.group_by { |r| sport_category(r['activity_type']) }

    sports = groups
             .map { |key, rs| { key: key, count: rs.length } }
             .sort_by { |h| -h[:count] }

    by_sport = { 'all' => compute_group(rows, 'all') }
    groups.each { |key, rs| by_sport[key] = compute_group(rs, key) }
    by_sport['running'][:run_bests] = run_bests(groups['running']) if groups['running']
    by_sport['swimming'] = swim_group(user, groups['swimming']) if groups['swimming']
    by_sport['ski'][:downhill] = downhill_group(user, groups['ski']) if groups['ski']
    by_sport.each do |key, group|
      next unless group[:totals][:distance_m].positive?

      sport_rows = key == 'all' ? undated : undated_groups[key]
      group[:volume] = { weekly: volume(sport_rows, VOLUME_WEEKS, :week),
                         monthly: volume(sport_rows, VOLUME_MONTHS, :month) }
    end

    {
      sports: sports,
      by_sport: by_sport,
      outings: outings(rows),
      count: rows.length,
      total_count: all_rows.length,
      sport_types: sport_types
    }
  end

  # Mots-clés qui subdivisent la catégorie « cycling » pour les efforts : Strava
  # envoie « MountainBikeRide » (→ « mountain ») et « GravelRide » (→ « gravel »),
  # les imports FIT parfois « vtt » / « mtb ». Un gros dénivelé à VTT ou une longue
  # sortie gravel ne se comparent pas à la route, d'où une segmentation plus fine
  # que `sport_category` pour les efforts (elle seule) — le reste (records, filtres)
  # garde la catégorie large. L'ordre compte : premier groupe qui matche gagne.
  CYCLING_SUBGROUPS = [
    ['mtb',    %w[vtt mtb mountain]],
    ['gravel', %w[gravel]]
  ].freeze

  # Catégorie de sport pour les efforts : comme `sport_category`, mais le vélo se
  # scinde en « mtb » (VTT), « gravel » et « cycling » (route / autre vélo). Les
  # autres sports sont inchangés.
  def effort_sport_category(activity_type)
    base = sport_category(activity_type)
    return base unless base == 'cycling'

    t = activity_type.to_s.downcase
    CYCLING_SUBGROUPS.each do |group, keywords|
      return group if keywords.any? { |kw| t.include?(kw) }
    end
    'cycling'
  end

  # Classement d'UNE sortie (source + external_id) parmi les autres du même sport
  # pour la distance, le dénivelé et la durée : rang absolu (tout l'historique) et
  # rang de son année civile. Sert à décerner or/argent/bronze sur la page
  # d'activité. Segmenté par sport (VTT et gravel distincts du vélo de route) — un
  # gros dénivelé à ski ou à VTT ne concourt pas avec la route. nil si l'activité
  # est introuvable dans l'historique.
  def efforts_for(user, source:, external_id:)
    rows = summary_rows(user.id)
    current = rows.find do |r|
      r['source'] == source.to_s && r['external_id'].to_s == external_id.to_s
    end
    return nil unless current
    return ski_efforts_for(user, current) if SkiAnalysis.downhill?(current['activity_type'])

    sport = effort_sport_category(current['activity_type'])
    peers = rows.select { |r| effort_sport_category(r['activity_type']) == sport }
    year = year_of(current)
    year_peers = year ? peers.select { |r| year_of(r) == year } : []

    metrics = EFFORT_METRICS.filter_map do |metric|
      next if sport == 'swimming' && metric[:key] == 'elevation'

      value = numeric(current[metric[:column]])
      next if value.nil? || value <= 0

      entry = { unit: metric[:unit], value: value, overall: rank_in(peers, metric[:column], value) }
      entry[:year] = rank_in(year_peers, metric[:column], value).merge(year: year) if year
      [metric[:key], entry]
    end.to_h

    { sport: sport, year: year, metrics: metrics }
  end

  # En ski, c'est la descente qui compte (le D+ y mesure les remontées) : dénivelé négatif,
  # nombre de descentes et vitesse max, classés sur tout l'historique et sur la saison.
  SKI_EFFORT_METRICS = [
    { key: 'descent',   total: 'drop',     unit: 'elevation' },
    { key: 'runs',      total: 'runs',     unit: 'count' },
    { key: 'max_speed', total: 'maxSpeed', unit: 'speed' }
  ].freeze

  def ski_efforts_for(user, current)
    entries = SkiReport.new(user).entries
    entry = entries.find { |e| e.source == current['source'] && e.external_id == current['external_id'].to_s }
    return nil unless entry

    rows = entries.map { |e| e.analysis['totals'].merge('season' => e.started_at && SkiReport.season_of(e.started_at)) }
    season = entry.started_at && SkiReport.season_of(entry.started_at)
    season_rows = rows.select { |r| r['season'] == season }

    metrics = SKI_EFFORT_METRICS.filter_map do |metric|
      value = numeric(entry.analysis['totals'][metric[:total]])
      next if value.nil? || value <= 0

      result = { unit: metric[:unit], value: value, overall: rank_in(rows, metric[:total], value) }
      result[:year] = rank_in(season_rows, metric[:total], value).merge(year: season) if season
      [metric[:key], result]
    end.to_h

    { sport: 'ski', year: season, metrics: metrics }
  end

  # Rang (1 = meilleur) de `value` dans `rows` sur `column`, + taille du groupe.
  # Les sorties strictement supérieures comptent, les ex æquo partagent le rang
  # (deux sorties à la valeur max sont toutes deux « or »). `value` est celle de la
  # sortie courante, elle-même présente dans `rows` (donc comptée dans `count`).
  def rank_in(rows, column, value)
    pool = rows.filter_map { |r| numeric(r[column]) }.select { |v| v.positive? }
    { rank: pool.count { |v| v > value } + 1, count: pool.length }
  end

  # Normalise les filtres bruts (query params) : conversions d'unités (km → m,
  # min → s), bornes de dates, et rejet des valeurs vides. Renvoie un hash prêt à
  # comparer aux colonnes brutes des lignes.
  def normalize_filters(filters)
    f = filters.symbolize_keys
    out = {}
    out[:sport] = f[:sport] if f[:sport].present?
    out[:min_dist] = f[:min_dist].to_f * 1000 if f[:min_dist].present?
    out[:max_dist] = f[:max_dist].to_f * 1000 if f[:max_dist].present?
    out[:min_elev] = f[:min_elev].to_f if f[:min_elev].present?
    out[:max_elev] = f[:max_elev].to_f if f[:max_elev].present?
    out[:min_dur]  = f[:min_dur].to_f * 60 if f[:min_dur].present?
    out[:max_dur]  = f[:max_dur].to_f * 60 if f[:max_dur].present?
    out[:from] = parse_date(f[:from])&.beginning_of_day if f[:from].present?
    out[:to]   = parse_date(f[:to])&.end_of_day if f[:to].present?
    out.compact
  end

  # Garde les lignes qui satisfont tous les filtres normalisés. Une ligne sans
  # valeur pour une colonne filtrée est exclue (comme le filtrage SQL du dashboard,
  # où NULL ne satisfait aucune borne).
  def apply_filters(rows, filters)
    return rows if filters.blank?

    rows.select do |r|
      next false if filters[:sport] && r['activity_type'] != filters[:sport]

      dist = numeric(r['distance_m'])
      next false if filters[:min_dist] && (dist.nil? || dist < filters[:min_dist])
      next false if filters[:max_dist] && (dist.nil? || dist > filters[:max_dist])

      elev = numeric(r['total_elevation_gain'])
      next false if filters[:min_elev] && (elev.nil? || elev < filters[:min_elev])
      next false if filters[:max_elev] && (elev.nil? || elev > filters[:max_elev])

      dur = numeric(r['moving_time_s'])
      next false if filters[:min_dur] && (dur.nil? || dur < filters[:min_dur])
      next false if filters[:max_dur] && (dur.nil? || dur > filters[:max_dur])

      time = parse_time(r['started_at'])
      next false if filters[:from] && (time.nil? || time < filters[:from])
      next false if filters[:to] && (time.nil? || time > filters[:to])

      true
    end
  end

  # Parse une date ISO (yyyy-mm-dd) issue d'un <input type="date">. nil si invalide.
  def parse_date(value)
    return nil if value.blank?

    Date.iso8601(value.to_s)
  rescue ArgumentError
    nil
  end

  # Tous les indicateurs pour un sous-ensemble de lignes (un sport, ou « all »).
  def compute_group(rows, sport = 'all')
    rows = rows.map { |r| sport_row(r) }
    keys = SPORT_RECORDS.fetch(sport)
    {
      count: rows.length,
      records: absolute_records(rows).select { |r| keys.include?(r[:key]) },
      totals: totals(rows),
      by_year: by_year(rows),
      best_periods: best_periods(rows),
      peak_power: sport == 'cycling' ? peak_power_bests(rows) : {}
    }
  end

  # Toutes les sorties, pour le calendrier.
  def outings(rows)
    rows.map do |row|
      activity_ref(row).merge(
        sport: sport_category(row['activity_type']),
        distance_m: numeric(row['distance_m']),
        moving_time_s: numeric(row['moving_time_s'])
      )
    end
  end

  VOLUME_WEEKS = 26
  VOLUME_MONTHS = 12

  def run_bests(rows)
    RunMetrics::DISTANCES.filter_map do |distance|
      seconds, row = RunMetrics.best_in(rows, distance)
      { distance: distance, seconds: seconds, activity: activity_ref(row) } if row
    end
  end

  # Ligne complétée des valeurs dérivées. Le D+ n'a pas de sens en ski de piste et
  # snowboard (ce sont les remontées mécaniques) ni en natation : il n'y compte ni
  # dans les records ni dans les cumuls.
  def sport_row(row)
    distance = numeric(row['distance_m']).to_f
    gain = numeric(row['total_elevation_gain']).to_f
    time = numeric(row['moving_time_s']).to_f
    flat = %w[ski swimming].include?(sport_category(row['activity_type']))
    row.merge(
      'total_elevation_gain' => flat ? nil : row['total_elevation_gain'],
      'pace_speed' => (row['average_speed'] if distance >= PACE_MIN_DISTANCE_M),
      'ascent_rate' => (gain / time * 3600 if !flat && gain >= ASCENT_MIN_GAIN_M && time >= ASCENT_MIN_TIME_S)
    )
  end

  # Ski de piste : records à la journée et bilan par saison, tirés de l'analyse par
  # descente (`SkiReport`), restreints aux sorties retenues par les filtres.
  def downhill_group(user, rows)
    kept = rows.to_h { |r| [[r['source'], r['external_id'].to_s], r] }
    report = SkiReport.new(user)
    entries = report.entries.select { |e| kept.key?([e.source, e.external_id]) }
    return nil if entries.empty?

    days = entries.select(&:started_at).group_by { |e| e.started_at.to_date }.values
    records = [
      downhill_record(days, kept, 'day_drop', 'elevation') { |list| list.sum { |e| e.analysis['totals']['drop'] } },
      downhill_record(days, kept, 'day_runs', 'count') { |list| list.sum { |e| e.analysis['totals']['runs'] } },
      downhill_record(days, kept, 'day_distance', 'distance') { |list| list.sum { |e| e.analysis['totals']['distance'] } },
      downhill_record(days, kept, 'top_speed', 'speed') { |list| list.filter_map { |e| e.analysis['totals']['maxSpeed'] }.max }
    ].compact
    { records: records, seasons: report.seasons(entries) }
  end

  # Meilleure journée selon le bloc ; le lien mène à sa sortie la plus fournie.
  def downhill_record(days, rows, key, unit)
    best = days.max_by { |list| yield(list).to_f }
    value = best && yield(best).to_f
    return nil unless value&.positive?

    entry = best.max_by { |e| yield([e]).to_f }
    { key: key, unit: unit, value: value, activity: activity_ref(rows.fetch([entry.source, entry.external_id])) }
  end

  # Unités propres à la natation.
  SWIM_UNITS = { 'max_speed' => 'pace100', 'max_cadence' => 'spm' }.freeze
  def swim_group(user, rows)
    group = compute_group(rows, 'swimming')
    group[:records] = group[:records].map { |r| r.merge(unit: SWIM_UNITS.fetch(r[:key], r[:unit])) }
    bests = SwimMetrics::DISTANCES.filter_map do |distance|
      seconds, row = SwimMetrics.best_in(rows, distance)
      { distance: distance, seconds: seconds, activity: activity_ref(row) } if row
    end
    group.merge(swim: {
      bests: bests,
      css: SwimMetrics.css(user)
    })
  end

  # Distance par semaine (lundi) ou par mois, les périodes vides comprises.
  def volume(rows, count, grain)
    start = ->(date) { grain == :week ? date.beginning_of_week : date.beginning_of_month }
    step = grain == :week ? 1.week : 1.month
    current = start.call(Time.zone.today)
    sums = rows.group_by { |r| parse_time(r['started_at']) && start.call(parse_time(r['started_at']).to_date) }
    (0...count).to_a.reverse.map do |back|
      period = start.call(current - (step * back))
      list = sums[period] || []
      by_sport = list.group_by { |r| sport_category(r['activity_type']) }
                     .transform_values { |rs| sum(rs, 'distance_m').round }
      { start: period.iso8601, distance_m: sum(list, 'distance_m').round, count: list.size, by_sport: by_sport }
    end
  end

  # Lignes de résumé de toutes les activités de l'utilisateur (une par activité).
  def summary_rows(user_id)
    union = UserActivities.union_sql(user_id: user_id, columns: SUMMARY_COLUMNS)
    UserActivities.select_all("SELECT * FROM (#{union}) rows", 'PerformanceRecords#summary_rows')
  end

  # Catégorie de sport d'un `activity_type` (mot-clé, casse ignorée). Inconnu → 'other'.
  def sport_category(activity_type)
    t = activity_type.to_s.downcase
    SPORT_MATCHERS.each do |category, keywords|
      return category if keywords.any? { |kw| t.include?(kw) }
    end
    'other'
  end

  # Pour chaque métrique, l'activité au maximum. Métriques sans donnée → absentes.
  def absolute_records(rows)
    ABSOLUTE_METRICS.filter_map do |metric|
      best = rows.max_by { |r| numeric(r[metric[:column]]) || -Float::INFINITY }
      value = best && numeric(best[metric[:column]])
      next if value.nil? || value <= 0

      { key: metric[:key], unit: metric[:unit], value: value, activity: activity_ref(best) }
    end
  end

  # Meilleure puissance moyenne par durée sur le groupe + l'activité détentrice.
  # Même forme que `PeakPowerCurve.bests_for_user` (avg_watts/source/…), dérivée
  # ici des `peak_powers` déjà chargés (aucune requête supplémentaire).
  def peak_power_bests(rows)
    out = {}
    PeakPowerCurve::DURATIONS.each do |duration|
      key = duration.to_s
      best_row = nil
      best_val = nil
      rows.each do |row|
        curve = parse_peak_powers(row['peak_powers'])
        value = curve && numeric(curve[key])
        next if value.nil? || value <= 0
        next unless best_val.nil? || value > best_val

        best_val = value
        best_row = row
      end
      next unless best_row

      out[key] = {
        avg_watts: best_val,
        name: best_row['name'],
        source: best_row['source'],
        external_id: best_row['external_id'],
        started_at: parse_time(best_row['started_at'])&.iso8601
      }
    end
    out
  end

  # Cumuls globaux du groupe.
  def totals(rows)
    {
      count: rows.length,
      distance_m: sum(rows, 'distance_m'),
      elevation: sum(rows, 'total_elevation_gain'),
      moving_time_s: sum(rows, 'moving_time_s').round
    }.merge(new_roads(rows))
  end

  # Distance découverte (cf. `ExploredDistance`) et sa part. La part se mesure sur
  # les seules sorties déjà calculées (`new_distance_m` non nul) : une sortie pas
  # encore traitée ne doit pas tirer le pourcentage vers le bas. nil si aucune.
  def new_roads(rows)
    measured = rows.select { |r| numeric(r['new_distance_m']) }
    return { new_distance_m: nil, new_share: nil } if measured.empty?

    new_m = sum(measured, 'new_distance_m')
    total_m = sum(measured, 'distance_m')
    { new_distance_m: new_m, new_share: total_m.positive? ? (new_m / total_m * 100).round(1) : nil }
  end

  # Un agrégat par année civile (décroissant), pour un mini-historique.
  def by_year(rows)
    grouped = rows.group_by { |r| year_of(r) }.reject { |y, _| y.nil? }
    grouped.map do |year, yr_rows|
      {
        year: year,
        count: yr_rows.length,
        distance_m: sum(yr_rows, 'distance_m'),
        elevation: sum(yr_rows, 'total_elevation_gain'),
        moving_time_s: sum(yr_rows, 'moving_time_s').round
      }.merge(new_roads(yr_rows))
    end.sort_by { |h| -h[:year] }
  end

  # Meilleure année et meilleur mois pour la distance et le dénivelé cumulés.
  def best_periods(rows)
    {
      best_year_distance: best_bucket(rows, :year, 'distance_m'),
      best_month_distance: best_bucket(rows, :month, 'distance_m'),
      best_year_elevation: best_bucket(rows, :year, 'total_elevation_gain'),
      best_month_elevation: best_bucket(rows, :month, 'total_elevation_gain')
    }
  end

  # Le seau (année ou mois) au plus grand cumul de `column`.
  def best_bucket(rows, grain, column)
    grouped =
      case grain
      when :year  then rows.group_by { |r| year_of(r) }
      when :month then rows.group_by { |r| month_of(r) }
      end
    grouped = grouped.reject { |k, _| k.nil? }
    return nil if grouped.empty?

    label, bucket_rows = grouped.max_by { |_, rs| sum(rs, column) }
    total = sum(bucket_rows, column)
    return nil if total <= 0

    { label: label, value: total, count: bucket_rows.length }
  end

  # ── Helpers ────────────────────────────────────────────────────────────────

  # Descripteur d'activité pour lier vers sa page côté front.
  def activity_ref(row)
    {
      source: row['source'],
      external_id: row['external_id'],
      name: row['name'],
      type: row['activity_type'],
      started_at: parse_time(row['started_at'])&.iso8601
    }
  end

  # `peak_powers` revient de la sous-requête soit déjà désérialisé (Hash) soit en
  # texte JSON selon la détection de type du pilote — on gère les deux.
  def parse_peak_powers(value)
    return value if value.is_a?(Hash)
    return JSON.parse(value) if value.is_a?(String) && value.present?

    nil
  rescue JSON::ParserError
    nil
  end

  def sum(rows, column)
    rows.sum { |r| numeric(r[column]) || 0.0 }
  end

  def numeric(value)
    return value.to_f if value.is_a?(Numeric)
    return value.to_f if value.is_a?(String) && value.match?(/\A-?\d+(\.\d+)?\z/)

    nil
  end

  def year_of(row)
    parse_time(row['started_at'])&.year
  end

  # Étiquette « YYYY-MM » pour un regroupement mensuel triable.
  def month_of(row)
    t = parse_time(row['started_at'])
    t && format('%04d-%02d', t.year, t.month)
  end

  def parse_time(value)
    return value if value.is_a?(Time)
    return nil if value.blank?

    Time.zone.parse(value.to_s)
  rescue ArgumentError
    nil
  end
end
