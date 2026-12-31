# Voyage de plusieurs jours : l'itinéraire « master » porte le tracé entier, chaque jour est
# un itinéraire enfant qui en est une tranche. Les deux ne divergent jamais : on découpe le
# master après son enregistrement (`split`), on le recompose après celui d'un jour (`merge`).
#
# Un jalon est la clé `stage` (`{key, date?, time?, title?}`) du point d'étape où un jour
# COMMENCE ; le premier point porte le jour 1 dès qu'il y a un jalon.
class TripSync
  class Invalid < StandardError; end

  # Écart (m) sous lequel un sommet est tenu pour le point cherché.
  SAME_POINT_M = 2
  # Demi-tour assumé : rattaché à chaque jour qui passe à moins de cette distance.
  UTURN_RADIUS_M = 30
  # Portés par le tronçon ENTRANT d'un point : ils appartiennent au jour qui s'y termine.
  INCOMING_KEYS = %w[free path forks uturn_ok].freeze

  class << self
    def trip?(waypoints)
      Array(waypoints).drop(1).any? { |w| w["stage"] }
    end

    # Recrée les jours d'après le master. `cuts` : index de géométrie de chaque jalon.
    def split(master, cuts)
      Route.transaction do
        next master.days.destroy_all unless trip?(master.waypoints)

        ensure_first_stage(master)
        validate_dates!(master.waypoints.filter_map { |w| w.dig("stage", "date") })
        write_days(master, day_slices(master, cuts))
      end
      master.days.reload
    end

    # Reporte sur les jours ce qui vient du master sans toucher au tracé (nom, vitesse…).
    def propagate(master)
      master.days.each do |day|
        day.assign_attributes(inherited(master))
        day.name = day_name(master, day.waypoints.first["stage"], day.stage_position)
        day.save! if day.changed?
      end
    end

    # Recompose le master après l'enregistrement d'un jour.
    def merge(day)
      master = day.parent
      Route.transaction do
        normalize_day(day)
        days = master.days.reload.to_a
        validate_dates!(days.filter_map { |d| d.stage_date&.iso8601 })
        write_master(master, days)
        sync_plan(day)
      end
      master.days.reload
    end

    # Change (ou retire) la date d'un jour, depuis le planning hebdomadaire.
    def reschedule(day, date)
      Route.transaction do
        master = day.parent
        others = master.days.reload.to_a
        validate_dates!(others.filter_map { |d| d.id == day.id ? date&.iso8601 : d.stage_date&.iso8601 })
        stage = day.waypoints.first["stage"].except("date")
        stage["date"] = date.iso8601 if date
        day.update!(stage_date: date, waypoints: [ day.waypoints.first.merge("stage" => stage), *day.waypoints.drop(1) ])
        master.update!(waypoints: master.waypoints.map do |w|
          w.dig("stage", "key") == day.stage_key ? w.merge("stage" => stage) : w
        end)
        sync_plan(day)
      end
    end

    def default_day_name(master, position)
      suffix = I18n.t("routes.trip.day_name", day: position + 1)
      "#{master.name.first(Route::NAME_MAX - suffix.length - 3)} · #{suffix}"
    end

    private

    def day_name(master, stage, position)
      stage["title"].presence&.first(Route::NAME_MAX) || default_day_name(master, position)
    end

    def inherited(master)
      { activity: master.activity, profile: master.profile, avg_speed_kmh: master[:avg_speed_kmh],
        share_map_style: master.share_map_style }
    end

    def ensure_first_stage(master)
      return if master.waypoints.first["stage"]

      first = master.waypoints.first.merge("stage" => { "key" => SecureRandom.hex(6) })
      master.update!(waypoints: [ first, *master.waypoints.drop(1) ])
    end

    def validate_dates!(dates)
      return if dates.each_cons(2).all? { |a, b| a < b }

      raise Invalid, I18n.t("routes.trip.error_dates")
    end

    # Une tranche par jour : points d'étape, géométrie et distance depuis le départ.
    def day_slices(master, cuts)
      wps = master.waypoints
      geom = master.geometry
      starts = [ 0, *(1...wps.size).select { |i| wps[i]["stage"] } ]
      bounds = geom.empty? ? Array.new(starts.size, 0) : validate_cuts!(cuts, starts.size - 1, geom.size)
      bounds = [ 0, *bounds ] if geom.any?
      cum = cumulative(geom)

      starts.each_with_index.filter_map do |from, d|
        to = starts[d + 1] || (wps.size - 1)
        # Jalon posé sur le dernier point : le jour suivant n'a pas encore de tracé.
        next if to <= from

        g_from = bounds[d]
        g_to = bounds[d + 1] || [ geom.size - 1, 0 ].max
        day_wps = wps[from..to].map(&:dup)
        day_wps[0] = day_wps[0].except(*INCOMING_KEYS)
        day_wps[-1] = day_wps[-1].except("stage") if starts[d + 1]
        { stage: wps[from]["stage"], waypoints: day_wps, geometry: geom[g_from..g_to] || [],
          start_m: cum[g_from] || 0.0, end_m: cum[g_to] || 0.0 }
      end
    end

    def validate_cuts!(cuts, count, size)
      ok = cuts.is_a?(Array) && cuts.size == count && cuts.all? { |c| c.is_a?(Integer) && c.between?(0, size - 1) } &&
           cuts.each_cons(2).all? { |a, b| a <= b }
      raise Invalid, "stage_cuts invalid" unless ok

      cuts
    end

    def write_days(master, slices)
      existing = master.days.index_by(&:stage_key)
      total_m = cumulative(master.geometry).last.to_f
      ratio = total_m.positive? && master.distance_m ? master.distance_m / total_m : 1.0
      hints = split_hints(master.voice_hints, slices)
      markers = split_nearest(master.markers, slices)
      pois = split_nearest(master.pois, slices)

      kept = slices.each_with_index.map do |slice, position|
        key = slice[:stage]["key"]
        day = existing[key] || master.days.new(user: master.user, stage_key: key)
        gain, loss = gain_loss(slice[:geometry])
        day.assign_attributes(
          **inherited(master),
          name: day_name(master, slice[:stage], position),
          stage_position: position,
          stage_date: slice[:stage]["date"],
          stage_time: slice[:stage]["time"],
          waypoints: slice[:waypoints],
          geometry: slice[:geometry],
          voice_hints: hints[position],
          markers: markers[position],
          pois: pois[position],
          accepted_uturns: master.accepted_uturns.select { |u| near?(slice[:geometry], u, UTURN_RADIUS_M) },
          climb_names: day_climb_names(master.climb_names, slice),
          distance_m: positive((slice[:end_m] - slice[:start_m]) * ratio),
          elevation_gain_m: positive(gain),
          elevation_loss_m: positive(loss),
        )
        rescheduled = day.new_record? || day.stage_date_changed?
        day.save! if day.changed?
        sync_plan(day) if rescheduled
        day.id
      end
      existing.values.reject { |d| kept.include?(d.id) }.each(&:destroy!)
    end

    # Le serveur fait foi sur la clé et les jalons d'un jour : un seul, sur son premier point.
    def normalize_day(day)
      first = day.waypoints.first
      stage = (first["stage"] || {}).merge("key" => day.stage_key)
      default = default_day_name(day.parent, day.stage_position)
      if day.saved_change_to_name?
        day.name == default ? stage.delete("title") : stage["title"] = day.name
      end
      day.update!(
        name: day_name(day.parent, stage, day.stage_position),
        stage_date: stage["date"],
        stage_time: stage["time"],
        waypoints: [ first.except(*INCOMING_KEYS).merge("stage" => stage), *day.waypoints.drop(1).map { |w| w.except("stage") } ],
      )
    end

    def write_master(master, days)
      waypoints = []
      geometry = []
      climb_names = []
      offset_km = 0.0
      days.each do |day|
        wps = day.waypoints
        if waypoints.empty?
          waypoints = wps.dup
        else
          junction = waypoints.pop.merge("stage" => wps.first["stage"])
          waypoints.push(junction, *wps.drop(1))
        end
        part = day.geometry
        geometry.concat(geometry.any? && part.first == geometry.last ? part.drop(1) : part)
        climb_names.concat(day.climb_names.map { |c| c.merge("km" => c["km"] + offset_km) })
        offset_km += cumulative(part).last.to_f / 1000
      end
      # Jalon en attente (dernier point du master, sans jour) : il n'est porté par aucun enfant.
      pending = master.waypoints.last["stage"]
      if pending && days.none? { |d| d.stage_key == pending["key"] }
        waypoints[-1] = waypoints[-1].merge("stage" => pending)
      end

      master.update!(
        waypoints: waypoints,
        geometry: geometry,
        climb_names: climb_names,
        voice_hints: days.flat_map(&:voice_hints),
        pois: days.flat_map(&:pois).uniq,
        markers: days.flat_map(&:markers).uniq,
        accepted_uturns: days.flat_map(&:accepted_uturns).uniq,
        distance_m: positive(days.sum { |d| d.distance_m.to_f }),
        elevation_gain_m: positive(days.sum { |d| d.elevation_gain_m.to_f }),
        elevation_loss_m: positive(days.sum { |d| d.elevation_loss_m.to_f }),
      )
    end

    # Une sortie prévue par jour daté ; déplacée ou retirée avec sa date.
    def sync_plan(day)
      plans = PlannedRide.where(user_id: day.user_id, route_id: day.id).order(:id).to_a
      return plans.each(&:destroy!) unless day.stage_date

      plan = plans.shift
      plans.each(&:destroy!)
      return if plan && plan.planned_on == day.stage_date

      position = (PlannedRide.where(user_id: day.user_id, planned_on: day.stage_date).maximum(:position) || -1) + 1
      attrs = { planned_on: day.stage_date, position: position }
      plan ? plan.update!(attrs) : PlannedRide.create!(user_id: day.user_id, route: day, **attrs)
    end

    # Les indications suivent l'ordre du parcours : on les place en avançant sur le tracé,
    # ce qui départage les deux passages d'un aller-retour.
    def split_hints(hints, slices)
      out = Array.new(slices.size) { [] }
      points = slices.flat_map.with_index { |s, d| s[:geometry].map { |p| [ p, d ] } }
      cursor = 0
      Array(hints).each do |hint|
        next if points.empty?

        at = (cursor...points.size).find { |i| distance(points[i][0], hint) <= SAME_POINT_M }
        at ||= (cursor...points.size).min_by { |i| distance(points[i][0], hint) }
        cursor = at
        out[points[at][1]] << hint
      end
      out
    end

    # Repères et lieux : au jour qui passe au plus près.
    def split_nearest(items, slices)
      out = Array.new(slices.size) { [] }
      Array(items).each do |item|
        best = slices.each_index.min_by do |d|
          slices[d][:geometry].map { |p| distance(p, item) }.min || Float::INFINITY
        end
        out[best] << item if best
      end
      out
    end

    def day_climb_names(names, slice)
      from = slice[:start_m] / 1000
      to = slice[:end_m] / 1000
      Array(names).filter_map do |c|
        c.merge("km" => c["km"] - from) if c["km"] > from && c["km"] <= to + 0.05
      end
    end

    def near?(geometry, item, radius)
      geometry.any? { |p| distance(p, item) <= radius }
    end

    def distance(point, item)
      Route.haversine_m(point[0], point[1], item["lng"], item["lat"])
    end

    def cumulative(geometry)
      total = 0.0
      geometry.each_with_index.map do |p, i|
        total += Route.haversine_m(geometry[i - 1][0], geometry[i - 1][1], p[0], p[1]) if i.positive?
        total
      end
    end

    # Miroir de computeGainLoss (routeHelpers.ts) : altitude lissée sur 5 sommets.
    def gain_loss(geometry, half = 2)
      gain = loss = 0.0
      previous = nil
      geometry.each_index do |i|
        window = geometry[[ i - half, 0 ].max..(i + half)].filter_map { |p| p[2] }
        next if window.empty?

        smooth = window.sum / window.size
        if previous
          delta = smooth - previous
          delta.positive? ? gain += delta : loss -= delta
        end
        previous = smooth
      end
      [ gain, loss ]
    end

    def positive(value)
      value.positive? ? value : nil
    end
  end
end
