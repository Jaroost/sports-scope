# Shared behaviour for the two heterogeneous activity tables — `StravaActivity`
# (synced from the API) and `ImportedActivity` (uploaded FIT files). Both store
# the same `streams` jsonb shape and the same set of columns *derived* from those
# streams, so the read-through/compute logic lives here rather than being
# duplicated per model.
#
# Cross-activity *queries* (aggregations spanning both tables) live in
# `UserActivities`; this concern only covers per-row derivations.
module Activityable
  extend ActiveSupport::Concern

  # Standard cycling peak-power durations (seconds). Re-exposed on each model
  # for backwards-compatible callers.
  PEAK_POWER_DURATIONS = PeakPowerCurve::DURATIONS

  # ── Registre unique des métriques dérivées des streams ──────────────────────
  # Chaque entrée = `colonne => lambda(streams)`. C'est LA source de vérité de
  # « tout ce qui se calcule à partir des streams d'une activité » : l'écriture
  # des streams (`store_streams!`) comme le recalcul en masse
  # (`ActivityDerivationsBackfill`) itèrent dessus. Ajouter une métrique dérivée
  # = ajouter UNE ligne ici (+ la colonne en base), rien d'autre à toucher.
  #
  # Ces valeurs sont des dérivés INTRINSÈQUES de la sortie (indépendants des
  # seuils modifiables de l'athlète), d'où leur stockage. Les métriques qui
  # dépendent de seuils (TSS, zones, FTP…) restent calculées à la lecture.
  STREAM_DERIVATIONS = {
    peak_powers: ->(streams) { PeakPowerCurve.compute_from(streams) },
    # La jumelle cardio de `peak_powers`, restreinte aux durées qui ancrent un seuil
    # (`LthrEstimator::DURATIONS`) : en deçà de 20 min on lirait surtout l'inertie du
    # cœur, pas un palier. C'est elle qui rend le LTHR estimable au niveau de
    # l'athlète, et plus seulement sortie par sortie.
    peak_heartrates: ->(streams) { PeakPowerCurve.mean_max(streams, 'heartrate', LthrEstimator::DURATIONS) },
    normalized_power: ->(streams) { TrainingLoad.normalized_power(streams) },
    hr_histogram: ->(streams) { ZoneDistribution.histogram(streams, 'heartrate', ZoneDistribution::HR_BUCKET) },
    power_histogram: ->(streams) { ZoneDistribution.histogram(streams, 'watts', ZoneDistribution::POWER_BUCKET) },
    track_cells: ->(streams) { TrackFingerprint.compute_from(streams) }
  }.freeze

  included do
    # Activités porteuses de streams détaillés (cible des recalculs dérivés).
    scope :with_streams, -> { where.not(streams: {}) }

    # Le tracé a changé (nouveaux streams, exclusions) : la distance « nouvelle » de
    # cette sortie et de toutes les suivantes est à refaire (`ExploredDistance`).
    after_commit :schedule_explored_distance, on: %i[create update], if: :saved_change_to_track_cells?
  end

  # Write-through of a detailed streams hash (the key_by_type shape returned by
  # the Strava streams API / produced by the FIT importer), then (re)compute all
  # derived columns from the registry. Returns self.
  def store_streams!(streams)
    self.streams = streams.is_a?(Hash) ? streams : {}
    assign_derivations
    save!
    self
  end

  # Streams tels que les voit tout le reste de l'app : bruts moins ce que l'utilisateur
  # a écarté (`stream_exclusions`). Les streams stockés ne sont jamais modifiés.
  def effective_streams
    StreamExclusions.apply(streams, stream_exclusions)
  end

  # Ce que le masque a retiré (canaux écartés + échantillons des plages), pour l'afficher
  # en transparence sur les graphiques. {} sans exclusion.
  def ignored_streams
    StreamExclusions.ignored(streams, stream_exclusions)
  end

  # Pose les exclusions (document assaini) et recalcule les dérivées dessus. `save!`
  # bumpe `updated_at` : `UserActivities.data_version` change, FTP / LTHR / records /
  # charge se recalculent à la prochaine lecture.
  def update_stream_exclusions!(input)
    self.stream_exclusions = StreamExclusions.sanitize(input)
    assign_derivations
    save!
    self
  end

  # Valeurs de résumé à neutraliser dans les payloads : un canal écarté ne doit plus
  # afficher de moyenne ni de maximum issus du capteur défaillant.
  def excluded_summary_overrides
    StreamExclusions.channels(stream_exclusions).flat_map { |c| StreamExclusions::SUMMARY_FIELDS[c] }
                    .index_with { nil }
  end

  # Recompute every derived column from the stored `streams` and persist. No-op
  # save when nothing changed. Returns true iff at least one column changed.
  #
  # Point d'entrée unique du recalcul : utilisé pour le calcul paresseux (1ʳᵉ
  # consultation d'un import) comme pour le backfill de masse après l'ajout d'une
  # nouvelle dérivation au registre.
  def recompute_derivations!
    assign_derivations
    return false unless changed?

    save!
    true
  end

  private

  def schedule_explored_distance
    ExploredDistance.schedule(user_id)
  end

  def assign_derivations
    visible = effective_streams
    self.ski_analysis = nil # recalculée à la lecture (SkiReport)
    self.tour_analysis = nil # idem (TourReport)
    STREAM_DERIVATIONS.each { |column, compute| self[column] = compute.call(visible) }
    self.swim_bests = SwimMetrics.swim?(activity_type) ? SwimMetrics.best_times(visible) : {}
    self.run_bests = RunMetrics.run?(activity_type) ? RunMetrics.best_times(visible) : nil
  end
end
