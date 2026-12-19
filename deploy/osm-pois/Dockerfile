# POI auto-hébergés — image du service de synchronisation (remplace overpass-api.de).
#
# Ne contient que l'outillage : les extraits OSM et la base sont dans le volume et
# dans PostgreSQL, jamais dans l'image (voir sync.sh).
#
#   osmium-tool      filtrage des .osm.pbf + export GeoJSON
#   postgresql-client psql / createdb
#   python3          transformation GeoJSON -> CSV (extract.py, stdlib uniquement)
#   gdal-bin + python3-gdal  masque des forêts : gdal_rasterize + gdal2tiles (forest.sh)

FROM debian:bookworm-slim

RUN apt-get update -qq && \
    apt-get install --no-install-recommends -y \
      osmium-tool postgresql-client python3 curl ca-certificates \
      gdal-bin python3-gdal && \
    rm -rf /var/lib/apt/lists/*

COPY sync.sh /sync.sh
COPY extract.py /extract.py
COPY forest.sh /forest.sh
COPY forest_classes.py /forest_classes.py
COPY ski.sh /ski.sh
COPY ski_segments.py /ski_segments.py
RUN chmod +x /sync.sh /extract.py /forest.sh /forest_classes.py /ski.sh /ski_segments.py && mkdir -p /data /forest

ENV OSM_POI_SYNC_INTERVAL=604800

CMD ["/bin/bash", "-c", "while true; do /sync.sh; sleep \"$OSM_POI_SYNC_INTERVAL\"; done"]
