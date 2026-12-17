"""Advanced reconstruction, step 1: evidence-based wall joining and openings at any angle.

Opt-in only: used when the job options say ``"reconstruction": "advanced"``. The default ("current") path in
pipeline.py is unchanged and never calls this module.

What it changes compared with the current joining (vector.connect_ends):

* Every stretch that would be added to a wall (a free end carried onto the wall it points at, an open corner, a
  bridge between two facing ends) is checked against the model's labels along a band around it: wall pixels,
  door pixels, window pixels.
* A stretch over door or window pixels still joins the walls (so rooms close), but it is kept as an OPENING on
  that wall, at any angle. The current path keeps openings only on horizontal / vertical walls; a door on a
  slanted or curved wall was closed as solid wall.
* A stretch over wall pixels only is a damaged or broken drawn wall: it is joined as solid wall (no opening).
* A stretch with no evidence joins only when it is short (as today); a longer one is left open (nothing invented).
* Open corners are closed at any angle (the current corner closing is horizontal / vertical only).

The wall graph (ends and junctions as nodes, walls as edges) is built to find the free ends and is reported in
the result (free ends, L / T / X junctions, separate wall networks), so the two paths can be compared.
"""
from __future__ import annotations

import math

import numpy as np

from .openings import Opening
from .walls import Wall
from .vector import _cover, _dist_to_segments, _orient, _seg_arrays

DOOR, WINDOW = 2, 3
WALLISH = (1, 5)          # wall, column


# ---------------------------------------------------------------- evidence along a stretch
def _band(labels: np.ndarray, p, q, half: int) -> np.ndarray | None:
    """Labels on a band of +-half px across the segment p->q: shape (positions along, positions across)."""
    p, q = np.asarray(p, float), np.asarray(q, float)
    length = float(np.hypot(*(q - p)))
    if length < 1e-6:
        return None
    u = (q - p) / length
    n = np.array([-u[1], u[0]])
    ts = np.linspace(0.0, length, max(8, int(length)))
    offs = np.arange(-half, half + 1, dtype=float)
    pts = p[None, None, :] + ts[:, None, None] * u[None, None, :] + offs[None, :, None] * n[None, None, :]
    h, w = labels.shape
    xs = np.clip(np.rint(pts[..., 0]).astype(int), 0, w - 1)
    ys = np.clip(np.rint(pts[..., 1]).astype(int), 0, h - 1)
    return labels[ys, xs]


def evidence(labels: np.ndarray, p, q, half: int) -> dict:
    """Share of positions along p->q where the band shows a door, a window, a wall, or any of them."""
    v = _band(labels, p, q, half)
    if v is None:
        return {"door": 0.0, "window": 0.0, "wall": 0.0, "any": 0.0}
    door = (v == DOOR).any(axis=1)
    window = (v == WINDOW).any(axis=1)
    wall = np.isin(v, WALLISH).any(axis=1)
    return {"door": float(door.mean()), "window": float(window.mean()), "wall": float(wall.mean()),
            "any": float((door | window | wall).mean())}


def opening_kind(ev: dict) -> tuple[str, float] | None:
    """(kind, confidence) when the model labelled a door or a window across the stretch, else None."""
    if ev["door"] >= 0.2 and ev["door"] >= ev["window"]:
        return "door", min(1.0, 0.6 + 0.6 * ev["door"])
    if ev["window"] >= 0.2:
        return "window", min(1.0, 0.6 + 0.6 * ev["window"])
    return None


def _add_span(w: Wall, p, q, kind: str, conf: float) -> None:
    """Records an opening on wall w between points p and q (on its centre-line). Horizontal / vertical walls keep
    it as a gap (the current opening reading classifies gaps, with door swing); others keep it as a span."""
    if w.orientation == "h":
        w.gaps.append(tuple(sorted((float(p[0]), float(q[0])))))
    elif w.orientation == "v":
        w.gaps.append(tuple(sorted((float(p[1]), float(q[1])))))
    else:
        spans = getattr(w, "spans", None)
        if spans is None:
            spans = []
            w.spans = spans  # type: ignore[attr-defined]
        spans.append(((float(p[0]), float(p[1])), (float(q[0]), float(q[1])), kind, float(conf)))


