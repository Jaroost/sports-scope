# Part d'un tracé PRÉVU qui passe par des routes jamais faites (générateur de boucles).
# Même grille et même tolérance que `ExploredDistance` (cellule ou voisine déjà
# traversée = connue), sport par sport.
class ExploredShare
  # Côté d'un bloc de la carte d'exploration, en cellules fines (~600 m).
  BLOCK = 10

  # Pas de rééchantillonnage : sous la taille d'une cellule (~60 m).
  STEP_M = 30

  def initialize(user, sport)
    @user = user
    @category = PerformanceRecords.sport_category(sport == 'hiking' ? 'hike' : 'ride')
  end

  # Une part (0..1) par tracé `[[lng, lat], …]`.
  def call(tracks)
    sampled = tracks.map { |t| cells_of(t) }
    visited = visited_cells(sampled.flatten.uniq.map { |k| TrackFingerprint.coarsen(k) }.uniq)
    sampled.map do |cells|
      next 0.0 if cells.empty?

      fresh = cells.count do |key|
        lat, lng = key.split(':').map(&:to_i)
        [-1, 0, 1].product([-1, 0, 1]).none? { |a, b| visited.include?("#{lat + a}:#{lng + b}") }
      end
      (fresh.to_f / cells.size).round(3)
    end
  end

  # Un drapeau par arête d'un tracé `[[lng, lat], …]` : 1 si elle passe majoritairement
  # par des routes jamais faites (mêmes règles que `call`), 0 sinon.
  def edge_flags(track)
    return [] if track.length < 2

    per_edge = track.each_cons(2).map { |a, b| cells_of([a, b]) }
    visited = visited_cells(per_edge.flatten.uniq.map { |k| TrackFingerprint.coarsen(k) }.uniq)
    per_edge.map do |cells|
      fresh = cells.count do |key|
        lat, lng = key.split(':').map(&:to_i)
        [-1, 0, 1].product([-1, 0, 1]).none? { |a, b| visited.include?("#{lat + a}:#{lng + b}") }
      end
      fresh * 2 >= cells.size ? 1 : 0
    end
  end

  # Carte grossière du déjà-fait autour d'un point, pour orienter les boucles :
  # `[[i, j, n]]` — bloc (i, j) de BLOCK cellules de côté, n cellules déjà traversées.
  def blocks(lat, lng, radius_m)
    dlat = radius_m / 111_320.0
    dlng = dlat / Math.cos(lat * Math::PI / 180)
    lats = steps(lat - dlat, lat + dlat, TrackFingerprint::COARSE_LAT_STEP)
    lngs = steps(lng - dlng, lng + dlng, TrackFingerprint::COARSE_LNG_STEP)
    coarse = lats.product(lngs).map { |a, b| "#{a}:#{b}" }

    visited_cells(coarse).each_with_object(Hash.new(0)) do |key, out|
      i, j = key.split(':').map(&:to_i)
      out[[i.div(BLOCK), j.div(BLOCK)]] += 1
    end.map { |(i, j), n| [i, j, n] }
  end

  private

  def steps(from, to, step)
    ((from / step).floor..(to / step).floor).to_a
  end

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
  def visited_cells(coarse)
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
