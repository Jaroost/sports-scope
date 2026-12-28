# Ski de randonnée : la sortie lue en montées, transitions et descentes. Calcul pur sur les
# streams (distance, altitude, temps, fréquence cardiaque) ; stocké tel quel dans
# `tour_analysis` (clés en camelCase, lues par le front), bumper VERSION après un changement.
#
# `SkiAnalysis` n'est pas réutilisable ici : ses montées sont des remontées mécaniques et son
# seuil d'arrêt (1 m/s) classerait à l'arrêt une montée à peaux normale.
module TourAnalysis
  module_function

  VERSION = 3
  SPORTS = /backcountry_?ski|ski_?tour|splitboard/i

  REVERSAL_M = 40         # on repart d'autant dans l'autre sens : la montée (descente) est finie
  TRIM_ALT_M = 10         # approche plate et attente au sommet, rognées
  STOP_WINDOW_S = 30      # à l'arrêt : moins de STOP_DIST_M et STOP_ALT_M sur cette fenêtre
  STOP_DIST_M = 8
  STOP_ALT_M = 3
  STOP_MIN_S = 45         # plus court (conversion, photo) : compté en mouvement

  def tour?(activity_type)
    activity_type.to_s.match?(SPORTS)
  end

  def compute(streams)
    s = SkiAnalysis::Track.new(streams)
    return result([], [], empty_time, catalog: true) unless s.valid?

    hr = PeakPowerCurve.stream_values(streams, "heartrate")
    stops = stops(s)
    legs = legs(s)
    stopped = Array.new(s.size) # catégorie de l'arrêt qui couvre l'intervalle i-1 → i
    stops.each do |stop|
      stop.merge!(stop_place(stop, legs))
      ((stop["startIdx"] + 1)..stop["endIdx"]).each { |i| stopped[i] = stop["place"] }
    end

    time = empty_time
    direction = Array.new(s.size)
    legs.each { |from, to, dir| ((from + 1)..to).each { |i| direction[i] = dir } }
    (1...s.size).each do |i|
      key = case stopped[i]
      when "summit", "bottom" then "transitions"
      when "climb", "descent" then "pauses"
      when "other" then "other"
      else direction[i] || "other"
      end
      time[key] += s.time[i] - s.time[i - 1]
    end

    index = SkiAnalysis.way_index(s) # pistes OSM, nil sans catalogue
    described = legs.map { |from, to, dir| leg(s, hr, from, to, dir, stopped, index) }
    # Sans GPS il n'y a aucune piste à chercher : inutile de recalculer plus tard.
    result(described, stops, time, catalog: !index.nil? || (0...s.size).none? { |i| s.point(i) })
  end

  def empty_time
    { "up" => 0, "down" => 0, "transitions" => 0, "pauses" => 0, "other" => 0 }
  end

  def result(legs, stops, time, catalog:)
    up, down = legs.partition { |l| l["dir"] == "up" }
    [ up, down ].each { |list| list.each_with_index { |l, i| l["index"] = i + 1 } }
    moving = up.sum { |l| l["moving"] }
    gain = up.sum { |l| l["gain"] }
    with_hr = up.select { |l| l["beats"] }
    beats = with_hr.sum { |l| l["beats"] }
    {
      "version" => VERSION,
      "catalog" => catalog,
      "legs" => legs,
      "stops" => stops,
      "time" => time,
      "totals" => {
        "gain" => gain, "drop" => down.sum { |l| l["gain"] }, "ascents" => up.size, "descents" => down.size,
        "upMoving" => moving,
        "vam" => rate(gain, moving),
        "avgHr" => with_hr.any? ? (beats * 60.0 / with_hr.sum { |l| l["moving"] }).round : nil,
        "hrGain" => with_hr.sum { |l| l["gain"] },
        "beats" => beats.positive? ? beats.round : nil
      }
    }
  end

  # Mètres par heure.
  def rate(meters, seconds)
    seconds.positive? ? (meters * 3600.0 / seconds).round : nil
  end

  # [début, fin, "up"|"down"] : zigzag sur l'altitude, puis bouts plats rognés.
  def legs(s)
    pivots = []
    dir = 0
    lo = hi = 0
    from = nil
    (1...s.size).each do |i|
      h = s.alt[i]
      case dir
      when 0
        lo = i if h < s.alt[lo]
        hi = i if h > s.alt[hi]
        if h - s.alt[lo] >= REVERSAL_M
          dir, from, hi = 1, lo, i
        elsif s.alt[hi] - h >= REVERSAL_M
          dir, from, lo = -1, hi, i
        end
      when 1
        if h > s.alt[hi]
          hi = i
        elsif s.alt[hi] - h >= REVERSAL_M
          pivots << [ from, hi, 1 ]
          dir, from, lo = -1, hi, i
        end
      else
        if h < s.alt[lo]
          lo = i
        elsif h - s.alt[lo] >= REVERSAL_M
          pivots << [ from, lo, -1 ]
          dir, from, hi = 1, lo, i
        end
      end
    end
    pivots << [ from, dir == 1 ? hi : lo, dir ] unless dir.zero?
    pivots.map { |a, b, sign| trim(s, a, b, sign) }
  end

  def trim(s, first, last, sign)
    h = ->(i) { s.alt[i] * sign }
    start = first
    (first..last).each { |i| start = i if h.call(i) <= h.call(first) + TRIM_ALT_M }
    finish = (start..last).find { |i| h.call(i) >= h.call(last) - TRIM_ALT_M } || last
    [ start, finish, sign == 1 ? "up" : "down" ]
  end

  def stops(s)
    spans = []
    a = b = 0
    (1...s.size).each do |i|
      middle = (s.time[i - 1] + s.time[i]) / 2.0
      a += 1 while a < i - 1 && s.time[a + 1] <= middle - STOP_WINDOW_S / 2
      b = i if b < i
      b += 1 while b < s.size - 1 && s.time[b] < middle + STOP_WINDOW_S / 2
      next unless still?(s, i, a, b)

      spans.last && spans.last[1] == i - 1 ? spans.last[1] = i : spans << [ i - 1, i ]
    end
    spans.filter_map do |from, to|
      duration = s.time[to] - s.time[from]
      { "startIdx" => from, "endIdx" => to, "duration" => duration } if duration >= STOP_MIN_S
    end
  end

  def still?(s, i, a, b)
    # Trou d'enregistrement (montre en pause) : à l'arrêt si l'on n'a presque pas avancé.
    if s.time[i] - s.time[i - 1] >= STOP_WINDOW_S
      return s.dist[i] - s.dist[i - 1] < (s.time[i] - s.time[i - 1]) * STOP_DIST_M / STOP_WINDOW_S
    end

    span = s.time[b] - s.time[a]
    return false if span < STOP_WINDOW_S / 2

    scale = [ span.to_f / STOP_WINDOW_S, 1 ].max
    s.dist[b] - s.dist[a] < STOP_DIST_M * scale && (s.alt[b] - s.alt[a]).abs < STOP_ALT_M * scale
  end

  # Pause dans une montée ou une descente, transition au sommet ou en bas, sinon ailleurs.
  def stop_place(stop, legs)
    middle = (stop["startIdx"] + stop["endIdx"]) / 2
    inside = legs.index { |from, to, _| middle > from && middle < to }
    return { "place" => legs[inside][2] == "up" ? "climb" : "descent", "leg" => inside + 1 } if inside

    before = legs.rindex { |_, to, _| to <= middle }
    return { "place" => "other" } unless before && before < legs.size - 1

    { "place" => legs[before][2] == "up" ? "summit" : "bottom" }
  end

  def leg(s, hr, from, to, dir, stopped, index)
    totals = sums(s, hr, from, to, stopped)
    gain = (s.alt[to] - s.alt[from]).abs
    distance = s.dist[to] - s.dist[from]
    out = {
      "dir" => dir, "startIdx" => from, "endIdx" => to,
      "duration" => s.time[to] - s.time[from], "moving" => totals[:moving],
      "gain" => gain.round, "distance" => distance.round,
      "avgGrade" => distance.positive? ? (gain / distance * 100).round(1) : nil,
      "startAlt" => s.alt[from].round, "endAlt" => s.alt[to].round,
      "avgHr" => totals[:hr]
    }
    dir == "up" ? out.merge(climb_figures(s, hr, from, to, gain, distance, totals, stopped)) : out.merge(descent_figures(s, from, to, index))
  end

  # Temps en mouvement et FC moyenne (pondérée par le temps) sur [from, to].
  def sums(s, hr, from, to, stopped)
    moving = hr_time = hr_sum = 0
    ((from + 1)..to).each do |i|
      next if stopped[i]

      dt = s.time[i] - s.time[i - 1]
      moving += dt
      bpm = hr && hr[i]
      next unless bpm&.positive?

      hr_time += dt
      hr_sum += bpm * dt
    end
    # Cardio trop troué : pas de moyenne plutôt qu'une moyenne d'un bout de montée.
    mean = hr_time.positive? && hr_time >= moving * 0.8 ? (hr_sum.to_f / hr_time).round : nil
    { moving: moving, hr: mean }
  end

  def climb_figures(s, hr, from, to, gain, distance, totals, stopped)
    moving = totals[:moving]
    half = s.alt[from] + (s.alt[to] - s.alt[from]) / 2.0
    mid = (from..to).find { |i| s.alt[i] >= half } || to
    halves = [ [ from, mid ], [ mid, to ] ].map do |a, b|
      part = sums(s, hr, a, b, stopped)
      { "vam" => rate(s.alt[b] - s.alt[a], part[:moving]), "avgHr" => part[:hr] }
    end
    {
      "vam" => rate(gain, moving),
      "vamElapsed" => rate(gain, s.time[to] - s.time[from]),
      "halves" => halves,
      # Battements dépensés : « mètres gagnés pour 1000 battements » compare les montées à effort égal.
      "beats" => totals[:hr] ? (totals[:hr] * moving / 60.0).round : nil,
      # Méthode de Munter : km + D+/100 par heure (4 est la référence à la montée).
      "munter" => moving.positive? ? ((distance / 1000.0 + gain / 100.0) * 3600 / moving).round(1) : nil
    }
  end

  # Les mêmes colonnes que le tableau des descentes en alpin, calculées de la même façon
  # (pauses dès 10 s, moyenne hors pauses), sans son seuil de vitesse : à ski de randonnée,
  # une descente lente (neige lourde, forêt) reste une descente. `start`, `end` et
  # `sections` servent à comparer les passages et à colorer le tracé.
  def descent_figures(s, from, to, index)
    run = SkiAnalysis.run(s, from, to, min_peak: 0) || {}
    out = run.slice("avgSpeed", "maxSpeed", "minSpeed", "maxGrade", "turns", "pauses", "pausedSeconds")
    span = { "startIdx" => from, "endIdx" => to }
    out["pistes"] = SkiAnalysis.pistes(s, span, index)
    out["sections"] = SkiAnalysis.sections(s, span, index)
    out["start"] = s.point(from)
    out["end"] = s.point(to)
    out
  end
end
