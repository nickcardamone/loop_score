"""Loop Score: how good a loop is a route? 0 to 100.

score_route([(lat, lon), ...]) -> Result with .is_loop, .score, .badges, .parts
"""
import math
from dataclasses import dataclass, field

import numpy as np
import shapely
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Polygon

WEIGHTS = dict(tol=.6, circ=5, round=.8, skinny=1, cut=.5, wiggle=.7, size=1.2, approach=.65,
               wander=2.5, clean=.15, cont=.12, track=.5, gen=1.4)
# What counts as "a loop was detected"
DETECT = dict(min_score=20, min_loop_miles=.75, min_share=.4, min_width=.15, min_closed=.7)

R = 15          # half-width in meters of the ribbon drawn around the route
MILE = 1609.344
NORM = 1.25     # full cleanness and continuity bonuses together roughly cancel this


@dataclass
class Result:
    is_loop: bool = False
    score: float = 0.
    badges: list = field(default_factory=list)
    parts: dict = field(default_factory=dict)
    why: str = ""


def decode_polyline(s):
    out, i, lat, lon = [], 0, 0, 0
    while i < len(s):
        d = []
        for _ in range(2):
            r = shift = 0
            while True:
                b = ord(s[i]) - 63
                i += 1
                r |= (b & 31) << shift
                shift += 5
                if b < 32:
                    break
            d.append(~(r >> 1) if r & 1 else r >> 1)
        lat += d[0]
        lon += d[1]
        out.append((lat / 1e5, lon / 1e5))
    return out


def _meters(latlon):
    a = np.asarray(latlon, float)
    k = 111320
    lat0 = a[:, 0].mean()
    return np.c_[(a[:, 1] - a[:, 1].mean()) * k * math.cos(math.radians(lat0)), (a[:, 0] - lat0) * k]


def _clamp(x):
    return min(1., max(0., x))


def _segments(P):
    P = np.asarray(P)
    return shapely.linestrings(np.stack([P[:-1], P[1:]], 1))


def _ribbon(g, q=3):
    g = g[~shapely.is_empty(g)]
    return shapely.union_all(shapely.buffer(g, R, quad_segs=q)) if len(g) else Polygon()


def _polygons(g):
    return [g] if g.geom_type == "Polygon" else [x for x in getattr(g, "geoms", []) if x.geom_type == "Polygon"]


def _best_oval(G):
    """Ellipse with the same area and second moments as the loop, and its width / length."""
    x, y = np.array(G.exterior.coords).T
    c = x[:-1] * y[1:] - x[1:] * y[:-1]
    a = c.sum() / 2
    cx, cy = G.centroid.x, G.centroid.y
    x, y = x - cx, y - cy
    c = x[:-1] * y[1:] - x[1:] * y[:-1]
    xx = ((x[:-1]**2 + x[:-1] * x[1:] + x[1:]**2) * c).sum() / 12 / a
    yy = ((y[:-1]**2 + y[:-1] * y[1:] + y[1:]**2) * c).sum() / 12 / a
    xy = ((x[:-1] * y[1:] + 2 * x[:-1] * y[:-1] + 2 * x[1:] * y[1:] + x[1:] * y[:-1]) * c).sum() / 24 / a
    w, V = np.linalg.eigh([[xx, xy], [xy, yy]])
    b, a = 2 * np.sqrt(np.maximum(w, 1e-6))
    k = math.sqrt(G.area / (math.pi * a * b))
    t = np.linspace(0, 2 * np.pi, 361)[:-1]
    return Polygon(np.c_[a * k * np.cos(t), b * k * np.sin(t)] @ np.array([V[:, 1], V[:, 0]]) + [cx, cy]), b / a


def _continuity(P, step=20, near=22):
    """Share of the run not retraced in the opposite direction. Same-direction laps are fine."""
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(P, axis=0).T))]
    n = int(d[-1] / step) + 1
    if n < 8:
        return 1.
    t = np.linspace(0, d[-1], n)
    Q = np.c_[np.interp(t, d, P[:, 0]), np.interp(t, d, P[:, 1])]
    h = np.zeros_like(Q)
    h[1:-1] = Q[2:] - Q[:-2]
    h[0], h[-1] = Q[1] - Q[0], Q[-1] - Q[-2]
    h /= np.maximum(np.hypot(*h.T), 1e-9)[:, None]
    pairs = cKDTree(Q).query_pairs(near, output_type="ndarray")
    if not len(pairs):
        return 1.
    i, j = pairs.T
    opposite = (h[i] * h[j]).sum(1) < -.7
    back = np.zeros(n, bool)
    back[i[opposite]] = back[j[opposite]] = True
    return 1 - back.mean()


