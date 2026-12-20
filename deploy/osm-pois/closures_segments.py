#!/usr/bin/env python3
"""GeoJSONSeq de voies OSM (stdin) -> CSV de la table road_closures (stdout).

Ne retient que les fermetures **datées au mois près**, celles qu'on peut comparer à la
date de départ d'un itinéraire :

  access:conditional / vehicle:conditional / bicycle:conditional / foot:conditional /
  motor_vehicle:conditional = no|private @ (Nov-May)      (aussi « Nov 15-Apr 30 »,
                                                           « Dec-Mar Mo-Su 00:00-24:00 »)
  seasonal = summer|winter                                 (sans dates : estimées, `approx`)
  access:conditional = no @ winter                         (idem)

Les restrictions horaires (Mo-Fr 18:00-24:00), de jours de semaine, de semaine ISO ou d'année ne
sont pas des fermetures saisonnières : ignorées.

Colonnes : min_lat, max_lat, min_lng, max_lng, mode, from_month, from_day, to_month, to_day,
approx, highway, name, coords (JSON [[lng, lat], …]).
"""
import csv
import json
import re
import sys

MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
MON = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?"
DAY = r"(\d{1,2})"
RANGE = re.compile(rf"^{MON}(?:\s+{DAY})?\s*-\s*{MON}(?:\s+{DAY})?(?:\s+mo-su(?:\s+00:00-24:00)?)?$", re.I)

KEYS = {
    "access:conditional": "access",
    "vehicle:conditional": "vehicle",
    "bicycle:conditional": "bicycle",
    "foot:conditional": "foot",
    "motor_vehicle:conditional": "motor",
}
# Fermeture estimée quand OSM dit seulement « l'été » ou « l'hiver » : en montagne, un col
# d'été est fermé de novembre à avril.
SEASONAL = {"summer": (11, 1, 4, 30), "winter": (5, 1, 10, 31)}
WINTER = (11, 1, 4, 30)


def parse_condition(cond):
    """(m1, d1, m2, d2, approx) ou None."""
    cond = cond.strip().strip("()").strip()
    if cond.lower() == "winter":
        return (*WINTER, 1)
    m = RANGE.match(cond)
    if not m:
        return None
    g = m.groups()
    d1 = int(g[1]) if g[1] else 1
    d2 = int(g[3]) if g[3] else None
    m1, m2 = MONTHS[g[0].lower()[:3]], MONTHS[g[2].lower()[:3]]
    if d2 is None:
        d2 = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m2 - 1]
    if not (1 <= d1 <= 31 and 1 <= d2 <= 31):
        return None
    return (m1, d1, m2, d2, 0)


def rules(props):
    for key, mode in KEYS.items():
        value = props.get(key)
        if not value:
            continue
        for rule in value.split(";"):
            if "@" not in rule:
                continue
            what, cond = rule.split("@", 1)
            if what.strip().lower() not in ("no", "private"):
                continue
            parsed = parse_condition(cond)
            if parsed:
                yield (mode, *parsed)
    seasonal = props.get("seasonal", "").lower()
    if seasonal in SEASONAL:
        yield ("seasonal", *SEASONAL[seasonal], 1)


out = csv.writer(sys.stdout, lineterminator="\n")
for line in sys.stdin:
    line = line.strip("\x1e\n ")
    if not line:
        continue
    feature = json.loads(line)
    props = feature.get("properties") or {}
    geometry = feature.get("geometry") or {}
    # `seasonal` se trouve aussi sur des cours d'eau, des voies ferrées…
    if not props.get("highway") or geometry.get("type") != "LineString":
        continue
    coords = [[round(p[0], 6), round(p[1], 6)] for p in geometry.get("coordinates") or []]
    if len(coords) < 2:
        continue
    lngs = [p[0] for p in coords]
    lats = [p[1] for p in coords]
    base = [min(lats), max(lats), min(lngs), max(lngs)]
    tail = [props["highway"], props.get("name", ""), json.dumps(coords, separators=(",", ":"))]
    for mode, m1, d1, m2, d2, approx in set(rules(props)):
        out.writerow(base + [mode, m1, d1, m2, d2, approx] + tail)
