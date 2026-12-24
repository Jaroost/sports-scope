#!/usr/bin/env python3
"""GeoJSONSeq (stdin) -> CSV de la table ski_ways (stdout) : pistes de descente et remontées.

Les surfaces (piste dessinée en aire) sont ignorées : seules les lignes servent à l'appariement.
"""
import csv
import json
import sys

LIFTS = {"cable_car", "gondola", "mixed_lift", "chair_lift", "drag_lift", "t-bar", "j-bar",
         "platter", "rope_tow", "magic_carpet", "funicular"}

out = csv.writer(sys.stdout, lineterminator="\n")
for line in sys.stdin:
    line = line.strip("\x1e\n ")
    if not line:
        continue
    feature = json.loads(line)
    geometry = feature.get("geometry") or {}
    props = feature.get("properties") or {}
    if geometry.get("type") != "LineString":
        continue
    lift = props.get("aerialway") or ("funicular" if props.get("railway") == "funicular" else None)
    if props.get("piste:type") == "downhill":
        category, kind = "piste", props.get("piste:difficulty") or ""
        name = props.get("piste:name") or props.get("name") or ""
        ref = props.get("piste:ref") or props.get("ref") or ""
    elif lift in LIFTS:
        category, kind = "lift", lift
        name, ref = props.get("name") or "", props.get("ref") or ""
    else:
        continue
    coords = [[round(p[0], 6), round(p[1], 6)] for p in geometry.get("coordinates") or []]
    if len(coords) < 2:
        continue
    lngs = [p[0] for p in coords]
    lats = [p[1] for p in coords]
    out.writerow([min(lats), max(lats), min(lngs), max(lngs), category, kind, name, ref,
                  json.dumps(coords, separators=(",", ":"))])
