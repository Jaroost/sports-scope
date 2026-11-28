#!/usr/bin/env python3
"""Forêts OSM (GeoJSONSeq d'osmium export) -> polygones prêts à rasteriser.

Lit sur stdin les polygones `landuse=forest` / `natural=wood` exportés par osmium,
écrit sur stdout un GeoJSONSeq (une Feature par ligne, sans RS) dont :

- la seule propriété est `cls`, la valeur brûlée dans le masque par gdal_rasterize :
    1 = résineux (leaf_type=needleleaved)
    2 = feuillus (leaf_type=broadleaved)
    3 = mixte ou non renseigné
  0 est réservé au « pas de forêt » (nodata) ;
- les coordonnées sont déjà projetées en Web Mercator (EPSG:3857), la grille des
  tuiles : gdal_rasterize ne reprojette pas les vecteurs, et passer par ogr2ogr
  coûterait une passe complète de plus sur des centaines de Mo.

Stdlib uniquement, comme extract.py.
"""
import json
import math
import sys

R = 6378137.0
MAX_LAT = 85.05112878

CLASSES = {"needleleaved": 1, "broadleaved": 2}
MIXED = 3


def project(pt):
    lng, lat = pt[0], max(-MAX_LAT, min(MAX_LAT, pt[1]))
    x = R * math.radians(lng)
    y = R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    return [round(x, 2), round(y, 2)]


def project_rings(rings):
    return [[project(pt) for pt in ring] for ring in rings]


def main():
    out = sys.stdout
    for line in sys.stdin:
        # geojsonseq préfixe chaque enregistrement de RS (0x1e) selon la RFC 8142.
        line = line.strip("\x1e \t\r\n")
        if not line:
            continue
        try:
            feature = json.loads(line)
        except ValueError:
            continue
        geom = feature.get("geometry") or {}
        kind = geom.get("type")
        coords = geom.get("coordinates")
        if not coords:
            continue
        if kind == "Polygon":
            projected = project_rings(coords)
        elif kind == "MultiPolygon":
            projected = [project_rings(poly) for poly in coords]
        else:
            continue
        tags = feature.get("properties") or {}
        cls = CLASSES.get(tags.get("leaf_type"), MIXED)
        out.write(json.dumps(
            {"type": "Feature", "properties": {"cls": cls},
             "geometry": {"type": kind, "coordinates": projected}},
            separators=(",", ":"),
        ))
        out.write("\n")


if __name__ == "__main__":
    main()
