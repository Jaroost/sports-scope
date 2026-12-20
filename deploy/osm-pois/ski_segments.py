#!/usr/bin/env python3
"""GeoJSONSeq d'un réseau (stdin) -> CSV de la table ski_segments (stdout).

  --kind ski|snowshoe|nordic   valeur de la colonne `kind`
  --discipline-contains MOT    ne garde que les tronçons dont `discipline` contient MOT
                               (le fichier du ski de rando porte aussi les raquettes seules)
"""
import argparse
import csv
import json
import sys

parser = argparse.ArgumentParser()
parser.add_argument("--kind", required=True)
parser.add_argument("--discipline-contains", default="")
args = parser.parse_args()

out = csv.writer(sys.stdout, lineterminator="\n")
for line in sys.stdin:
    line = line.strip("\x1e\n ")
    if not line:
        continue
    feature = json.loads(line)
    geometry = feature.get("geometry") or {}
    props = feature.get("properties") or {}
    if args.discipline_contains and args.discipline_contains not in str(props.get("discipline", "")):
        continue
    lines = geometry.get("coordinates") or []
    if geometry.get("type") == "LineString":
        lines = [lines]
    elif geometry.get("type") != "MultiLineString":
        continue
    for part in lines:
        coords = [[round(p[0], 6), round(p[1], 6)] for p in part]
        if len(coords) < 2:
            continue
        lngs = [p[0] for p in coords]
        lats = [p[1] for p in coords]
        # `direction` n'existe que dans le réseau à skis de swisstopo ; 0 = les deux sens.
        out.writerow([min(lats), max(lats), min(lngs), max(lngs),
                      int(props.get("direction") or 0),
                      json.dumps(coords, separators=(",", ":")),
                      args.kind])
