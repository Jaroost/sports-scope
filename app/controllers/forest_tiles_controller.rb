# Tuiles du masque des forêts OSM, produites par poi-sync (deploy/osm-pois/forest.sh)
# dans le volume `forest_tiles`, et lues par le calcul soleil / ombre des itinéraires
# (app/javascript/sunExposure.ts).
#
# Servies par Rails plutôt que par un service de plus : comme l'APK compagnon, ce
# sont des fichiers d'un volume, et `public/` les figerait un an
# (`config.public_file_server.headers`) alors qu'ils changent à chaque resynchro.
#
# Codes :
# - 200 : la tuile (PNG gris + alpha ; gris 1 résineux, 2 feuillus, 3 mixte) ;
# - 204 : masque disponible, mais aucune forêt dans cette tuile (gdal2tiles n'écrit
#   pas les tuiles vides) — le front la lit comme « pas de forêt » ;
# - 404 : aucun masque publié (premier import pas encore fait) — le front ignore
#   alors les forêts et le dit.
#
# Public et sans session : ce sont des données OSM, et la réponse est mise en cache
# public (même raisonnement que CompanionController#version).
class ForestTilesController < ApplicationController
  before_action :skip_session

  def show
    root = self.class.root
    return head :not_found unless root.directory?

    expires_in 1.day, public: true
    # `y` arrive avec son extension (contrainte de route `\d+\.png`, `format: false`).
    path = root.join(params[:z].to_s, params[:x].to_s, params[:y].to_s)
    return head :no_content unless path.file?

    send_file path, type: "image/png", disposition: "inline"
  end

  # Dossier publié (lien `current` posé par forest.sh à chaque bascule).
  def self.root
    Pathname.new(ENV.fetch("FOREST_TILES_DIR") { Rails.root.join("storage/forest").to_s }).join("current")
  end

  private

  def skip_session
    request.session_options[:skip] = true
  end
end
