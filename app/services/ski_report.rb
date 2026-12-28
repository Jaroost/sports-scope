# Analyse de ski d'une sortie et ce qui la compare aux autres : bilan par saison et mêmes
# descentes déjà faites. Les analyses manquantes sont calculées à la première lecture puis
# gardées (`ski_analysis`, remis à NULL quand les streams changent). Une sortie Strava dont
# les streams n'ont jamais été récupérés ne compte pas (`missing`).
class SkiReport
  SEASON_START_MONTH = 11
  SAME_END_M = 150          # même départ et même arrivée : la même descente
  SAME_LENGTH_RATIO = 0.2
  MAX_HISTORY = 30

  Entry = Struct.new(:source, :external_id, :name, :started_at, :analysis)

  def initialize(user)
    @user = user
  end

  # Analyse d'une sortie, calculée au besoin. `update_column` : ni `updated_at` ni callbacks,
  # ce cache ne doit pas invalider `UserActivities.data_version`.
  def self.analysis_for(record)
    stored = record.ski_analysis
    fresh = stored && stored["version"] == SkiAnalysis::VERSION &&
            (stored["catalog"] || !catalog?)
    return stored if fresh
    return nil if record.streams.blank?

    SkiAnalysis.compute(record.effective_streams).tap { |a| record.update_column(:ski_analysis, a) }
  end

  def self.catalog?
    SkiWay.exists?
  rescue ActiveRecord::StatementInvalid, ActiveRecord::ConnectionNotEstablished
    false
  end

  def self.season_of(time)
    year = time.month >= SEASON_START_MONTH ? time.year : time.year - 1
    "#{year}-#{(year + 1) % 100}"
  end

  # Même départ, même arrivée, longueur voisine (aussi pour le ski de randonnée).
  def self.same_run?(a, b)
    return false unless a["start"] && a["end"] && b["start"] && b["end"]

    (a["distance"] - b["distance"]).abs <= a["distance"] * SAME_LENGTH_RATIO &&
      [ %w[start start], %w[end end] ].all? { |k, l| Math.hypot(*SkiAnalysis.offset(a[k], b[l])) <= SAME_END_M }
  end

  def for(record, source)
    analysis = self.class.analysis_for(record)
    return nil unless analysis

    external_id = (source == "strava" ? record.strava_id : record.id).to_s
    { analysis: with_start_times(analysis, record), seasons: seasons,
      season: record.started_at && self.class.season_of(record.started_at),
      missing: missing, history: history(analysis, source, external_id) }
  end

  # Toutes les sorties de ski analysables de l'utilisateur, la plus récente d'abord.
  def entries
    @entries ||= begin
      @missing = 0
      [ [ "strava", @user.strava_activities.where(ignored: false), :strava_id ],
        [ "imported", @user.imported_activities, :id ] ].flat_map do |source, scope, key|
        rows = scope.where("activity_type ~* ?", SkiAnalysis::SPORTS.source)
                    .pluck(:id, key, :name, :started_at, :ski_analysis)
        rows.filter_map do |id, external_id, name, started_at, analysis|
          analysis = self.class.analysis_for(scope.klass.find(id)) unless analysis && analysis["version"] == SkiAnalysis::VERSION
          next (@missing += 1) && nil unless analysis

          Entry.new(source, external_id.to_s, name, started_at, analysis)
        end
      end.sort_by { |e| e.started_at || Time.at(0) }.reverse
    end
  end

  def missing
    entries && @missing
  end

  def seasons(list = entries)
    list.select(&:started_at).group_by { |e| self.class.season_of(e.started_at) }.map do |season, list|
      totals = list.map { |e| e.analysis["totals"] }
      fastest = list.max_by { |e| e.analysis["totals"]["maxSpeed"].to_f }
      {
        season: season,
        days: list.map { |e| e.started_at.to_date }.uniq.size,
        runs: totals.sum { |t| t["runs"] },
        drop: totals.sum { |t| t["drop"] },
        distance: totals.sum { |t| t["distance"] },
        skiing: totals.sum { |t| t["skiing"] },
        maxSpeed: fastest.analysis["totals"]["maxSpeed"],
        maxSpeedActivity: { source: fastest.source, id: fastest.external_id }
      }
    end.sort_by { |h| h[:season] }.reverse
  end

  private

  # Heure de départ de chaque descente et de chaque arrêt. Ajoutée à la lecture, hors du cache `ski_analysis` :
  # elle se déduit du départ de la sortie et du flux temps.
  def with_start_times(analysis, record)
    time = PeakPowerCurve.stream_values(record.effective_streams || {}, "time")
    return analysis unless record.started_at && time

    dated = lambda do |list|
      list.map do |item|
        offset = time[item["startIdx"]]
        offset ? item.merge("startedAt" => (record.started_at + offset).iso8601) : item
      end
    end
    analysis.merge("runs" => dated.call(analysis["runs"]), "stops" => dated.call(analysis["stops"]))
  end

  # Pour chaque descente de la sortie, les passages au même endroit (elle comprise).
  def history(analysis, source, external_id)
    all = entries.flat_map { |e| e.analysis["runs"].map { |r| [ e, r ] } }
    analysis["runs"].each_with_object({}) do |run, out|
      same = all.select { |_, other| self.class.same_run?(run, other) }
      next if same.size < 2

      out[run["index"]] = same.first(MAX_HISTORY).map do |e, r|
        { source: e.source, id: e.external_id, date: e.started_at&.iso8601, index: r["index"],
          duration: r["duration"], pausedSeconds: r["pausedSeconds"], avgSpeed: r["avgSpeed"],
          maxSpeed: r["maxSpeed"],
          current: e.source == source && e.external_id == external_id && r["index"] == run["index"] }
      end
    end
  end
end
