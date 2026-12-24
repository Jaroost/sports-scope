# Course à pied : meilleurs temps sur 1, 5 et 10 km à l'intérieur d'une sortie, stockés
# par sortie (`run_bests`). Temps écoulé : un arrêt compte, comme en course officielle.
module RunMetrics
  module_function

  DISTANCES = [1000, 5000, 10_000].freeze
  # Sous le record du monde du 1000 m : pas un coureur.
  MIN_S_PER_100 = 13.0
  # Saut de la distance enregistrée (GPS) : au-delà de cette vitesse plus la marge,
  # aucune fenêtre ne doit enjamber les deux échantillons.
  MAX_SPEED = 10.0 # m/s
  JUMP_SLACK_M = 20

  def run?(activity_type)
    PerformanceRecords.sport_category(activity_type) == "running"
  end

  def best_times(streams)
    return {} unless streams.is_a?(Hash)

    time = PeakPowerCurve.stream_values(streams, "time")
    dist = PeakPowerCurve.stream_values(streams, "distance")
    return {} unless time && dist

    points = time.zip(dist).select { |t, d| t && d }
    parts = points.slice_when { |(t0, d0), (t1, d1)| d1 - d0 > MAX_SPEED * (t1 - t0) + JUMP_SLACK_M }
                  .select { |part| part.size > 1 }

    DISTANCES.each_with_object({}) do |target, out|
      seconds = parts.filter_map { |part| SwimMetrics.fastest(part, target, MIN_S_PER_100) }.min
      out[target.to_s] = seconds.round(1) if seconds
    end
  end

  # [temps, ligne] du meilleur temps sur `distance`, ou nil.
  def best_in(rows, distance)
    rows.filter_map do |r|
      value = SwimMetrics.parse(r["run_bests"])[distance.to_s]
      [value.to_f, r] if value.to_f.positive?
    end.min_by(&:first)
  end

  # Calcule les meilleurs temps des sorties qui ont des streams mais pas encore de
  # valeur. `updated_at` est bumpé pour invalider les caches (`data_version`).
  def backfill(user)
    [user.strava_activities, user.imported_activities].each do |scope|
      ids = scope.where("activity_type ~* 'run|trail'").where(run_bests: nil).with_streams.pluck(:id)
      ids.each do |id|
        record = scope.find(id)
        next unless run?(record.activity_type)

        record.update_columns(run_bests: best_times(record.effective_streams), updated_at: Time.current)
      end
    end
  end
end