# ---------------------------------------------------------------- the wall graph
def wall_graph(walls: list[Wall], tol: float) -> dict:
    """Nodes = wall ends merged within `tol`; an end lying on another wall's middle is a T joint.
    Returns counts: free ends, L (2 walls), T, X (4+), and separate wall networks."""
    n = len(walls)
    if not n:
        return {"walls": 0, "freeEnds": 0, "L": 0, "T": 0, "X": 0, "networks": 0}
    ends = np.array([[w.a[0], w.a[1]] for w in walls] + [[w.b[0], w.b[1]] for w in walls], float)
    parent = list(range(2 * n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for i in range(2 * n):
        d = np.hypot(*(ends[i + 1:] - ends[i]).T) if i + 1 < 2 * n else np.array([])
        for j in np.nonzero(d <= tol)[0]:
            parent[find(i)] = find(i + 1 + int(j))
    node_of = [find(i) for i in range(2 * n)]
    degree: dict[int, int] = {}
    for k in node_of:
        degree[k] = degree.get(k, 0) + 1
    A, B = _seg_arrays(walls)
    t_nodes, free = set(), 0
    for i in range(2 * n):
        k = node_of[i]
        if degree[k] > 1:
            continue
        d = _dist_to_segments(ends[i], A, B)
        d[i % n] = np.inf
        if d.min() <= tol:
            t_nodes.add(k)
        else:
            free += 1
    counts = {"L": 0, "X": 0}
    for k, dg in degree.items():
        if dg == 2:
            counts["L"] += 1
        elif dg >= 4:
            counts["X"] += 1
    # networks: walls joined through shared nodes or T joints
    wp = list(range(n))

    def wfind(i):
        while wp[i] != i:
            wp[i] = wp[wp[i]]
            i = wp[i]
        return i

    by_node: dict[int, list[int]] = {}
    for i in range(2 * n):
        by_node.setdefault(node_of[i], []).append(i % n)
    for members in by_node.values():
        for m in members[1:]:
            wp[wfind(m)] = wfind(members[0])
    for i in range(2 * n):
        if node_of[i] in t_nodes:
            d = _dist_to_segments(ends[i], A, B)
            d[i % n] = np.inf
            wp[wfind(i % n)] = wfind(int(d.argmin()))
    return {"walls": n, "freeEnds": free, "L": counts["L"], "T": len(t_nodes), "X": counts["X"],
            "networks": len({wfind(i) for i in range(n)})}


def _free_ends(walls: list[Wall], tol: float) -> list[tuple[int, int]]:
    """Wall ends not joined to another wall. An end that touches only a crumb (a piece shorter than 2 x tol: a
    scrap of hatching or a curve remnant) is free too: it still has to reach a real wall."""
    A, B = _seg_arrays(walls)
    crumb = np.hypot(*(B - A).T) < 2.0 * tol
    out = []
    for i, w in enumerate(walls):
        for end in (0, 1):
            p = w.a if end == 0 else w.b
            d = _dist_to_segments(p, A, B)
            d[i] = np.inf
            if not crumb[i]:
                d[crumb] = np.inf
            if d.min() > tol:
                out.append((i, end))
    return out


def _end(w: Wall, end: int):
    return np.array(w.a if end == 0 else w.b, float), np.array(w.b if end == 0 else w.a, float)


def _set_end(w: Wall, end: int, pt) -> None:
    new = (float(pt[0]), float(pt[1]))
    if w.orientation == "h":
        new = (new[0], w.a[1])
    elif w.orientation == "v":
        new = (w.a[0], new[1])
    if end == 0:
        w.a = new
    else:
        w.b = new


# ---------------------------------------------------------------- joining with evidence
def join(walls: list[Wall], labels: np.ndarray, *, thickness: float, tol: float, max_extend: float, free_px: float,
         max_bridge: float, min_open_px: float, ink: np.ndarray | None = None, corner_px: float | None = None,
         snap_deg: float = 4.0) -> dict:
    """Replaces the current joining (extend_free_ends, close_corners, vector.connect_ends) in the advanced path,
    with the same reach and limits. Evidence for a long stretch: the model's wall / door / window labels OR drawn
    ink (`ink`, as the current path uses) along it. Corners close up to `corner_px` (current: 1 m) like today.
    Changes walls in place and may append bridging walls. Returns what it did."""
    half = max(2, int(round(0.8 * thickness)))
    stats = {"extended": 0, "corners": 0, "bridged": 0, "solidRepairs": 0, "openings": 0, "leftOpen": 0}
    if not walls:
        return stats

    def accept(p, q, short: float | None = None) -> tuple[bool, dict]:
        """May the stretch p->q be added? Short ones always (as today); longer ones need evidence: the model's
        labels or drawn ink along it."""
        ev = evidence(labels, p, q, half)
        length = float(np.hypot(*(np.asarray(q, float) - np.asarray(p, float))))
        if length <= (free_px if short is None else short) or ev["any"] >= 0.6:
            return True, ev
        return (ink is not None and _cover(ink, np.asarray(p, float), np.asarray(q, float)) >= 0.6), ev

    def note_opening(w: Wall, p, q, ev: dict) -> None:
        length = float(np.hypot(*(np.asarray(q, float) - np.asarray(p, float))))
        k = opening_kind(ev)
        if k and length >= 0.6 * min_open_px:
            _add_span(w, p, q, *k)
            stats["openings"] += 1

    # 1. a free end carried along its own direction onto the wall it points at
    for i, end in _free_ends(walls, tol):
        w = walls[i]
        p, q = _end(w, end)
        ln = float(np.hypot(*(p - q)))
        if ln < 1e-6:
            continue
        u = (p - q) / ln
        A, B = _seg_arrays(walls)
        best = None
        for j in range(len(walls)):
            if j == i:
                continue
            d = B[j] - A[j]
            dl = float(np.hypot(*d))
            den = u[0] * d[1] - u[1] * d[0]
            if dl < 1e-6 or abs(den) < 1e-6 * dl:
                continue
            ap = A[j] - p
            t = (ap[0] * d[1] - ap[1] * d[0]) / den
            s = (ap[0] * u[1] - ap[1] * u[0]) / den
            e = tol / dl
            if not (-e <= s <= 1 + e) or t < -tol or t > max_extend or -t >= 0.5 * ln:
                continue
            if best is None or abs(t) < abs(best[0]):
                best = (t, p + t * u)
        if best is None or abs(best[0]) < 0.5:
            continue
        t, hit = best
        if t > 0:
            ok, ev = accept(p, hit)
            if not ok:
                stats["leftOpen"] += 1
                continue
            note_opening(w, p, hit, ev)
        _set_end(w, end, hit)
        stats["extended"] += 1

    # 2. open corners at any angle: two free ends whose directions meet a short way ahead of both
    ends = _free_ends(walls, tol)
    cands = []
    for x, (i, ei) in enumerate(ends):
        pi, qi = _end(walls[i], ei)
        li = float(np.hypot(*(pi - qi)))
        if li < 1e-6:
            continue
        ui = (pi - qi) / li
        for j, ej in ends[x + 1:]:
            if j == i:
                continue
            pj, qj = _end(walls[j], ej)
            lj = float(np.hypot(*(pj - qj)))
            if lj < 1e-6:
                continue
            uj = (pj - qj) / lj
            cross = ui[0] * uj[1] - ui[1] * uj[0]
            if abs(cross) < math.sin(math.radians(20)):      # nearly parallel: a bridge (step 3), not a corner
                continue
            r = pj - pi
            ti = (r[0] * uj[1] - r[1] * uj[0]) / cross
            tj = (r[0] * ui[1] - r[1] * ui[0]) / cross
            if not (-tol <= ti <= max_extend and -tol <= tj <= max_extend):
                continue
            if ti < -0.5 * li or tj < -0.5 * lj:
                continue
            cands.append((ti + tj, i, ei, j, ej, pi + ti * ui))
    used: set = set()
    for _, i, ei, j, ej, xpt in sorted(cands, key=lambda c: c[0]):
        if (i, ei) in used or (j, ej) in used:
            continue
        pi, _ = _end(walls[i], ei)
        pj, _ = _end(walls[j], ej)
        ok_i, ev_i = accept(pi, xpt, corner_px)
        ok_j, ev_j = accept(pj, xpt, corner_px)
        if not (ok_i and ok_j):
            continue
        used.update({(i, ei), (j, ej)})
        note_opening(walls[i], pi, xpt, ev_i)
        note_opening(walls[j], pj, xpt, ev_j)
        _set_end(walls[i], ei, xpt)
        _set_end(walls[j], ej, xpt)
        stats["corners"] += 1

    # 3. two free ends facing each other across a gap: joined by a new wall; what the gap shows decides
    ends = _free_ends(walls, tol)
    cands = []
    for x, (i, ei) in enumerate(ends):
        for j, ej in ends[x + 1:]:
            if i == j:
                continue
            p, _ = _end(walls[i], ei)
            q, _ = _end(walls[j], ej)
            gap = float(np.hypot(*(q - p)))
            if gap > max_bridge or gap < 1.0:
                continue
            ok = False
            for k, ek, src, dst in ((i, ei, p, q), (j, ej, q, p)):
                s, o = _end(walls[k], ek)
                out, v = s - o, dst - src
                cosang = float(out @ v) / max(float(np.hypot(*out)) * float(np.hypot(*v)), 1e-9)
                if cosang >= math.cos(math.radians(25)):
                    ok = True
            if ok:
                cands.append((gap, i, ei, j, ej, p, q))
    used = set()
    added: list[Wall] = []
    for gap, i, ei, j, ej, p, q in sorted(cands, key=lambda c: c[0]):
        if (i, ei) in used or (j, ej) in used:
            continue
        ok, ev = accept(p, q)
        if not ok:
            stats["leftOpen"] += 1
            continue
        used.update({(i, ei), (j, ej)})
        thick = (walls[i].thickness + walls[j].thickness) / 2
        o = _orient(p, q, snap_deg)
        a, b = (float(p[0]), float(p[1])), (float(q[0]), float(q[1]))
        kind = opening_kind(ev)
        if o == "h" and abs(a[1] - b[1]) <= 1.5:
            a, b = sorted((a, b))
        elif o == "v" and abs(a[0] - b[0]) <= 1.5:
            a, b = sorted((a, b), key=lambda c: c[1])
        else:
            o = "d"
        wl = Wall(a, b, thick, orientation=o, confidence=0.8 if o != "d" else 0.6)
        if kind and gap >= 0.6 * min_open_px:
            wl.notes.append(f"joins two wall ends across a {kind} (the model sees the {kind} here)")
            _add_span(wl, a, b, *kind)
            stats["openings"] += 1
        elif ev["wall"] >= 0.6:
            wl.notes.append("repairs a break in a drawn wall (the model sees wall across the gap)")
            stats["solidRepairs"] += 1
        else:
            # no door / window / wall seen: an opening to check (as the current path does for straight walls)
            wl.notes.append("closes a gap between two wall ends: nothing drawn there, check it (opening)")
            if gap >= 0.6 * min_open_px:
                _add_span(wl, a, b, "opening", 0.5)
                stats["openings"] += 1
        added.append(wl)
        stats["bridged"] += 1
    walls.extend(added)
    return stats


# ---------------------------------------------------------------- openings on slanted / curved walls
def span_openings(walls: list[Wall], labels: np.ndarray, thickness: float, min_open_px: float,
                  max_open_px: float) -> list[Opening]:
    """Openings recorded on slanted walls (spans), projected onto the final wall line. Call after all clean-up,
    so wall indices are the final ones. Straight walls' openings come from the current gap reading."""
    half = max(2, int(round(0.8 * thickness)))
    out: list[Opening] = []
    for wi, w in enumerate(walls):
        spans = getattr(w, "spans", None)
        if not spans or w.orientation in ("h", "v"):
            continue
        a, b = np.array(w.a, float), np.array(w.b, float)
        ln = float(np.hypot(*(b - a)))
        if ln < 1e-6:
            continue
        u = (b - a) / ln
        for p, q, kind, conf in spans:
            t0 = float(np.clip((np.array(p) - a) @ u, 0.0, ln))
            t1 = float(np.clip((np.array(q) - a) @ u, 0.0, ln))
            t0, t1 = sorted((t0, t1))
            width = t1 - t0
            if width < 0.6 * min_open_px or width > 1.3 * max_open_px:
                continue
            s, e = a + t0 * u, a + t1 * u
            k = opening_kind(evidence(labels, s, e, half))
            if k:
                kind, conf = k
            out.append(Opening(wi, kind, (float(s[0]), float(s[1])), (float(e[0]), float(e[1])), width, conf))
    return out


# ---------------------------------------------------------------- step 2: what each closed face really is
STAIRS_CLS, VOID_CLS, FLOOR_CLS = 14, 15, 4
FURNITURE_CLS = (6, 7, 8, 9, 10, 11, 12, 13)
_KIND_WORDS = (("void", ("VOID", "CUTOUT", "CUT-OUT", "OPEN TO BELOW", "DOUBLE HEIGHT", "TRIPLE HEIGHT")),
               ("lift", ("LIFT", "LIFTS", "ELEV", "ELEVATOR", "ELEVATORS")),
               ("stairs", ("STAIR", "STAIRS", "STAIRCASE", "STAIRWELL")),
               ("shaft", ("SHAFT", "DUCT", "RISER", "OTS")))
# a note that mentions a lift or stair is not its name: "LIFT LOBBY PRESSURISATION 600 CFM", "STAIRCASE PRESS."
_QUALIFIERS = {"FIRE", "FIREMAN", "FIREMANS", "FIREMAN'S", "MAN'S", "MANS", "SERVICE", "PASSENGER", "GOODS",
               "CAR", "BED", "MAIN", "ESCAPE", "FIRE-ESCAPE", "SPIRAL", "HVAC", "ELEC", "ELECTRICAL", "PLUMBING",
               "AC", "WELL", "AREA", "OPEN", "UP", "DN", "DOWN", "NO", "NO."}
_MAX_M2 = {"lift": 12.0, "shaft": 12.0, "stairs": 60.0, "void": 400.0}
_NOT_A_NAME = ("LOBBY", "PRESS", "CFM", "REFER", "DETAIL", "SIZE", "FAN", "DRG")


def _kind_from_text(poly, words) -> str | None:
    for txt, pt in words:
        if not poly.contains(pt) or len(txt.split()) > 3 or any(n in txt for n in _NOT_A_NAME):
            continue
        tokens = txt.replace("/", " ").replace("-", " ").split()
        for name, keys in _KIND_WORDS:
            if any(" " in k and k in txt for k in keys):
                return name
            hit = [t for t in tokens if t in keys]
            rest = [t for t in tokens if t not in keys]
            # "LIFT", "LIFT 2", "LIFT L1", "FIRE LIFT"; not "LIFT LOBBY" (or OCR's "LIFT LCEEY")
            if hit and all(len(t) <= 2 or any(ch.isdigit() for ch in t) or t.strip("'.") in _QUALIFIERS
                           for t in rest):
                return name
    return None


def _has_cross(corners, ink: np.ndarray | None) -> bool:
    """Both diagonals of the box are drawn (the plan symbol of a shaft, lift well or void)."""
    import cv2

    if ink is None:
        return False
    pts = np.asarray(corners, float)
    x0, y0 = np.floor(pts.min(0)).astype(int) - 3
    x1, y1 = np.ceil(pts.max(0)).astype(int) + 4
    h, w = ink.shape[:2]
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, w), min(y1, h)
    if x1 - x0 < 8 or y1 - y0 < 8:
        return False
    crop = cv2.dilate((ink[y0:y1, x0:x1] > 0).astype(np.uint8), np.ones((5, 5), np.uint8))
    local = pts - (x0, y0)
    centre = local.mean(0)
    inner = centre + 0.85 * (local - centre)          # the corners themselves are wall lines: skip them
    if _cover(crop, inner[0], inner[2]) < 0.55 or _cover(crop, inner[1], inner[3]) < 0.55:     # dashed too
        return False
    # hatching also covers both diagonals: a line beside a diagonal is empty in an X, inked in hatching
    shift = 0.25 * (inner[1] - inner[0])
    a, b = inner[0] + 0.2 * (inner[2] - inner[0]), inner[0] + 0.8 * (inner[2] - inner[0])   # middle part only
    beside = max(_cover(crop, a + shift, b + shift), _cover(crop, a - shift, b - shift))
    return beside < 0.35


def _face_stats(poly, labels: np.ndarray, ink: np.ndarray | None, building: np.ndarray | None = None) -> dict | None:
    """Share of each model class (and of drawn ink) on the pixels inside the polygon."""
    import cv2

    h, w = labels.shape[:2]
    x0, y0, x1, y1 = (int(math.floor(poly.bounds[0])), int(math.floor(poly.bounds[1])),
                      int(math.ceil(poly.bounds[2])) + 1, int(math.ceil(poly.bounds[3])) + 1)
    x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, w), min(y1, h)
    if x1 - x0 < 2 or y1 - y0 < 2:
        return None
    mask = np.zeros((y1 - y0, x1 - x0), np.uint8)
    pts = np.round(np.asarray(poly.exterior.coords) - (x0, y0)).astype(np.int32)
    cv2.fillPoly(mask, [pts], 1)
    for hole in poly.interiors:
        cv2.fillPoly(mask, [np.round(np.asarray(hole.coords) - (x0, y0)).astype(np.int32)], 0)
    inside = mask > 0
    n = int(inside.sum())
    if n == 0:
        return None
    lab = labels[y0:y1, x0:x1][inside]
    counts = np.bincount(lab.ravel().astype(np.int64), minlength=16)
    share = counts / float(n)
    out = {"wall": float(share[1] + share[5]), "floor": float(share[FLOOR_CLS]),
           "stairs": float(share[STAIRS_CLS]), "void": float(share[VOID_CLS]),
           "furniture": float(sum(share[c] for c in FURNITURE_CLS if c < len(share))), "ink": 0.0}
    if ink is not None:
        out["ink"] = float((ink[y0:y1, x0:x1][inside] > 0).mean())
    out["building"] = float(building[y0:y1, x0:x1][inside].mean()) if building is not None else 1.0
    return out


