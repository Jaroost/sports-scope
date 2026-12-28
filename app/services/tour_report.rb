# Analyse d'une sortie à ski de randonnée et sa place dans l'historique : bilan par saison et
# efficacité à la montée sortie après sortie. Même principe que `SkiReport` : les analyses
# manquantes sont calculées à la lecture puis gardées (`tour_analysis`).
class TourReport
  MIN_CLIMB_M = 200   # en deçà, l'efficacité d'une sortie ne se compare pas
  MAX_OUTINGS = 20

  Entry = Struct.new(:source, :external_id, :name, :started_at, :analysis)

  def initialize(user)
    @user = user
  end

  # `update_column` : ni `updated_at` ni callbacks (voir `SkiReport.analysis_for`).
  def self.analysis_for(record)
    return nil unless TourAnalysis.tour?(record.activity_type)

    stored = record.tour_analysis
    return stored if fresh?(stored)
    return nil if record.streams.blank?

    TourAnalysis.compute(record.effective_streams).tap { |a| record.update_column(:tour_analysis, a) }
  end

  # Calculée sans le catalogue des pistes : à refaire dès qu'il est là.
  def self.fresh?(analysis)
    !!analysis && analysis["version"] == TourAnalysis::VERSION && (analysis["catalog"] || !SkiReport.catalog?)
  end

  def for(record, source)
    analysis = self.class.analysis_for(record)
    return nil unless analysis

    external_id = (source == "strava" ? record.strava_id : record.id).to_s
    { analysis: analysis, startedAt: record.started_at&.iso8601,
      season: record.started_at && SkiReport.season_of(record.started_at),
      seasons: seasons, outings: outings(source, external_id),
      history: history(analysis, source, external_id), missing: @missing }
  end

  private

  def entries
    @entries ||= begin
      @missing = 0
      [ [ "strava", @user.strava_activities.where(ignored: false), :strava_id ],
        [ "imported", @user.imported_activities, :id ] ].flat_map do |source, scope, key|
        rows = scope.where("activity_type ~* ?", TourAnalysis::SPORTS.source)
                    .pluck(:id, key, :name, :started_at, :tour_analysis)
        rows.filter_map do |id, external_id, name, started_at, analysis|
          analysis = self.class.analysis_for(scope.klass.find(id)) unless self.class.fresh?(analysis)
          next (@missing += 1) && nil unless analysis

          Entry.new(source, external_id.to_s, name, started_at, analysis)
        end
      end.sort_by { |e| e.started_at || Time.at(0) }.reverse
    end
  end

  # Pour chaque descente de la sortie, les passages au même endroit (elle comprise).
  def history(analysis, source, external_id)
    descents = ->(a) { a["legs"].select { |l| l["dir"] == "down" } }
    all = entries.flat_map { |e| descents.call(e.analysis).map { |l| [ e, l ] } }
    descents.call(analysis).each_with_object({}) do |run, out|
      same = all.select { |_, other| SkiReport.same_run?(run, other) }
      next if same.size < 2

      out[run["index"]] = same.first(SkiReport::MAX_HISTORY).map do |e, l|
        { source: e.source, id: e.external_id, date: e.started_at&.iso8601, index: l["index"],
          duration: l["duration"], pausedSeconds: l["pausedSeconds"], avgSpeed: l["avgSpeed"],
          maxSpeed: l["maxSpeed"],
          current: e.source == source && e.external_id == external_id && l["index"] == run["index"] }
      end
    end
  end

  def seasons
    entries.select(&:started_at).group_by { |e| SkiReport.season_of(e.started_at) }.map do |season, list|
      totals = list.map { |e| e.analysis["totals"] }
      climbs = list.flat_map { |e| e.analysis["legs"].select { |l| l["dir"] == "up" } }
      with_hr = climbs.select { |l| l["beats"] }
      {
        season: season,
        days: list.map { |e| e.started_at.to_date }.uniq.size,
        gain: totals.sum { |t| t["gain"] },
        biggest: climbs.map { |l| l["gain"] }.max,
        vam: TourAnalysis.rate(climbs.sum { |l| l["gain"] }, climbs.sum { |l| l["moving"] }),
        efficiency: efficiency(with_hr.sum { |l| l["gain"] }, with_hr.sum { |l| l["beats"] })
      }
    end.sort_by { |h| h[:season] }.reverse
  end

  # Les dernières sorties comparables, la plus récente d'abord ; la sortie lue y figure toujours.
  def outings(source, external_id)
    current = ->(e) { e.source == source && e.external_id == external_id }
    list = entries.select { |e| e.analysis["totals"]["gain"] >= MIN_CLIMB_M }
    recent = list.first(MAX_OUTINGS)
    mine = list.find(&current)
    recent << mine if mine && !recent.include?(mine)
    recent.map do |e|
      t = e.analysis["totals"]
      { source: e.source, id: e.external_id, date: e.started_at&.iso8601, name: e.name,
        gain: t["gain"], vam: t["vam"], avgHr: t["avgHr"],
        efficiency: efficiency(t["hrGain"], t["beats"]), current: current.call(e) }
    end
  end

  # Mètres de dénivelé pour 1000 battements de cœur.
  def efficiency(gain, beats)
    beats.to_i.positive? ? (gain * 1000.0 / beats).round(1) : nil
  end
end
