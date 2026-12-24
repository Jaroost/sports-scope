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
COPY sync_status.sh /sync_status.sh
COPY ski.sh /ski.sh
COPY ski_segments.py /ski_segments.py
COPY ski_ways.py /ski_ways.py
COPY closures_segments.py /closures_segments.py
RUN chmod +x /sync.sh /extract.py /forest.sh /forest_classes.py /ski.sh /ski_segments.py /ski_ways.py /closures_segments.py /sync_status.sh && mkdir -p /data /forest

ENV OSM_POI_SYNC_INTERVAL=604800

# Démon : synchro au démarrage, puis toutes les OSM_POI_SYNC_INTERVAL s ou à la demande du
# site (page Administration, cf. sync_status.sh).
CMD ["/bin/bash", "-c", ". /sync_status.sh; sync_daemon poi-sync \"$OSM_POI_SYNC_INTERVAL\" /sync.sh"]
