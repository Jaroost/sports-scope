require "test_helper"

# Carte de chaleur des sorties : le comptage par cellule coûte cher et est mis en cache ; ce
# qu'on vérifie ici est ce que chaque requête en fait — filtrer l'emprise et agréger quand
# elle est trop large pour la maille de 60 m.
class PersonalHeatmapTest < ActiveSupport::TestCase
  # Remplace le comptage (qui lit les activités) par une grille connue : 200 × 200 cellules.
  class Fixed < PersonalHeatmap
    LAT0 = 85_000
    LNG0 = 5_900

    private

    def counts
      (0...200).flat_map { |i| (0...200).map { |j| [ LAT0 + i, LNG0 + j, 1 + ((i + j) % 5) ] } }
    end
  end

  def heatmap
    Fixed.new(User.new(id: 1), "cycling")
  end

  def origin
    [ Fixed::LAT0 * TrackFingerprint::LAT_STEP, Fixed::LNG0 * TrackFingerprint::LNG_STEP ]
  end

  test "ne rend que les cellules de l'emprise, à la maille fine" do
    lat, lng = origin
    result = heatmap.call(lat, lng, lat + 0.05, lng + 0.05)

    assert_equal 1, result[:step]
    assert result[:cells].all? { |la, ln, _| la.between?(Fixed::LAT0, Fixed::LAT0 + 93) && ln.between?(Fixed::LNG0, Fixed::LNG0 + 63) }
    assert_operator result[:cells].size, :>, 1_000
  end

  test "agrège quand l'emprise est trop large, en gardant le plus fréquenté" do
    lat, lng = origin
    result = heatmap.call(lat - 1, lng - 1, lat + 1, lng + 1)

    assert_operator result[:step], :>, 1
    assert_operator result[:cells].size, :<=, PersonalHeatmap::MAX_CELLS
    assert result[:cells].all? { |_, _, n| n.between?(1, 5) }
  end

  test "une emprise sans sortie est vide" do
    result = heatmap.call(10.0, 10.0, 10.1, 10.1)

    assert_empty result[:cells]
  end
end
