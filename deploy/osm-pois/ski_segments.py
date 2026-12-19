#!/usr/bin/env python3
"""GeoJSONSeq du réseau à skis (stdin) -> CSV de la table ski_segments (stdout)."""
import csv
import json
import sys

out = csv.writer(sys.stdout, lineterminator="\n")
for line in sys.stdin:
    line = line.strip("\x1e\n ")
    if not line:
        continue
    feature = json.loads(line)
    geometry = feature.get("geometry") or {}
    props = feature.get("properties") or {}
    # Le fichier porte aussi les itinéraires en raquettes seules.
    if "ski" not in str(props.get("discipline", "")):
        continue
    lines = geometry.get("coordinates") or []
    if geometry.get("type") == "LineString":
        lines = [lines]
    for part in lines:
        coords = [[round(p[0], 6), round(p[1], 6)] for p in part]
        if len(coords) < 2:
            continue
        lngs = [p[0] for p in coords]
        lats = [p[1] for p in coords]
        out.writerow([min(lats), max(lats), min(lngs), max(lngs),
                      int(props.get("direction") or 0),
                      json.dumps(coords, separators=(",", ":"))])
