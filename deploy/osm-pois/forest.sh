#!/usr/bin/env bash
#
# Masque des forêts OSM en tuiles PNG XYZ, pour le calcul soleil / ombre des
# itinéraires (app/javascript/sunExposure.ts). Appelé par sync.sh après les POI, sur
# les mêmes extraits Geofabrik : rien à télécharger de plus.
#
#   REGIONS        URLs des extraits (transmises par sync.sh)
#   PBF_DIR        extraits déjà téléchargés                  (défaut /data/pbf)
#   WORK_DIR       fichiers de travail                        (défaut /data/work)
#   FOREST_DIR     tuiles publiées, volume lu par rails       (défaut /forest)
#   FOREST_ZOOM    zoom des tuiles (13 ≈ 13 m par pixel en Suisse)
#   FOREST_PROCESSES  processus de gdal2tiles
#
# Pipeline : osmium tags-filter (landuse=forest, natural=wood) -> osmium export
# (polygones) -> forest_classes.py (classe de feuillage + projection Web Mercator)
# -> gdal_rasterize (GeoTIFF creux, aligné sur la grille des tuiles) -> gdal2tiles
# (tuiles vides exclues) -> bascule atomique du lien `current`.
#
# Valeur d'un pixel (canal gris) : 0 pas de forêt (transparent), 1 résineux,
# 2 feuillus, 3 mixte ou non renseigné. Une tuile absente = aucune forêt dedans ;
# Rails la sert en 204 (ForestTilesController).
#
# Refait seulement si un extrait, la liste des régions, le zoom ou ce pipeline ont
# changé (empreinte dans `current/.signature`).
#
set -uo pipefail

PBF_DIR=${PBF_DIR:-/data/pbf}
WORK_DIR=${WORK_DIR:-/data/work}
FOREST_DIR=${FOREST_DIR:-/forest}
FOREST_ZOOM=${FOREST_ZOOM:-13}
FOREST_PROCESSES=${FOREST_PROCESSES:-2}
REGIONS=${REGIONS:-}
REGIONS=${REGIONS//,/ }

# Version du pipeline : à incrémenter quand le rendu change (classes, filtres…).
PIPELINE_VERSION=1

FILTERS=("wr/landuse=forest" "wr/natural=wood")

log() { printf '[forest] %s\n' "$*"; }

# Résolution d'un pixel au zoom FOREST_ZOOM, en mètres Web Mercator. Avec -tap,
# gdal_rasterize aligne alors les pixels sur la grille des tuiles (l'origine
# -20037508.34 est un multiple exact de cette résolution).
resolution() {
  python3 -c "print(2 * 20037508.342789244 / (256 * 2 ** $FOREST_ZOOM))"
}

signature() {
  local url name src
  {
    echo "v$PIPELINE_VERSION z$FOREST_ZOOM"
    printf '%s\n' "${FILTERS[@]}"
    md5sum /forest_classes.py 2>/dev/null | cut -d' ' -f1
    for url in $REGIONS; do
      name=$(basename "$url")
      src="$PBF_DIR/$name"
      [ -f "$src" ] && echo "$name $(stat -c %Y "$src")"
    done
  } | md5sum | cut -d' ' -f1
}

main() {
  local sig current_sig work seq tif tiles build url name src n_ok=0 gdal2tiles res

  if [ -z "$REGIONS" ]; then
    log "aucune région — rien à faire"
    return 0
  fi

  mkdir -p "$FOREST_DIR"
  sig=$(signature)
  current_sig=$(cat "$FOREST_DIR/current/.signature" 2>/dev/null || true)
  if [ "$sig" = "$current_sig" ]; then
    log "masque à jour"
    return 0
  fi

  gdal2tiles=$(command -v gdal2tiles || command -v gdal2tiles.py || true)
  if [ -z "$gdal2tiles" ]; then
    log "ECHEC gdal2tiles introuvable"
    return 1
  fi

  work="$WORK_DIR/forest"
  rm -rf "$work"
  mkdir -p "$work"
  seq="$work/forest.geojsonl"
  tif="$work/forest.tif"
  : > "$seq"

  for url in $REGIONS; do
    name=$(basename "$url" .osm.pbf)
    src="$PBF_DIR/$name.osm.pbf"
    [ -f "$src" ] || continue
    log "  forêts de $name"
    if osmium tags-filter --overwrite -o "$work/$name.pbf" "$src" "${FILTERS[@]}" &&
       osmium export --overwrite -f geojsonseq --geometry-types=polygon \
         -o "$work/$name.geojsonseq" "$work/$name.pbf" &&
       python3 /forest_classes.py < "$work/$name.geojsonseq" >> "$seq"; then
      n_ok=$(( n_ok + 1 ))
    else
      log "  ECHEC $name"
    fi
    rm -f "$work/$name.pbf" "$work/$name.geojsonseq"
  done

  if [ "$n_ok" -eq 0 ] || [ ! -s "$seq" ]; then
    log "ECHEC aucune forêt extraite — tuiles existantes conservées"
    rm -rf "$work"
    return 1
  fi

  # Les régions frontalières se recouvrent : un même polygone brûlé deux fois donne
  # la même valeur, sans conséquence.
  res=$(resolution)
  log "  rasterisation (${res} m/pixel)"
  if ! GDAL_CACHEMAX=512 gdal_rasterize -q -a cls -a_nodata 0 -ot Byte \
         -a_srs EPSG:3857 -tr "$res" "$res" -tap \
         -of GTiff -co COMPRESS=DEFLATE -co TILED=YES -co BIGTIFF=YES -co SPARSE_OK=TRUE \
         "$seq" "$tif"; then
    log "ECHEC rasterisation — tuiles existantes conservées"
    rm -rf "$work"
    return 1
  fi
  rm -f "$seq"

  build="build-$(date +%s)"
  tiles="$FOREST_DIR/$build"
  log "  tuiles z$FOREST_ZOOM -> $tiles"
  if ! "$gdal2tiles" --xyz -z "$FOREST_ZOOM" -r near --exclude -w none \
         --processes="$FOREST_PROCESSES" -q "$tif" "$tiles"; then
    log "ECHEC découpage — tuiles existantes conservées"
    rm -rf "$work" "$tiles"
    return 1
  fi
  rm -rf "$work"
  printf '%s\n' "$sig" > "$tiles/.signature"

  # Bascule atomique : `current` est un lien relatif (il doit se résoudre aussi
  # depuis le conteneur rails, où le volume est monté ailleurs).
  ln -sfn "$build" "$FOREST_DIR/current.tmp"
  mv -T "$FOREST_DIR/current.tmp" "$FOREST_DIR/current"
  for old in "$FOREST_DIR"/build-*; do
    [ "$(basename "$old")" = "$build" ] || rm -rf "$old"
  done
  log "terminé — $(find "$tiles" -name '*.png' | wc -l) tuile(s)"
}

main
