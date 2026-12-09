# Part d'un tracé PRÉVU qui passe par des routes jamais faites (générateur de boucles).
# Même grille et même tolérance que `ExploredDistance` (cellule ou voisine déjà
# traversée = connue), sport par sport.
class ExploredShare
  # Pas de rééchantillonnage : sous la taille d'une cellule (~60 m).
  STEP_M = 30

  def initialize(user, sport)
    @user = user
    @category = PerformanceRecords.sport_category(sport == 'hiking' ? 'hike' : 'ride')
  end

  # Une part (0..1) par tracé `[[lng, lat], …]`.
  def call(tracks)
    sampled = tracks.map { |t| cells_of(t) }
    visited = visited_cells(sampled.flatten.uniq)
    sampled.map do |cells|
      next 0.0 if cells.empty?

      fresh = cells.count do |key|
        lat, lng = key.split(':').map(&:to_i)
        [-1, 0, 1].product([-1, 0, 1]).none? { |a, b| visited.include?("#{lat + a}:#{lng + b}") }
      end
      (fresh.to_f / cells.size).round(3)
    end
  end

  private

  # Cellules à intervalle régulier le long du tracé (répétitions comprises : la part
  # est ainsi proportionnelle à la distance).
  def cells_of(track)
    track.each_cons(2).flat_map do |(lng1, lat1), (lng2, lat2)|
      dx = (lng2 - lng1) * 111_320 * Math.cos(lat1 * Math::PI / 180)
      dy = (lat2 - lat1) * 111_320
      steps = [(Math.hypot(dx, dy) / STEP_M).ceil, 1].max
      (0...steps).map do |i|
        f = i.to_f / steps
        TrackFingerprint.cell_key(lat1 + (lat2 - lat1) * f, lng1 + (lng2 - lng1) * f)
      end
    end
  end

  # Cellules des sorties passées, limitées aux sorties qui touchent la même zone
  # grossière (index GIN sur `track_cells -> 'coarse'`).
  def visited_cells(cells)
    coarse = cells.map { |k| TrackFingerprint.coarsen(k) }.uniq
    return Set.new if coarse.empty?

    [StravaActivity, ImportedActivity].each_with_object(Set.new) do |klass, out|
      scope = klass.where(user_id: @user.id)
                   .where("track_cells -> 'coarse' ?| array[:coarse]", coarse: coarse)
      scope.in_batches(of: 50) do |batch|
        batch.pluck(:activity_type, Arel.sql("track_cells -> 'cells'")).each do |type, own|
          next unless PerformanceRecords.sport_category(type) == @category

          out.merge(own.is_a?(String) ? JSON.parse(own) : Array(own))
        end
      end
    end
  end
end
