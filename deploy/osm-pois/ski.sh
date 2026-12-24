#!/usr/bin/env bash
#
# Réseaux de pistes pour le suivi dans le créateur, dans la table `ski_segments` de la base
# des POI (lue par SkiSegment), une valeur de `kind` par sport :
#
#   ski        itinéraires à skis de swisstopo (ch.swisstopo-karto.skitouren)
#   snowshoe   itinéraires en raquettes de swisstopo (ch.swisstopo-karto.schneeschuhrouten)
#   nordic     pistes de ski de fond d'OpenStreetMap (piste:type=nordic), sur les extraits de sync.sh
#
# dans la table `ski_ways`, les pistes de descente et les remontées (analyse des sorties de ski),
# et, dans la table `road_closures`, les fermetures saisonnières des voies OSM (cf. closures_network).
#
# Chaque `kind` est rechargé séparément : l'échec de l'un laisse intact ce qui est déjà en base
# pour lui, et pour les autres.
#
#   OSM_POI_DATABASE  base de destination  (défaut osm_pois_development)
#   DATA_DIR          fichiers             (défaut /data)
#   REGIONS, PBF_DIR  extraits OSM (fournis par sync.sh ; sans eux, pas de ski de fond)
#
set -uo pipefail

DATA_DIR=${DATA_DIR:-/data}
DB=${OSM_POI_DATABASE:-osm_pois_development}
DIR="$DATA_DIR/ski"
PBF_DIR=${PBF_DIR:-$DATA_DIR/pbf}
REGIONS=${REGIONS:-}
failed=0

# Suivi depuis la page d'administration. Lancé seul, il met seulement les étapes à jour.
. /sync_status.sh
ss_init poi-sync

log() { printf '[ski] %s\n' "$*"; }

mkdir -p "$DIR"

# Prépare la table (et migre celle d'avant la colonne `kind`).
psql -q -v ON_ERROR_STOP=1 -d "$DB" <<-SQL || exit 1
	CREATE TABLE IF NOT EXISTS ski_segments (
	  min_lat   double precision NOT NULL,
	  max_lat   double precision NOT NULL,
	  min_lng   double precision NOT NULL,
	  max_lng   double precision NOT NULL,
	  direction integer NOT NULL,
	  coords    text NOT NULL,
	  kind      text NOT NULL DEFAULT 'ski'
	);
	ALTER TABLE ski_segments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'ski';
	DROP INDEX IF EXISTS ski_segments_bbox_idx;
	CREATE INDEX IF NOT EXISTS ski_segments_kind_bbox_idx ON ski_segments (kind, min_lat);
SQL

# Remplace les lignes de $1 par le CSV $2, atomiquement.
load_kind() {
  local kind=$1 csv=$2
  [ -s "$csv" ] || { log "ECHEC $kind : réseau vide — lignes existantes conservées"; return 1; }
  psql -q -v ON_ERROR_STOP=1 -d "$DB" <<-SQL || return 1
	BEGIN;
	DELETE FROM ski_segments WHERE kind = '$kind';
	\\copy ski_segments (min_lat, max_lat, min_lng, max_lng, direction, coords, kind) FROM '$csv' WITH (FORMAT csv)
	COMMIT;
SQL
  log "$kind : $(wc -l < "$csv") tronçons chargés dans $DB"
}

# Réseau swisstopo : $1 kind, $2 URL, $3 fichier .gpkg dans l'archive, $4 filtre de discipline.
swisstopo_network() {
  local kind=$1 url=$2 member=$3 discipline=$4
  local zip="$DIR/$kind.gpkg.zip" gpkg="$DIR/$kind.gpkg" seq="$DIR/$kind.geojsonseq" csv="$DIR/$kind.csv"

  if curl -fsSL --max-time 900 --retry 3 --remote-time -z "$zip" -o "$zip.part" "$url"; then
    if [ -s "$zip.part" ]; then mv -f "$zip.part" "$zip"; else rm -f "$zip.part"; fi
  else
    rm -f "$zip.part"; log "ECHEC téléchargement $kind"; return 1
  fi
  python3 -c 'import sys, zipfile; open(sys.argv[3], "wb").write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))' \
    "$zip" "$member" "$gpkg" || { log "ECHEC archive $kind"; return 1; }
  rm -f "$seq"
  # -skipfailures : le fichier porte au moins un tronçon aux coordonnées invalides.
  ogr2ogr -skipfailures -f GeoJSONSeq -t_srs EPSG:4326 "$seq" "$gpkg" || { log "ECHEC conversion $kind"; return 1; }
  python3 /ski_segments.py --kind "$kind" ${discipline:+--discipline-contains "$discipline"} < "$seq" > "$csv" || return 1
  load_kind "$kind" "$csv"
  local rc=$?
  rm -f "$gpkg" "$seq" "$csv"
  return $rc
}

