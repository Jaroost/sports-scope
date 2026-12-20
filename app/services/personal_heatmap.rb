# Carte de chaleur des sorties d'un compte : combien de sorties (du même sport) ont traversé
# chaque cellule de la grille fine (`TrackFingerprint`, ~60 m). Sert de surcouche au créateur
# pour tracer sur des routes qu'on aime déjà (pendant des « routes nouvelles »).
#
# Le comptage de TOUTES les cellules du compte coûte plusieurs secondes : il est mis en cache
# par compte, sport et `UserActivities.data_version` (qui change à chaque sortie ajoutée ou
# modifiée), puis chaque requête ne fait que filtrer l'emprise vue.
class PersonalHeatmap
  CACHE_VERSION = 'v1'
  # Au-delà, on agrège : une carte lisible n'a pas besoin de la maille de 60 m à l'échelle d'un pays.
  MAX_CELLS = 30_000
  STEPS = [ 1, 3, 8, 24 ].freeze

  def initialize(user, sport)
    @user = user
    @category = PerformanceRecords.sport_category(sport == 'hiking' ? 'hike' : 'ride')
  end

  # { step:, cells: [[lat_i, lng_i, n], …] } pour l'emprise. `lat_i`/`lng_i` sont des indices de
  # cellule d'agrégation de `step` cellules fines de côté (centre : (i + 0.5) × pas × step).
  def call(south, west, north, east)
    lat_min = (south / TrackFingerprint::LAT_STEP).floor
    lat_max = (north / TrackFingerprint::LAT_STEP).floor
    lng_min = (west / TrackFingerprint::LNG_STEP).floor
    lng_max = (east / TrackFingerprint::LNG_STEP).floor
    inside = counts.select { |lat, lng, _| lat.between?(lat_min, lat_max) && lng.between?(lng_min, lng_max) }

    STEPS.each do |step|
      cells = aggregate(inside, step)
      return { step: step, cells: cells } if cells.size <= MAX_CELLS || step == STEPS.last
    end
  end

  private

  def aggregate(rows, step)
    return rows if step == 1

    # Le plus fréquenté des cellules fines regroupées : « combien de fois par là », pas une somme
    # (une sortie qui traverse neuf cellules voisines ne vaut pas neuf passages).
    rows.each_with_object({}) do |(lat, lng, n), out|
      key = [ lat.div(step), lng.div(step) ]
      out[key] = n if n > (out[key] || 0)
    end.map { |(lat, lng), n| [ lat, lng, n ] }
  end

  # [[lat_i, lng_i, n], …] pour tout le compte.
  def counts
    key = [ 'personal_heatmap', CACHE_VERSION, @user.id, @category, UserActivities.data_version(@user.id) ].join('/')
    Rails.cache.fetch(key, expires_in: 12.hours) { count_cells }
  end

  def count_cells
    tally = Hash.new(0)
    [ StravaActivity, ImportedActivity ].each do |klass|
      scope = klass.where(user_id: @user.id).where.not(track_cells: {})
      scope = scope.where(ignored: false) if klass == StravaActivity
      scope.in_batches(of: 100) do |batch|
        batch.pluck(:activity_type, Arel.sql("track_cells -> 'cells'")).each do |type, cells|
          next unless PerformanceRecords.sport_category(type) == @category

          list = cells.is_a?(String) ? JSON.parse(cells) : Array(cells)
          list.uniq.each { |cell| tally[cell] += 1 }
        end
      end
    end
    tally.map do |cell, n|
      lat, lng = cell.split(':').map(&:to_i)
      [ lat, lng, n ]
    end
  end
end
