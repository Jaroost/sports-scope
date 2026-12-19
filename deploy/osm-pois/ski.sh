#!/usr/bin/env bash
#
# Réseau des itinéraires à skis de swisstopo (ch.swisstopo-karto.skitouren) dans la table
# `ski_segments` de la base des POI, lue par SkiSegment pour le suivi dans le créateur.
#
#   OSM_POI_DATABASE  base de destination  (défaut osm_pois_development)
#   DATA_DIR          fichiers             (défaut /data)
#
set -euo pipefail

DATA_DIR=${DATA_DIR:-/data}
DB=${OSM_POI_DATABASE:-osm_pois_development}
DIR="$DATA_DIR/ski"
URL=https://data.geo.admin.ch/ch.swisstopo-karto.skitouren/skitouren/skitouren_2056.gpkg.zip
ZIP="$DIR/skitouren.gpkg.zip"

log() { printf '[ski] %s\n' "$*"; }

mkdir -p "$DIR"
curl -fsSL --max-time 900 --retry 3 --remote-time -z "$ZIP" -o "$ZIP.part" "$URL"
if [ -s "$ZIP.part" ]; then mv -f "$ZIP.part" "$ZIP"; else rm -f "$ZIP.part"; fi

python3 -c 'import sys, zipfile; open(sys.argv[2], "wb").write(zipfile.ZipFile(sys.argv[1]).read("ski_network_2056.gpkg"))' \
  "$ZIP" "$DIR/network.gpkg"
rm -f "$DIR/network.geojsonseq"
# -skipfailures : le fichier porte au moins un tronçon aux coordonnées invalides.
ogr2ogr -skipfailures -f GeoJSONSeq -t_srs EPSG:4326 "$DIR/network.geojsonseq" "$DIR/network.gpkg"
python3 /ski_segments.py < "$DIR/network.geojsonseq" > "$DIR/segments.csv"
[ -s "$DIR/segments.csv" ] || { log "ECHEC réseau vide — table existante conservée"; exit 1; }

psql -v ON_ERROR_STOP=1 -d "$DB" <<-SQL
	DROP TABLE IF EXISTS ski_segments_new;
	CREATE TABLE ski_segments_new (
	  min_lat   double precision NOT NULL,
	  max_lat   double precision NOT NULL,
	  min_lng   double precision NOT NULL,
	  max_lng   double precision NOT NULL,
	  direction integer NOT NULL,
	  coords    text NOT NULL
	);
	\\copy ski_segments_new FROM '$DIR/segments.csv' WITH (FORMAT csv)
	CREATE INDEX ski_segments_new_bbox_idx ON ski_segments_new (min_lat, max_lat);

	BEGIN;
	DROP TABLE IF EXISTS ski_segments;
	ALTER TABLE ski_segments_new RENAME TO ski_segments;
	ALTER INDEX ski_segments_new_bbox_idx RENAME TO ski_segments_bbox_idx;
	COMMIT;
SQL

log "$(wc -l < "$DIR/segments.csv") tronçons chargés dans $DB"
rm -f "$DIR/network.gpkg" "$DIR/network.geojsonseq" "$DIR/segments.csv"
