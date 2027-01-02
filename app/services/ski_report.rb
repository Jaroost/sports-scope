# Analyse de ski d'une sortie et ce qui la compare aux autres : bilan par saison et mêmes
# descentes déjà faites. Les analyses manquantes sont calculées à la première lecture puis
# gardées (`ski_analysis`, remis à NULL quand les streams changent). Une sortie Strava dont
# les streams n'ont jamais été récupérés ne compte pas (`missing`).
class SkiReport
  SEASON_START_MONTH = 11
  SAME_END_M = 150          # même départ et même arrivée : la même descente
  SAME_LENGTH_RATIO = 0.2
  MAX_HISTORY = 30
  SAME_PISTE_M = 3000       # même numéro / nom plus loin : un autre domaine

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
      missing: missing, history: history(analysis, source, external_id),
      runBests: run_bests(analysis, source, external_id),
      records: records(record.started_at && self.class.season_of(record.started_at)),
      domain: domain(source, external_id) }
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

  # Records de la saison de la sortie et de tout l'historique : meilleure journée en D−,
  # plus longue descente sans pause, vitesse max.
  def records(season)
    dated = entries.select(&:started_at)
    { season: records_of(dated.select { |e| self.class.season_of(e.started_at) == season }),
      all: records_of(dated) }
  end

  # Meilleur temps sans pause de chaque descente faite au moins deux fois au même endroit,
  # sur tout l'historique (`history` est plafonné).
  def run_bests(analysis, source, external_id)
    analysis["runs"].each_with_object({}) do |run, out|
      same = passes(run)
      next if same.size < 2

      e, best = same.reject { |_, r| r["pausedSeconds"].positive? }.min_by { |_, r| r["duration"] }
      next unless best

      out[run["index"]] = { duration: best["duration"], source: e.source, id: e.external_id,
                            date: e.started_at&.iso8601,
                            current: current?(e, source, external_id) && best["index"] == run["index"] }
    end
  end

  # Pistes nommées skiées : celles de la sortie (`new` : jamais skiée avant elle), et le
  # nombre de pistes différentes de la saison et de tout l'historique.
  def domain(source, external_id)
    current = entries.find { |e| current?(e, source, external_id) }
    return nil unless current

    known = []
    today = {}
    season = current.started_at && self.class.season_of(current.started_at)
    entries.reverse_each do |e| # de la plus ancienne à la plus récente
      earlier = e != current && e.started_at && current.started_at && e.started_at < current.started_at
      e.analysis["runs"].each do |run|
        run["pistes"].each do |p|
          next unless p["name"] || p["ref"]

          piste = known.find { |k| same_piste?(k[:piste], p) }
          known << (piste = { piste: p, earlier: false, seasons: Set.new }) unless piste
          piste[:earlier] ||= earlier
          piste[:seasons] << self.class.season_of(e.started_at) if e.started_at
          next unless e == current

          item = today[piste.object_id] ||= { piste: piste, runs: Set.new }
          item[:runs] << run["index"]
        end
      end
    end
    { today: today.values.map { |i| i[:piste][:piste].slice("name", "ref", "difficulty").merge("runs" => i[:runs].size, "new" => !i[:piste][:earlier]) },
      season: known.count { |k| k[:seasons].include?(season) }, all: known.size }
  end

  # Journée en cours : la plus récente des descentes `runs` déjà faite un autre jour au même
  # endroit, avec le meilleur temps sans pause d'avant `before`. nil sans référence.
  def reference_for(runs, before:)
    day = before.beginning_of_day
    past = entries.select { |e| e.started_at && e.started_at < day }.flat_map do |e|
      e.analysis["runs"].map { |run| [ e, run ] }
    end
    runs.reverse_each do |run|
      same = past.select { |_, other| !other["pausedSeconds"].positive? && self.class.same_run?(run, other) }
      next if same.empty?

      entry, best = same.min_by { |_, other| other["duration"] }
      return { run: run["index"], duration: run["duration"], paused: run["pausedSeconds"],
               best: best["duration"], date: entry.started_at.to_date.iso8601, count: same.size }
    end
    nil
  end

  private

  def same_piste?(a, b)
    a.values_at("name", "ref", "difficulty") == b.values_at("name", "ref", "difficulty") &&
      (!a["at"] || !b["at"] || Math.hypot(*SkiAnalysis.offset(a["at"], b["at"])) <= SAME_PISTE_M)
  end

  def current?(entry, source, external_id)
    entry.source == source && entry.external_id == external_id
  end

  def passes(run)
    entries.flat_map { |e| e.analysis["runs"].map { |r| [ e, r ] } }
           .select { |_, other| self.class.same_run?(run, other) }
  end

  def records_of(list)
    ref = ->(e) { { source: e.source, id: e.external_id, date: e.started_at.iso8601 } }
    day = list.group_by { |e| e.started_at.to_date }.values
              .map { |day_entries| [ day_entries.sum { |e| e.analysis["totals"]["drop"] }, day_entries.first ] }
              .max_by(&:first)
    run, run_entry = list.flat_map { |e| e.analysis["runs"].map { |r| [ r, e ] } }
                         .reject { |r, _| r["pausedSeconds"].positive? }
                         .max_by { |r, _| r["distance"] }
    fastest = list.max_by { |e| e.analysis["totals"]["maxSpeed"].to_f }
    speed = fastest && fastest.analysis["totals"]["maxSpeed"]
    { dayDrop: day && ref.call(day.last).merge(value: day.first),
      longestRun: run && ref.call(run_entry).merge(value: run["distance"]),
      maxSpeed: speed && ref.call(fastest).merge(value: speed) }
  end

  # Heure de départ de chaque descente, remontée et arrêt. Ajoutée à la lecture, hors du cache `ski_analysis` :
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
    analysis.merge(%w[runs lifts stops].to_h { |k| [ k, dated.call(analysis[k]) ] })
  end

  # Pour chaque descente de la sortie, les passages au même endroit (elle comprise).
  def history(analysis, source, external_id)
    analysis["runs"].each_with_object({}) do |run, out|
      same = passes(run)
      next if same.size < 2

      out[run["index"]] = same.first(MAX_HISTORY).map do |e, r|
        { source: e.source, id: e.external_id, date: e.started_at&.iso8601, index: r["index"],
          duration: r["duration"], pausedSeconds: r["pausedSeconds"], avgSpeed: r["avgSpeed"],
          maxSpeed: r["maxSpeed"],
          current: current?(e, source, external_id) && r["index"] == run["index"] }
      end
    end
  end
end
