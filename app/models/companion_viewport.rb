# La place que le tableau de bord de l'application a réellement pour sa grille.
#
# Ce que l'éditeur compose se décrit en lignes et en colonnes ; ce qui décide de
# ce qu'un composant peut y dessiner, ce sont des pixels. Sans cette mesure, le
# site suppose un téléphone de référence — un avertissement plausible, pas vrai.
#
# **C'est la grille et non l'écran.** L'appli mesure le rectangle que reçoit
# vraiment une page de grille (`DashboardPage._grid`), barre système, en-tête et
# bandeau du bas déjà retirés. Renvoyer la taille de l'écran obligerait à
# recalculer ici une soustraction qui vit là-bas, et qui dériverait au premier
# changement de mise en page du dépôt voisin.
#
# En pixels **logiques** : ce sont ceux des seuils de `BlockMetrics`, et les
# seuls qui veulent dire quelque chose — le même téléphone en 1080 physiques
# dessine la même chose qu'en 2160 sur un écran deux fois plus dense.
module CompanionViewport
  # Les bornes du plausible. Elles ne cherchent pas à deviner un modèle de
  # téléphone : elles écartent ce qui ne peut pas être une mesure — un zéro d'une
  # mise en page pas encore posée, une valeur farfelue d'un appelant qui n'est
  # pas l'appli. En dehors, on garde ce qu'on avait plutôt que d'écrire n'importe
  # quoi.
  MIN = 120
  MAX = 4000

  # `"328x598"` → `{ "width" => 328, "height" => 598 }`, `nil` sinon.
  #
  # Une seule chaîne et non deux paramètres : c'est une mesure indivisible, et
  # une largeur arrivée sans sa hauteur ne veut rien dire.
  def self.parse(raw)
    match = /\A(\d{2,4})x(\d{2,4})\z/.match(raw.to_s)
    return nil unless match

    width = match[1].to_i
    height = match[2].to_i
    return nil unless width.between?(MIN, MAX) && height.between?(MIN, MAX)

    { "width" => width, "height" => height }
  end

  # La mesure rangée dans son sens, **reconnu à sa forme** (plus large que haute :
  # paysage) et non au nom sous lequel elle arrive : une appli qui ne distingue
  # pas les deux envoie la grille couchée comme la grille tout court, et
  # l'éditeur dessinait alors le portrait aux proportions du paysage. `stored`
  # est reclassé au passage, ce qui répare une valeur déjà écrite ainsi.
  #
  # Rend `{ "width", "height", "landscape" => { … } }`, chaque sens absent tant
  # qu'il n'a pas été mesuré, ou `nil` si rien ne l'a été.
  def self.merge(stored, *sizes)
    stored = stored.to_h
    known = [ stored.slice("width", "height"), stored["landscape"], *sizes ]

    known.compact.reject(&:empty?).each_with_object({}) do |size, result|
      if size["width"] > size["height"]
        result["landscape"] = size
      else
        result.merge!(size)
      end
    end.presence
  end

  # Le téléphone ordinaire dont le site se contente tant qu'aucun n'a parlé :
  # 360 × 800 px logiques, moins la barre système, le bandeau du bas, l'en-tête
  # de page et les marges. **Recopié dans `companionSettings.ts`** (`PHONE_GRID`),
  # qui en a besoin avant même de recevoir les props.
  DEFAULT = { "width" => 328, "height" => 598 }.freeze

  # Le même téléphone couché : large et surtout très bas. Estimation, remplacée
  # par la mesure dès que l'appli a posé une grille en paysage. Recopiée dans
  # `companionSettings.ts` (`PHONE_GRID_LANDSCAPE`).
  LANDSCAPE_DEFAULT = { "width" => 834, "height" => 251 }.freeze
end