def classify_rooms(rooms: list, labels: np.ndarray, *, px_per_m: float, building: np.ndarray | None = None,
                   ink: np.ndarray | None = None, texts: list[dict] | None = None) -> tuple[list, dict]:
    """Decide what each closed face is. Returns (kept rooms, counts).

    * stairs / void (from the model's classes), lift / stairs / shaft (from a label written inside), a hatched
      shaft (dense drawn hatching, little floor) are KEPT as their own areas, with ``room.kind`` set, so they are
      not counted as ordinary rooms.
    * a long narrow face is kept as a corridor.
    * dropped: a face that is mostly wall (the inside of a wall drawn as two lines) and a face outside the building
      with no floor in it (the yard, a tank, the road).
    Nothing is dropped only because the model is unsure: a face with any floor or furniture in it stays a room.
    """
    from shapely.geometry import Point, Polygon

    counts = {"stairs": 0, "lift": 0, "void": 0, "shaft": 0, "corridor": 0, "inWall": 0, "outdoor": 0}
    kept = []
    ppm2 = px_per_m * px_per_m
    words = [(str(t.get("text", "")).upper(), Point(t["x"], t["y"])) for t in (texts or [])
             if t.get("text") and "x" in t and "y" in t]
    from shapely.ops import unary_union

    polys = [Polygon(r.polygon) for r in rooms if len(r.polygon) >= 3]
    floor_edge = unary_union([p_.buffer(0) for p_ in polys]).boundary if polys else None
    edge_tol = 0.3 * px_per_m
    for room in rooms:
        poly = Polygon(room.polygon)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty or poly.geom_type != "Polygon":
            kept.append(room)
            continue
        st = _face_stats(poly, labels, ink, building)
        if st is None:
            kept.append(room)
            continue
        lived = st["floor"] + st["furniture"] + st["stairs"]
        area_m2 = poly.area / ppm2
        # --- not a room at all
        if st["wall"] >= 0.6 and lived < 0.15:
            counts["inWall"] += 1
            continue
        inside = True
        if building is not None:
            c = poly.representative_point()
            cy, cx = int(round(c.y)), int(round(c.x))
            inside = bool(0 <= cy < building.shape[0] and 0 <= cx < building.shape[1] and building[cy, cx])
            if not inside and lived < 0.15:
                counts["outdoor"] += 1
                continue
        # --- a room, but of a special kind: only inside the building, at least 1 m wide
        rect = poly.minimum_rotated_rectangle
        corners = list(rect.exterior.coords)[:4]
        sides = sorted(math.hypot(corners[(i + 1) % 4][0] - corners[i][0], corners[(i + 1) % 4][1] - corners[i][1])
                       for i in range(4))
        short, long_ = sides[0] / px_per_m, sides[2] / px_per_m
        fill = poly.area / max(rect.area, 1e-9)
        kind = None
        if inside and st["building"] >= 0.95 and short >= 1.0:
            kind = _kind_from_text(poly, words)
            if kind is None and st["stairs"] >= 0.35:
                kind = "stairs"
            if kind is None and st["ink"] >= 0.25 and st["floor"] < 0.3 and area_m2 < 30:
                # hatching on the outer edge of the floor is paving or planting outside, not a shaft
                on_edge = 0.0
                if floor_edge is not None and not floor_edge.is_empty:
                    on_edge = poly.exterior.intersection(floor_edge.buffer(edge_tol)).length / max(poly.length, 1e-9)
                if on_edge < 0.1:
                    kind = "shaft"
            if kind is None and fill > 0.8 and _has_cross(corners, ink):
                # a box drawn with an X: a small one is a lift or duct shaft, a large one a void / cut-out
                kind = "shaft" if area_m2 <= 9.0 else "void"
            if (kind is None and short < 3.0 and long_ >= 4.0 * short and long_ >= 6.0 and fill > 0.6
                    and st["floor"] + st["furniture"] >= 0.3):
                kind = "corridor"
        if kind and area_m2 > _MAX_M2.get(kind, float("inf")):
            kind = None              # too big for what the label or symbol says: an ordinary room
        if kind:
            room.kind = kind
            counts[kind] += 1
            room.notes.append({"stairs": "stairs", "lift": "a lift shaft", "void": "a void / open to below",
                               "shaft": "a shaft or solid area (hatched or crossed)",
                               "corridor": "a corridor"}[kind])
        kept.append(room)
    return kept, counts


