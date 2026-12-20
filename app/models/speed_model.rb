# Vitesse selon la pente, tirée des sorties réelles. Miroir de speedModel.ts : les deux
# doivent rester alignés, la page de partage et la liste annonçant la même durée que le
# créateur.
#
# `factors[i]` est la vitesse à la pente `GRADES[i]` rapportée à la vitesse sur le plat.
# `typical` est l'allongement de temps qu'imposait le relief aux sorties observées : la
# « vitesse moyenne » réglée par l'utilisateur reste celle d'une sortie habituelle, le plat
# est donc parcouru plus vite qu'elle et la montagne plus lentement.
module SpeedModel
  module_function

  GRADES = [-12, -9, -6, -3, 0, 3, 6, 9, 12, 15].freeze
  FLAT = GRADES.index(0)

  DEFAULTS = {
    "cycling" => { factors: [1.55, 1.55, 1.45, 1.25, 1.0, 0.68, 0.48, 0.37, 0.29, 0.24], typical: 1.12 },
    "mtb"     => { factors: [1.25, 1.3, 1.3, 1.2, 1.0, 0.7, 0.5, 0.39, 0.31, 0.25], typical: 1.15 },
    # Loi de Tobler, rapportée au plat.
    "hiking"  => { factors: [0.93, 1.04, 1.15, 1.11, 1.0, 0.9, 0.81, 0.73, 0.66, 0.59], typical: 1.12 },
    # Raquettes : Tobler ralenti d'environ 30 % (neige, chaussage).
    "snowshoe" => { factors: [0.93, 1.04, 1.15, 1.11, 1.0, 0.8, 0.65, 0.52, 0.42, 0.34], typical: 1.0 },
    # Ski de fond : lent en montée, la descente est limitée par la trace.
    "nordic"  => { factors: [1.6, 1.5, 1.35, 1.15, 1.0, 0.65, 0.45, 0.33, 0.25, 0.2], typical: 1.0 },
    # Méthode de Munter (cf. speedModel.ts), jamais calibrée sur les sorties.
    "skitour" => { factors: [], typical: 1.0, munter: true }
  }.freeze

  # Sorties retenues par pratique. Ni vélos électriques ni home-trainer.
  MATCHERS = {
    "cycling" => ->(t) { PerformanceRecords.effort_sport_category(t) == "cycling" && !t.to_s.match?(/virtual|ebike|e-bike/i) },
    "mtb"     => ->(t) { PerformanceRecords.effort_sport_category(t) == "mtb" && !t.to_s.match?(/virtual|ebike|emountain|e-bike/i) },
    "hiking"  => ->(t) { PerformanceRecords.sport_category(t) == "hiking" }
  }.freeze
  # Vitesses plausibles (m/s) d'un tronçon.
  PLAUSIBLE = { "cycling" => (0.8..25.0), "mtb" => (0.6..20.0), "hiking" => (0.15..3.5) }.freeze

  MAX_ACTIVITIES = 40
  CHUNK_M = 100.0
  # Distance minimale pour qu'une pente, et le plat de référence, soient jugés mesurés.
  MIN_BIN_M = 3_000
  MIN_FLAT_M = 20_000
  # Au-delà de cet écart entre deux échantillons, on tient que l'enregistrement était en pause.
  MAX_GAP_S = 30

  def for_user(user, sport)
    sport = "cycling" unless DEFAULTS.key?(sport)
    return default(sport) unless user && MATCHERS.key?(sport)

    Rails.cache.fetch([ "speed_model/v1", user.id, sport, UserActivities.data_version(user.id) ]) do
      compute(user, sport)
    end
  end

  def default(sport)
    DEFAULTS.fetch(sport).merge(calibrated: false)
  end

  def factor(model, grade_pct)
    return munter_factor(grade_pct) if model[:munter]

    factors = model[:factors]
    return factors.first if grade_pct <= GRADES.first
    return factors.last if grade_pct >= GRADES.last

    i = GRADES.index { |g| g >= grade_pct }
    f = (grade_pct - GRADES[i - 1]).fdiv(GRADES[i] - GRADES[i - 1])
    factors[i - 1] + (factors[i] - factors[i - 1]) * f
  end

  def munter_factor(grade_pct)
    return 1.0 / (1 + grade_pct / 10.0) if grade_pct >= 0

    down = 2.5 / (1 - grade_pct / 10.0)
    grade_pct <= -3 ? down : 1 + (down - 1) * (-grade_pct / 3.0)
  end

  # Coefficient à appliquer à « distance ÷ vitesse moyenne » pour le tracé `geometry`
  # ([[lng, lat, altitude], …]). 1.0 sans altitude.
  def terrain_factor(geometry, model)
    pts = Array(geometry)
    return 1.0 if pts.size < 2 || pts.none? { |p| p[2] }

    total = weighted = len = 0.0
    start_alt = pts.first[2]
    grade_factor = 1.0
    pts.each_cons(2).with_index do |(a, b), i|
      dx = (b[0] - a[0]) * Math.cos(a[1] * Math::PI / 180) * 111_320
      dy = (b[1] - a[1]) * 110_540
      len += Math.hypot(dx, dy)
      last = i == pts.size - 2
      next if len < CHUNK_M && !last

      if len >= 30 && start_alt && b[2]
        grade_factor = factor(model, (b[2] - start_alt) / len * 100)
      end
      total += len
      weighted += len / grade_factor
      len = 0.0
      start_alt = b[2]
    end
    total.positive? ? weighted / total / model[:typical] : 1.0
  end

  def compute(user, sport)
    chunks = sample_activities(user, sport).flat_map { |a| chunks_of(a, PLAUSIBLE.fetch(sport)) }
    bins = Array.new(GRADES.size) { [ 0.0, 0.0 ] } # mètres, secondes
    chunks.each do |grade, meters, seconds|
      bin = bins[GRADES.each_index.min_by { |i| (GRADES[i] - grade).abs }]
      bin[0] += meters
      bin[1] += seconds
    end
    flat_m, flat_s = bins[FLAT]
    return default(sport) if flat_m < MIN_FLAT_M

    flat_speed = flat_m / flat_s
    factors = bins.each_with_index.map do |(meters, seconds), i|
      next 1.0 if i == FLAT
      next DEFAULTS[sport][:factors][i] if meters < MIN_BIN_M

      (meters / seconds / flat_speed).clamp(0.1, 2.0).round(3)
    end
    # Monter plus raide ne fait pas aller plus vite.
    ((FLAT + 1)...GRADES.size).each { |i| factors[i] = [ factors[i], factors[i - 1] ].min }

    model = { factors: factors, typical: 1.0, calibrated: true }
    total = chunks.sum { |_, meters, _| meters }
    typical = chunks.sum { |grade, meters, _| meters / factor(model, grade) } / total
    model.merge(typical: typical.clamp(0.9, 1.6).round(3))
  end

  def sample_activities(user, sport)
    match = MATCHERS.fetch(sport)
    [ user.strava_activities.where(ignored: false), user.imported_activities ].flat_map do |scope|
      ids = scope.order(started_at: :desc).pluck(:id, :activity_type)
                 .select { |_, type| match.call(type) }.first(MAX_ACTIVITIES).map(&:first)
      scope.where(id: ids).select(:id, :started_at, :streams, :stream_exclusions).to_a
    end.sort_by { |a| a.started_at || Time.at(0) }.last(MAX_ACTIVITIES)
  end

  # [[pente %, mètres, secondes en mouvement], …] par tronçons d'environ CHUNK_M.
  def chunks_of(activity, plausible)
    streams = activity.effective_streams
    return [] unless streams.is_a?(Hash)

    dist, alt, time, moving = %w[distance altitude time moving].map { |k| StravaActivity.stream_data(streams, k) }
    return [] unless dist && alt && time

    out = []
    meters = seconds = 0.0
    start_alt = alt.first
    (1...dist.size).each do |i|
      next unless dist[i] && dist[i - 1] && time[i] && time[i - 1]

      dt = time[i] - time[i - 1]
      next if dt <= 0 || dt > MAX_GAP_S || (moving && moving[i] == false)

      meters += dist[i] - dist[i - 1]
      seconds += dt
      next if meters < CHUNK_M

      if start_alt && alt[i] && seconds.positive? && plausible.cover?(meters / seconds)
        grade = (alt[i] - start_alt) / meters * 100
        out << [ grade, meters, seconds ] if grade.abs <= 30
      end
      meters = seconds = 0.0
      start_alt = alt[i]
    end
    out
  end
end