# Pistes de fond OSM, extrait par extrait.
nordic_network() {
  local csv="$DIR/nordic.csv" url name src part n=0
  : > "$csv"
  for url in ${REGIONS//,/ }; do
    name=$(basename "$url" .osm.pbf)
    src="$PBF_DIR/$name.osm.pbf"
    [ -f "$src" ] || continue
    part="$DIR/$name.nordic"
    if osmium tags-filter --overwrite -o "$part.pbf" "$src" w/piste:type=nordic \
       && osmium export --overwrite -f geojsonseq --geometry-types=linestring -o "$part.geojsonseq" "$part.pbf" \
       && python3 /ski_segments.py --kind nordic < "$part.geojsonseq" >> "$csv"; then
      n=$(( n + 1 ))
    else
      log "ECHEC pistes de fond $name"; failed=1
    fi
    rm -f "$part.pbf" "$part.geojsonseq"
  done
  [ "$n" -gt 0 ] || { log "ECHEC nordic : aucun extrait exploitable"; rm -f "$csv"; return 1; }
  # Un tronçon à cheval sur deux extraits frontaliers est présent deux fois.
  sort -u "$csv" -o "$csv"
  load_kind nordic "$csv"
  local rc=$?
  rm -f "$csv"
  return $rc
}

# Fermetures saisonnières des voies OSM (access:conditional = no @ (Nov-May), seasonal…), dans la
# table `road_closures` : le créateur les compare à la date de départ. Extrait par extrait.
closures_network() {
  local csv="$DIR/closures.csv" url name src part n=0
  : > "$csv"
  psql -q -v ON_ERROR_STOP=1 -d "$DB" <<-SQL || return 1
	CREATE TABLE IF NOT EXISTS road_closures (
	  min_lat double precision NOT NULL,
	  max_lat double precision NOT NULL,
	  min_lng double precision NOT NULL,
	  max_lng double precision NOT NULL,
	  mode    text NOT NULL,
	  from_month integer NOT NULL,
	  from_day   integer NOT NULL,
	  to_month   integer NOT NULL,
	  to_day     integer NOT NULL,
	  approx     integer NOT NULL DEFAULT 0,
	  highway    text NOT NULL,
	  name       text,
	  coords     text NOT NULL
	);
	CREATE INDEX IF NOT EXISTS road_closures_bbox_idx ON road_closures (min_lat);
SQL
  for url in ${REGIONS//,/ }; do
    name=$(basename "$url" .osm.pbf)
    src="$PBF_DIR/$name.osm.pbf"
    [ -f "$src" ] || continue
    part="$DIR/$name.closures"
    if osmium tags-filter --overwrite -o "$part.pbf" "$src" \
         w/access:conditional w/vehicle:conditional w/bicycle:conditional w/foot:conditional \
         w/motor_vehicle:conditional w/seasonal=summer w/seasonal=winter \
       && osmium export --overwrite -f geojsonseq --geometry-types=linestring -o "$part.geojsonseq" "$part.pbf" \
       && python3 /closures_segments.py < "$part.geojsonseq" >> "$csv"; then
      n=$(( n + 1 ))
    else
      log "ECHEC fermetures $name"; failed=1
    fi
    rm -f "$part.pbf" "$part.geojsonseq"
  done
  [ "$n" -gt 0 ] || { log "ECHEC closures : aucun extrait exploitable"; rm -f "$csv"; return 1; }
  # Une voie à cheval sur deux extraits frontaliers est présente deux fois.
  sort -u "$csv" -o "$csv"
  psql -q -v ON_ERROR_STOP=1 -d "$DB" <<-SQL || { rm -f "$csv"; return 1; }
	BEGIN;
	DELETE FROM road_closures;
	\\copy road_closures (min_lat, max_lat, min_lng, max_lng, mode, from_month, from_day, to_month, to_day, approx, highway, name, coords) FROM '$csv' WITH (FORMAT csv)
	COMMIT;
SQL
  log "closures : $(wc -l < "$csv") fermetures chargées dans $DB"
  rm -f "$csv"
}

# Pistes de descente et remontées mécaniques (table `ski_ways`, lue par SkiWay).
pistes_network() {
  local csv="$DIR/pistes.csv" url name src part n=0
  : > "$csv"
  psql -q -v ON_ERROR_STOP=1 -d "$DB" <<-SQL || return 1
	CREATE TABLE IF NOT EXISTS ski_ways (
	  min_lat  double precision NOT NULL,
	  max_lat  double precision NOT NULL,
	  min_lng  double precision NOT NULL,
	  max_lng  double precision NOT NULL,
	  category text NOT NULL,
	  kind     text,
	  name     text,
	  ref      text,
	  coords   text NOT NULL
	);
	CREATE INDEX IF NOT EXISTS ski_ways_bbox_idx ON ski_ways (min_lat);
SQL
  for url in ${REGIONS//,/ }; do
    name=$(basename "$url" .osm.pbf)
    src="$PBF_DIR/$name.osm.pbf"
    [ -f "$src" ] || continue
    part="$DIR/$name.pistes"
    if osmium tags-filter --overwrite -o "$part.pbf" "$src" w/piste:type=downhill w/aerialway w/railway=funicular \
       && osmium export --overwrite -f geojsonseq --geometry-types=linestring -o "$part.geojsonseq" "$part.pbf" \
       && python3 /ski_ways.py < "$part.geojsonseq" >> "$csv"; then
      n=$(( n + 1 ))
    else
      log "ECHEC pistes $name"; failed=1
    fi
    rm -f "$part.pbf" "$part.geojsonseq"
  done
  [ "$n" -gt 0 ] && [ -s "$csv" ] || { log "ECHEC pistes : aucune donnée — lignes existantes conservées"; rm -f "$csv"; return 1; }
  # Une voie à cheval sur deux extraits frontaliers est présente deux fois.
  sort -u "$csv" -o "$csv"
  psql -q -v ON_ERROR_STOP=1 -d "$DB" <<-SQL || { rm -f "$csv"; return 1; }
	BEGIN;
	DELETE FROM ski_ways;
	\\copy ski_ways (min_lat, max_lat, min_lng, max_lng, category, kind, name, ref, coords) FROM '$csv' WITH (FORMAT csv)
	COMMIT;
SQL
  log "pistes : $(wc -l < "$csv") pistes et remontées chargées dans $DB"
  rm -f "$csv"
}

# Exécute « $2… » en le reportant comme étape $1 de la page d'administration.
tracked() {
  local step=$1; shift
  ss_step "$step" running
  if "$@"; then ss_step "$step" ok; else ss_step "$step" failed "voir les journaux"; failed=1; fi
}

# Du plus rapide au plus lent : raquettes (~5 Mo), skis, puis les pistes de fond OSM, qui
# parcourent chaque extrait entier.
tracked snowshoe swisstopo_network snowshoe https://data.geo.admin.ch/ch.swisstopo-karto.schneeschuhrouten/schneeschuhrouten/schneeschuhrouten_2056.gpkg.zip \
  snowshoe_network_2056.gpkg ""
tracked ski swisstopo_network ski https://data.geo.admin.ch/ch.swisstopo-karto.skitouren/skitouren/skitouren_2056.gpkg.zip \
  ski_network_2056.gpkg ski
if [ -n "$REGIONS" ]; then tracked nordic nordic_network; else ss_step nordic skipped "aucun extrait"; fi
if [ -n "$REGIONS" ]; then tracked pistes pistes_network; else ss_step pistes skipped "aucun extrait"; fi
if [ -n "$REGIONS" ]; then tracked closures closures_network; else ss_step closures skipped "aucun extrait"; fi

exit "$failed"