# ---------------------------------------------------------------- step 3: run 7 outputs (advanced path only)
RF_DEVICE_CLS, EQUIPMENT_CLS, AP_CLS = 16, 17, 6


def centre_line_trim(mask: np.ndarray, centre: np.ndarray, reach_px: float) -> int:
    """Removes wall pixels farther than reach_px from the model's wall centre-line (run 7 'aux' output).
    A filled area read as wall (an X-crossed void, a parking bay) has no centre-line inside it. In place; returns
    the number of pixels removed."""
    import cv2

    r = max(2, int(round(reach_px)))
    near = cv2.dilate((centre > 0).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1)))
    off = (mask > 0) & (near == 0)
    mask[off] = 0
    return int(off.sum())


def measure_thickness(walls: list[Wall], labels: np.ndarray, default: float) -> int:
    """Each wall's own thickness, from the model's wall pixels across it (run 7 is trained with a boundary head,
    so its wall edges are sharp). Sampled along the middle 70 % of the wall: twice the local distance to the
    nearest non-wall pixel. A wall with too little wall under it keeps the drawing's thickness. Returns the
    number of walls measured."""
    import cv2

    wall_px = np.isin(labels, WALLISH).astype(np.uint8)
    dt = cv2.distanceTransform(wall_px, cv2.DIST_L2, 5)
    dt = cv2.dilate(dt, np.ones((5, 5), np.uint8))          # the drawn line may be a pixel or two off the centre
    h, w = dt.shape
    measured = 0
    for wl in walls:
        if getattr(wl, "virtual", False) or wl.length < 3 * default:
            continue
        a, b = np.asarray(wl.a, float), np.asarray(wl.b, float)
        n = max(5, int(wl.length / 2))
        ts = np.linspace(0.15, 0.85, n)
        pts = np.round(a + (b - a) * ts[:, None]).astype(int)
        ok = (pts[:, 0] >= 0) & (pts[:, 0] < w) & (pts[:, 1] >= 0) & (pts[:, 1] < h)
        vals = dt[pts[ok, 1], pts[ok, 0]]
        vals = vals[vals > 0.5]
        if len(vals) < 0.5 * n:
            continue
        t = float(2.0 * np.median(vals))
        if 0.5 * default <= t <= 4.0 * default:
            wl.thickness = t
            measured += 1
    return measured


