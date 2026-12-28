# Ski alpin / snowboard : la sortie lue descente par descente, les montées n'étant que des
# remontées mécaniques. Calcul pur sur les streams (~1 point / s) + les pistes et remontées
# OSM (`SkiWay`) pour les nommer. Le résultat est stocké tel quel dans `ski_analysis` (clés
# en camelCase, lues par le front) ; bumper VERSION après un changement de l'algorithme.
module SkiAnalysis
  module_function

  VERSION = 6
  SPORTS = /alpine_?ski|downhill_?ski|snowboard/i

  MIN_DROP_M = 50          # en deçà, ce n'est pas une descente
  MIN_LIFT_M = 30
  REVERSAL_M = 20          # on repart d'autant dans l'autre sens : la pente est finie
  EXTREME_TIMEOUT_S = 600
  TRIM_ALT_M = 5           # attente en haut / en bas, rognée
  STOP_SPEED = 1.0         # m/s
  PAUSE_MIN_S = 10
  SPLIT_STOP_S = 300       # arrêt plus long : la descente est coupée en deux
  SPLIT_STOP_MOVE_M = 30   # quelques pas pendant l'arrêt ne l'interrompent pas
  GAP_S = 60               # trou d'enregistrement (montre en pause sur la remontée)
  GAP_STEP_M = 20          # pas d'interpolation du trajet non enregistré
  STOP_MIN_S = 60          # arrêt assez long pour être listé
  STOP_NEAR_LIFT_M = 100   # à cette distance d'une remontée : file d'attente ou sommet
  MIN_PEAK_SPEED = 4.0     # m/s — écarte une descente faite à pied
  MIN_SPEED_WINDOW_S = 10
  GRADE_WINDOW_M = 50
  TURN_SWING_DEG = 30
  TURN_MIN_SPEED = 2.5
  TURN_MIN_STEP_M = 3

  PISTE_DIST_M = 30
  SECTION_MIN_S = 10       # couleur plus brève : un croisement de pistes, pas un changement
  LIFT_DIST_M = 40
  GONDOLA_DIST_M = 30
  GONDOLA_SHARE = 0.7      # part des points sur un même câble
  GONDOLA_MAX_SPEED = 12.5 # m/s — une cabine ne va pas plus vite
  GONDOLA_MAX_TURNS = 2
  CELL_DEG = 0.001

  def downhill?(activity_type)
    activity_type.to_s.match?(SPORTS)
  end

  def compute(streams)
    s = Track.new(streams)
    return empty_result unless s.valid?

    index = way_index(s)
    lifts_by_cable = []
    runs = ranges(s, descending: true)
           .flat_map { |r| split_at_long_stops(s, r) }
           .filter_map { |top, bottom| run(s, top, bottom) }
    runs.reject! do |r|
      cable = gondola(s, r, index)
      lifts_by_cable << lift(s, r["startIdx"], r["endIdx"], index) if cable
      cable
    end
    runs.each_with_index do |r, i|
      r["index"] = i + 1
      r["pistes"] = pistes(s, r, index)
      r["sections"] = sections(s, r, index)
      r["byDifficulty"] = by_difficulty(s, r["sections"])
    end

    lifts = (lifts(s, runs, index) + lifts_by_cable).sort_by { |l| l["startIdx"] }
    lifts.each_with_index { |l, i| l["wait"] = queue_wait(s, i.zero? ? 0 : lifts[i - 1]["endIdx"], l["startIdx"]) }
    elapsed = s.time.last - s.time.first
    skiing = runs.sum { |r| r["duration"] - r["pausedSeconds"] }
    riding = lifts.sum { |l| l["duration"] }

    {
      "version" => VERSION,
      "catalog" => !index.nil?,
      "runs" => runs,
      "lifts" => lifts,
      "stops" => stops(s, runs, lifts),
      "totals" => {
        "elapsed" => elapsed, "skiing" => skiing, "lift" => riding,
        "other" => [ elapsed - skiing - riding, 0 ].max,
        "drop" => runs.sum { |r| r["drop"] }, "distance" => runs.sum { |r| r["distance"] },
        "maxSpeed" => runs.filter_map { |r| r["maxSpeed"] }.max, "runs" => runs.size
      }
    }
  end

  def empty_result
    { "version" => VERSION, "catalog" => true, "runs" => [], "lifts" => [], "stops" => [],
      "totals" => { "elapsed" => 0, "skiing" => 0, "lift" => 0, "other" => 0, "drop" => 0,
                    "distance" => 0, "maxSpeed" => nil, "runs" => 0 } }
  end

  # Flux à la forme Strava, trous comblés.
  class Track
    attr_reader :time, :alt, :dist, :latlng, :heartrate, :size

    def initialize(streams)
      data = ->(key) { PeakPowerCurve.stream_values(streams || {}, key) }
      @time = data.call("time")
      alt = data.call("altitude")
      dist = data.call("distance")
      @speed = data.call("velocity_smooth")
      @moving = data.call("moving")
      @latlng = data.call("latlng")
      @heartrate = data.call("heartrate")
      @valid = [ @time, alt, dist ].all? { |a| a.is_a?(Array) && a.size >= 3 }
      return unless @valid

      @size = [ @time.size, alt.size, dist.size ].min
      @time = @time.first(@size)
      @alt = fill(alt.first(@size))
      @dist = fill(dist.first(@size))
    end

    def valid? = @valid

    # Fréquences cardiaques mesurées entre deux indices (vide sans capteur).
    def beats(from, to)
      (heartrate && heartrate[from..to]).to_a.select { |v| v.to_f.positive? }
    end

    def speed(i)
      v = @speed && @speed[i]
      return v if v
      return 0 if i.zero?

      (dist[i] - dist[i - 1]).to_f / [ time[i] - time[i - 1], 1 ].max
    end

    def gap?(i) = i.positive? && time[i] - time[i - 1] >= GAP_S

    # L'intervalle i-1 → i est-il à l'arrêt (vitesse nulle, ou trou d'enregistrement) ?
    def stopped?(i)
      @moving&.[](i) == false || time[i] - time[i - 1] >= PAUSE_MIN_S || speed(i) < STOP_SPEED
    end

    def point(i)
      p = @latlng && @latlng[i]
      p.is_a?(Array) && p.size == 2 && p[0] && p[1] ? p : nil
    end

    private

    def fill(values)
      last = values.find { |v| !v.nil? } || 0
      values.map { |v| v.nil? ? last : (last = v) }
    end
  end

  # Zigzag sur l'altitude : [début, fin] de chaque pente (descente, ou montée en miroir).
  def ranges(s, descending:, from: 0, to: s.size - 1)
    sign = descending ? 1 : -1
    min = descending ? MIN_DROP_M : MIN_LIFT_M
    h = ->(i) { s.alt[i] * sign }
    out = []
    hi = lo = from
    ((from + 1)..to).each do |i|
      lo = i if h.call(i) < h.call(lo)
      if h.call(hi) - h.call(lo) >= min
        if h.call(i) - h.call(lo) > REVERSAL_M || s.time[i] - s.time[lo] > EXTREME_TIMEOUT_S
          out << [ hi, lo ]
          hi = lo = i
        end
      elsif h.call(i) > h.call(hi)
        hi = lo = i
      end
    end
    out << [ hi, lo ] if h.call(hi) - h.call(lo) >= min
    out
  end

  def split_at_long_stops(s, range)
    top, bottom = range
    out = []
    from = top
    stop_start = nil
    stop_end = top
    close = lambda do
      if stop_start && s.time[stop_end] - s.time[stop_start] > SPLIT_STOP_S
        out << [ from, stop_start ]
        from = stop_end
      end
      stop_start = nil
    end
    ((top + 1)..bottom).each do |i|
      next unless s.stopped?(i)

      close.call if stop_start && s.dist[i - 1] - s.dist[stop_end] > SPLIT_STOP_MOVE_M
      stop_start ||= i - 1
      stop_end = i
    end
    close.call
    out << [ from, bottom ]
  end

  # Rogne l'attente aux deux bouts.
  def trim(s, first, last, descending:)
    sign = descending ? 1 : -1
    h = ->(i) { s.alt[i] * sign }
    start = first
    finish = last
    (first..last).each { |i| start = i if h.call(i) >= h.call(first) - TRIM_ALT_M }
    finish = (start..last).find { |i| h.call(i) <= h.call(last) + TRIM_ALT_M } || last
    # En montée, le point qui suit un trou porte encore la vitesse nulle de l'arrêt alors
    # qu'il est déjà en haut : le rogner ferait disparaître la remontée.
    idle = ->(i) { s.speed(i) < STOP_SPEED && (descending || !s.gap?(i)) }
    start += 1 while start < finish && idle.call(start + 1)
    finish -= 1 while finish > start && idle.call(finish)
    [ start, finish ]
  end

  def run(s, top, bottom, min_peak: MIN_PEAK_SPEED)
    start, finish = trim(s, top, bottom, descending: true)
    drop = s.alt[start] - s.alt[finish]
    return nil if drop < MIN_DROP_M / 2

    pauses = paused = paused_m = stop_s = stop_m = 0
    max = 0
    min = nil
    window = start
    ((start + 1)..finish).each do |i|
      stopped = s.stopped?(i)
      if stopped
        stop_s += s.time[i] - s.time[i - 1]
        stop_m += s.dist[i] - s.dist[i - 1]
        window = i
      end
      if !stopped || i == finish
        if stop_s >= PAUSE_MIN_S
          pauses += 1
          paused += stop_s
          paused_m += stop_m
        end
        stop_s = stop_m = 0
      end
      max = [ max, s.speed(i) ].max
      window += 1 while s.time[i] - s.time[window + 1].to_i >= MIN_SPEED_WINDOW_S && window + 1 < i
      span = s.time[i] - s.time[window]
      next if span < MIN_SPEED_WINDOW_S

      v = (s.dist[i] - s.dist[window]).to_f / span
      min = v if min.nil? || v < min
    end
    return nil if max < min_peak

    duration = s.time[finish] - s.time[start]
    distance = s.dist[finish] - s.dist[start]
    skiing = duration - paused
    beats = s.beats(start, finish)
    {
      "avgHr" => beats.any? ? (beats.sum.to_f / beats.size).round : nil, "maxHr" => beats.max&.round,
      "startIdx" => start, "endIdx" => finish, "duration" => duration, "distance" => distance.round,
      "drop" => drop.round, "avgSpeed" => skiing.positive? ? ((distance - paused_m).to_f / skiing).round(2) : nil,
      "maxSpeed" => max.round(2), "minSpeed" => min&.round(2), "turns" => turns(s, start, finish),
      "pauses" => pauses, "pausedSeconds" => paused,
      "avgGrade" => distance.positive? ? (drop.to_f / distance * 100).round(1) : nil,
      "maxGrade" => max_grade(s, start, finish),
      "start" => s.point(start), "end" => s.point(finish)
    }
  end

  # Passage le plus raide, mesuré sur au moins GRADE_WINDOW_M.
  def max_grade(s, start, finish)
    best = nil
    j = start
    (start..finish).each do |i|
      j += 1 while j < finish && s.dist[j] - s.dist[i] < GRADE_WINDOW_M
      length = s.dist[j] - s.dist[i]
      break if length < GRADE_WINDOW_M

      grade = (s.alt[i] - s.alt[j]).to_f / length * 100
      best = grade if best.nil? || grade > best
    end
    best&.round(1)
  end

  # Changements de direction d'au moins TURN_SWING_DEG : avec un point GPS par seconde, seuls
  # les virages larges se voient, la godille serrée passe inaperçue.
  def turns(s, start, finish)
    anchor = s.point(start)
    return nil unless anchor

    heading = nil
    total = extreme = 0.0
    direction = count = 0
    ((start + 1)..finish).each do |i|
      p = s.point(i)
      next unless p
      next (anchor = p) if s.speed(i) < TURN_MIN_SPEED

      dx, dy = offset(anchor, p)
      next if Math.hypot(dx, dy) < TURN_MIN_STEP_M

      anchor = p
      bearing = Math.atan2(dx, dy) * 180 / Math::PI
      next (heading = bearing) unless heading

      total += ((bearing - heading + 540) % 360) - 180
      heading = bearing
      if direction.zero?
        next if total.abs < TURN_SWING_DEG

        direction = total <=> 0
        extreme = total
        count = 1
      elsif (total - extreme) * direction > 0
        extreme = total
      elsif (extreme - total) * direction >= TURN_SWING_DEG
        direction = -direction
        extreme = total
        count += 1
      end
    end
    count
  end

  # Remontées : les montées des intervalles entre deux descentes.
  def lifts(s, runs, index)
    gaps = []
    from = 0
    runs.each do |r|
      gaps << [ from, r["startIdx"] ]
      from = r["endIdx"]
    end
    gaps << [ from, s.size - 1 ]

    gaps.flat_map do |a, b|
      next [] if b <= a

      ranges(s, descending: false, from: a, to: b).filter_map do |bottom, top|
        start, finish = trim(s, bottom, top, descending: false)
        lift(s, start, finish, index) if s.alt[finish] - s.alt[start] >= MIN_LIFT_M / 2
      end
    end
  end

  def lift(s, start, finish, index)
    matched = matches(s, start, finish, index, "lift", LIFT_DIST_M, fill_gaps: true)
    beats = s.beats(start, finish)
    {
      # Récupération : du cardio à l'embarquement au plus bas atteint pendant la montée.
      "hrStart" => beats.first&.round, "hrMin" => beats.min&.round,
      "startIdx" => start, "endIdx" => finish, "duration" => s.time[finish] - s.time[start],
      "gain" => (s.alt[finish] - s.alt[start]).round,
      "ways" => keep_significant(matched).map { |w| { "name" => w["name"], "type" => w["kind"] } }
    }
  end

  # Attente au pied d'une remontée : tout le temps à l'arrêt à moins de STOP_NEAR_LIFT_M du
  # départ, même par à-coups de quelques secondes (la file avance).
  def queue_wait(s, from, boarding)
    boarding.downto(from + 1)
            .take_while { |i| s.dist[boarding] - s.dist[i - 1] <= STOP_NEAR_LIFT_M }
            .sum { |i| s.stopped?(i) ? s.time[i] - s.time[i - 1] : 0 }
  end

  # Où passe le temps à l'arrêt : les arrêts d'au moins STOP_MIN_S hors remontées (un
  # télésiège immobilisé reste du temps de remontée). Quelques pas ne coupent pas un arrêt.
  def stops(s, runs, lifts)
    riding = Array.new(s.size, false)
    lifts.each { |l| ((l["startIdx"] + 1)..l["endIdx"]).each { |i| riding[i] = true } }

    spans = []
    (1...s.size).each do |i|
      next if riding[i] || !s.stopped?(i)

      last = spans.last
      if last && s.dist[i - 1] - s.dist[last[1]] <= SPLIT_STOP_MOVE_M && !riding[(last[1] + 1)...i].any?
        last[1] = i
      else
        spans << [ i - 1, i ]
      end
    end

    spans.filter_map do |start, finish|
      duration = s.time[finish] - s.time[start]
      next if duration < STOP_MIN_S

      { "startIdx" => start, "endIdx" => finish, "duration" => duration,
        "point" => s.point(start) }.merge(stop_place(s, start, finish, runs, lifts))
    end
  end

  # File au pied d'une remontée, sommet d'une remontée, pendant une descente, ou ailleurs.
  def stop_place(s, start, finish, runs, lifts)
    queue = lifts.find { |l| l["startIdx"] >= finish && s.dist[l["startIdx"]] - s.dist[finish] <= STOP_NEAR_LIFT_M }
    return { "place" => "queue", "lift" => lift_name(queue) } if queue

    top = lifts.reverse.find { |l| l["endIdx"] <= start && s.dist[start] - s.dist[l["endIdx"]] <= STOP_NEAR_LIFT_M }
    return { "place" => "top", "lift" => lift_name(top) } if top

    run = runs.find { |r| start >= r["startIdx"] && finish <= r["endIdx"] }
    run ? { "place" => "run", "run" => run["index"] } : { "place" => "other" }
  end

  def lift_name(lift)
    lift["ways"].filter_map { |w| w["name"] }.first
  end

  # Descente en cabine : presque tout le temps sur un même câble, sans virer ni aller vite.
  def gondola(s, run, index)
    return false unless index
    return false if run["maxSpeed"] > GONDOLA_MAX_SPEED || run["turns"].to_i > GONDOLA_MAX_TURNS

    matched = matches(s, run["startIdx"], run["endIdx"], index, "lift", GONDOLA_DIST_M)
    top = matched.compact.tally.values.max.to_i
    matched.any? && top >= matched.size * GONDOLA_SHARE
  end

  # `at` : premier point de la descente sur la piste, pour distinguer les pistes de même
  # numéro dans des domaines différents.
  def pistes(s, run, index)
    return [] unless index

    at = {}
    matched = (run["startIdx"]..run["endIdx"]).step(2).filter_map { |i| s.point(i) }.map do |p|
      nearest_way(p, index, "piste", PISTE_DIST_M).tap { |w| at[w] ||= p if w }
    end
    found = keep_significant(matched)
            .map { |w| { "name" => w["name"], "ref" => w["ref"], "difficulty" => w["kind"], "at" => at[w] } }
            .uniq { |p| p.values_at("name", "ref", "difficulty") }
    # Un tronçon sans nom n'apporte rien à côté d'une piste nommée de même couleur.
    named = found.select { |p| p["name"] || p["ref"] }.map { |p| p["difficulty"] }
    found.reject { |p| !p["name"] && !p["ref"] && named.include?(p["difficulty"]) }
  end

  # Distance, D− et temps (hors pauses) par difficulté, "off" hors piste ou non classé.
  # nil sans catalogue ni GPS.
  def by_difficulty(s, sections)
    return nil if sections.empty?

    sections.each_with_object({}) do |(from, to, difficulty), out|
      sum = out[difficulty || "off"] ||= { "distance" => 0, "drop" => 0, "duration" => 0 }
      ((from + 1)..to).each do |i|
        next if s.stopped?(i)

        sum["distance"] += s.dist[i] - s.dist[i - 1]
        sum["drop"] += s.alt[i - 1] - s.alt[i]
        sum["duration"] += s.time[i] - s.time[i - 1]
      end
    end.each_value { |sum| sum.transform_values!(&:round) }
  end

  # Difficulté de la piste suivie le long de la descente, pour colorer le tracé :
  # [[début, fin, difficulté]], nil hors piste (ou piste sans difficulté dans OSM).
  def sections(s, run, index)
    return [] unless index

    out = []
    (run["startIdx"]...run["endIdx"]).step(2) do |i|
      p = s.point(i)
      difficulty = p && nearest_way(p, index, "piste", PISTE_DIST_M)&.dig("kind").presence
      finish = [ i + 2, run["endIdx"] ].min
      if out.any? && out.last[2] == difficulty
        out.last[1] = finish
      else
        out << [ i, finish, difficulty ]
      end
    end
    smooth_sections(s, out)
  end

  # Les sections trop brèves sont rendues à la précédente (la première, à la suivante).
  def smooth_sections(s, sections)
    out = []
    lead = nil
    sections.each do |from, to, difficulty|
      if s.time[to] - s.time[from] < SECTION_MIN_S
        out.any? ? out.last[1] = to : lead ||= from
      elsif out.any? && out.last[2] == difficulty
        out.last[1] = to
      else
        out << [ lead || from, to, difficulty ]
        lead = nil
      end
    end
    out.empty? && sections.any? ? [ [ sections.first[0], sections.last[1], sections.first[2] ] ] : out
  end

  # Voies qui couvrent une part notable du tronçon, dans l'ordre où on les rencontre.
  def keep_significant(matched)
    counts = matched.compact.tally
    total = counts.values.sum
    counts.keys.select { |w| counts[w] >= [ 4, total * 0.15 ].max }
  end

  # Voie la plus proche de chaque point (un sur deux), nil hors de portée.
  def matches(s, start, finish, index, category, max_m, fill_gaps: false)
    return [] unless index

    points = start.step(finish, 2).filter_map { |i| s.point(i) }
    points += gap_points(s, start, finish) if fill_gaps
    points.map { |p| nearest_way(p, index, category, max_m) }
  end

  def nearest_way(p, index, category, max_m)
    cell = [ (p[0] / CELL_DEG).floor, (p[1] / CELL_DEG).floor ]
    best = nil
    best_d = max_m
    (-1..1).each do |dy|
      (-1..1).each do |dx|
        index[[ category, cell[0] + dy, cell[1] + dx ]]&.each do |way, a, b|
          d = segment_distance(p, a, b)
          next if d > best_d

          best = way
          best_d = d
        end
      end
    end
    best
  end

  # Points en ligne droite (un câble l'est) à travers les trous d'enregistrement, sans
  # quoi une remontée faite montre en pause n'aurait pas de nom.
  def gap_points(s, start, finish)
    ((start + 1)..finish).select { |i| s.gap?(i) }.flat_map do |i|
      a = s.point(i - 1)
      b = s.point(i)
      next [] unless a && b

      steps = (Math.hypot(*offset(a, b)) / GAP_STEP_M).to_i
      (1...steps).map { |k| [ a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps ] }
    end
  end

  # Grille des segments de voies autour de la sortie. nil sans catalogue (pas encore importé).
  def way_index(s)
    points = (0...s.size).filter_map { |i| s.point(i) }
    return nil if points.empty?

    lats, lngs = points.transpose
    rows = SkiWay.overlapping(lats.min, lngs.min, lats.max, lngs.max)
                 .pluck(:category, :kind, :name, :ref, :coords)
    return nil if rows.empty? && !SkiWay.exists?

    rows.each_with_object({}) do |(category, kind, name, ref, coords), index|
      way = { "kind" => kind, "name" => name.presence, "ref" => ref.presence }
      JSON.parse(coords).each_cons(2) do |(alng, alat), (blng, blat)|
        a = [ alat, alng ]
        b = [ blat, blng ]
        rows_range = Range.new(*[ alat, blat ].minmax.map { |v| (v / CELL_DEG).floor })
        cols_range = Range.new(*[ alng, blng ].minmax.map { |v| (v / CELL_DEG).floor })
        rows_range.each do |y|
          cols_range.each { |x| (index[[ category, y, x ]] ||= []) << [ way, a, b ] }
        end
      end
    end
  rescue ActiveRecord::StatementInvalid, ActiveRecord::ConnectionNotEstablished
    nil
  end

  # Écart en mètres (est, nord) de `a` à `b`, points [lat, lng].
  def offset(a, b)
    [ (b[1] - a[1]) * 111_320 * Math.cos(a[0] * Math::PI / 180), (b[0] - a[0]) * 111_320 ]
  end

  def segment_distance(p, a, b)
    ax, ay = offset(p, a)
    bx, by = offset(p, b)
    dx = bx - ax
    dy = by - ay
    length = dx * dx + dy * dy
    t = length.zero? ? 0 : (-(ax * dx + ay * dy) / length).clamp(0, 1)
    Math.hypot(ax + t * dx, ay + t * dy)
  end
end
