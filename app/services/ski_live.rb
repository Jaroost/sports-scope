# Les chiffres de la journée de ski en cours, pour le tableau de bord de l'appli compagnon
# (mesures `ski_*` et composant `ski_pistes`). Le calcul est celui de l'analyse après coup
# (`SkiAnalysis`), sur la trace que la page de navigation envoie : rien n'est enregistré.
module SkiLive
  module_function

  MAX_POINTS = 50_000
  ROW_SIZE = 6 # [epoch, lat, lng, altitude, distance, vitesse]

  # Couleurs des pistes suisses, d'après la difficulté OSM ; le reste est hors piste.
  COLORS = {
    "novice" => "green", "easy" => "blue", "intermediate" => "red",
    "advanced" => "black", "expert" => "black", "extreme" => "black", "freeride" => "yellow"
  }.freeze

  def summary(points)
    data = LiveShare.streams_from(rows(points))
    analysis = data.empty? ? SkiAnalysis.empty_result : SkiAnalysis.compute(data)
    waits = analysis["lifts"].map { |lift| lift["wait"].to_i }

    {
      runs: analysis["totals"]["runs"],
      drop: analysis["totals"]["drop"],
      waitLast: waits.last,
      waitTotal: waits.sum,
      waitAvg: waits.empty? ? nil : (waits.sum.to_f / waits.size).round,
      pistes: pistes(analysis["runs"])
    }
  end

  # D− par couleur, "off" pour le hors-piste. Vide sans GPS ni catalogue de pistes.
  def pistes(runs)
    runs.each_with_object(Hash.new(0)) do |run, out|
      run["byDifficulty"].to_h.each { |difficulty, sum| out[COLORS.fetch(difficulty, "off")] += sum["drop"] }
    end.select { |_, drop| drop.positive? }
  end

  # Lignes exploitables, dans l'ordre du temps.
  def rows(points)
    Array(points).last(MAX_POINTS).filter_map do |point|
      next unless point.is_a?(Array) && point.size == ROW_SIZE

      row = point.map { |v| v.is_a?(Numeric) && v.to_f.finite? ? v : nil }
      next unless row[0]

      row[1] = row[2] = nil unless row[1]&.between?(-90, 90) && row[2]&.between?(-180, 180)
      row
    end.sort_by(&:first)
  end
end