def _measure(P, length, gap, join_ends):
    """Find the main loop by drawing a road-width ribbon along the route and filling it in."""
    line = LineString(np.r_[P, P[:1]] if join_ends else P)
    sg = _segments(line.simplify(2, preserve_topology=False).coords)
    B = _ribbon(sg)
    ground = B.area / (2 * R)
    lobes = [g for g in _polygons(Polygon(B.exterior).buffer(-R * 1.05, quad_segs=3)) if g.area > 2000]
    if not lobes:
        return None
    lobes.sort(key=lambda g: -g.area)
    G = Polygon(lobes[0].exterior)
    E, width = _best_oval(G)
    overlap = E.intersection(G).area / E.union(G).area
    inner = G.simplify(3).buffer(-40, quad_segs=2)
    cut = 0 if inner.is_empty else _ribbon(shapely.intersection(sg, inner), 2).area / (2 * R)
    m = dict(fit=_clamp((overlap - .5) / .5), width=width, smooth=min(1, E.length / G.length),
             clean=max(0, 1 - cut / G.length), one=lobes[0].area / sum(g.area for g in lobes),
             closed=_clamp(1 - 3 * max(0, gap / length - .02)) if join_ends else 1.,
             d=2 * math.sqrt(G.area / math.pi) / 1000, meters=G.length, gap=gap,
             second=lobes[1].area / lobes[0].area if len(lobes) > 1 else 0,
             rect=G.area / G.minimum_rotated_rectangle.area,
             laps=shapely.length(shapely.intersection(sg, G.exterior.simplify(3).buffer(R * 2, quad_segs=2))).sum() / G.length,
             poly=G)
    # used only to choose between joining the ends or not
    share = min(1, G.length / ground)
    size = .25 + .75 * m["d"] / (m["d"] + .35)
    track = 330 < G.length < 480 and .3 < width < .8 and overlap > .8
    m["pick"] = ((m["fit"] * min(1, width / .5)**.5 * m["smooth"])**.75 * m["clean"] * m["one"]**.5
                 * (1 - .6 * (1 - share)**2) * m["closed"] * size * (.5 if track else 1))
    return m


def _outside(m, P):
    """How much of the run was away from the loop, and how much of that wasn't a direct route."""
    G = m["poly"]
    sg = _segments(LineString(P).simplify(2, preserve_topology=False).coords)
    out = _ribbon(shapely.difference(sg, Polygon(G.exterior).simplify(3).buffer(45)), 2).area / (2 * R)
    reach = float(shapely.distance(shapely.points(P), G).max())
    m["share"] = m["meters"] / (m["meters"] + out)
    m["wander"] = max(0, out - 1.5 * reach - .03 * m["meters"]) / m["meters"]


def _parts(m, w):
    miles = m["meters"] / MILE
    size = .92 * math.exp(-w["size"] * (1 - miles / 5)) if miles < 5 else .92 + .08 * (1 - math.exp(-(miles - 5) / 5))
    return {
        "Loop shape": min(1, m["fit"] / w["tol"])**w["round"],
        "Not too skinny": min(1, m["width"] / w["cut"])**w["skinny"],
        "Smooth edge": min(1, m["smooth"] / .9)**w["wiggle"],
        "Size": size,
        "Run to the loop": 1 - w["approach"] * (1 - m["share"])**1.2,
        "No wandering": 1 / (1 + w["wander"] * m["wander"]),
        "Cleanness": m["clean"]**1.5 * (1 + w["clean"] * _clamp((m["clean"] - .9) / .1)),
        "One loop": m["one"]**.5,
        "Closed": m["closed"],
        "Not a track": 1 - w["track"] + w["track"] * _clamp((m["d"] - .18) / .27),
        "Continuity": 1 + w["cont"] * _clamp((m["cont"] - .8) / .2),
    }


def _badges(m):
    ov = m["fit"] * min(1, m["width"] / .5)**.5
    rules = [
        ("Full circle", m["width"] >= .85 and ov >= .7),
        ("Good egg", .6 <= m["width"] < .85 and ov >= .7),
        ("Colossal", m["d"] >= 4.37),
        ("Sizable", 2.523 <= m["d"] < 4.37),
        ("Squeaky clean", m["clean"] >= .995 and m["one"] >= .99 and m["share"] >= .98 and m["smooth"] >= .8),
        ("Efficient", m["smooth"] >= .85 and m["share"] >= .9),
        ("Continuous", m["cont"] >= .98 and m["share"] >= .5),
        ("Airtight", m["gap"] < 30 and m["share"] >= .95),
        ("Groundhog day", m["laps"] >= 2.5),
        ("Lollipop", .3 < m["share"] < .7 and ov >= .5),
        ("Figure eight", m["second"] >= .65),
        ("Block party", m["rect"] >= .85),
        ("Needle", m["width"] < .25 and m["d"] > .5),
    ]
    return [n for n, ok in rules if ok]


def score_route(latlon, weights=None, detect=None):
    w, d = {**WEIGHTS, **(weights or {})}, {**DETECT, **(detect or {})}
    if len(latlon) < 4:
        return Result(why="no route")
    P = _meters(latlon)
    length = LineString(P).length
    if length < 300:
        return Result(why="too short")
    gap = float(np.hypot(*(P[0] - P[-1])))
    found = [m for m in (_measure(P, length, gap, False), _measure(P, length, gap, True)) if m]
    if not found:
        return Result(why="no loop in the route")
    m = max(found, key=lambda x: x["pick"])
    m["cont"] = _continuity(P)
    _outside(m, P)
    parts = _parts(m, w)
    raw = min(1, math.prod(parts.values()) / NORM)
    score = (100 - w["circ"]) * (1 - (1 - raw)**w["gen"]) + w["circ"] * raw * _clamp((m["fit"] - .65) / .25)
    checks = [
        (m["d"] > .32, "track or tiny circuit"),
        (m["meters"] / MILE >= d["min_loop_miles"], "loop too small"),
        (m["share"] >= d["min_share"], "mostly running outside the loop"),
        (m["width"] >= d["min_width"], "too thin to be a loop"),
        (m["closed"] >= d["min_closed"], "never closed"),
        (score >= d["min_score"], "too messy to call a loop"),
    ]
    why = next((msg for ok, msg in checks if not ok), "")
    return Result(not why, score, _badges(m), parts, why)