def detect_devices(labels: np.ndarray, px_per_m: float | None, thickness: float | None = None) -> list[dict]:
    """Antennas / access points (class 6), RF devices (16: splitters, couplers, combiners, risers) and equipment
    (17: machines, tanks, racks) read from the label map, one per connected region. Positions in px, and in metres
    when the scale is known. The type of an RF device (splitter or coupler...) is not known from the mask.
    Without a scale the sizes are judged against the wall thickness (about 0.15-0.25 m on most drawings): a piece of
    equipment is at least ~0.6 m on its short side, so wheel-stops, text and hatching bits are not equipment."""
    from .model import blobs

    out: list[dict] = []
    top = int(labels.max()) if labels.size else 0
    ppm2 = (px_per_m or 0.0) ** 2
    for cls, kind, min_m2, max_m2, min_px in ((AP_CLS, "antenna", 0.01, 4.0, 20), (RF_DEVICE_CLS, "rfDevice", 0.005, 2.0, 12),
                                              (EQUIPMENT_CLS, "equipment", 0.25, 400.0, 60)):
        if cls > top:
            continue
        mask = labels == cls
        if not mask.any():
            continue
        min_area = max(min_px, min_m2 * ppm2) if ppm2 else min_px
        if not ppm2 and thickness:
            unit = max(float(thickness), 1.0)                     # ~0.2 m
            min_area = max(min_area, {"antenna": 1.5, "rfDevice": 1.0, "equipment": 9.0}[kind] ** 2 * unit * unit)
        for b in blobs(mask, min_area):
            if ppm2 and b["area"] > max_m2 * ppm2:
                continue
            if kind == "equipment":
                short = min(b["width"], b["height"])
                min_short = 0.6 * px_per_m if px_per_m else 3.0 * (thickness or 0)
                if short < min_short or b["area"] < 0.35 * b["width"] * b["height"]:
                    continue                                      # a thin mark or a scatter of bits, not a machine
            d = {"kind": kind, "x": round(b["x"], 1), "y": round(b["y"], 1), "widthPx": b["width"],
                 "heightPx": b["height"], "areaPx": b["area"]}
            if px_per_m:
                d.update({"xM": round(b["x"] / px_per_m, 3), "yM": round(b["y"] / px_per_m, 3),
                          "widthM": round(b["width"] / px_per_m, 3), "depthM": round(b["height"] / px_per_m, 3)})
            out.append(d)
    return out
