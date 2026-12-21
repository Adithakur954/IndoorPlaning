"""Object-based reconstruction, used by the advanced import (advanced.py): label map -> walls, openings and rooms.

The model labels wall, column, door and window pixels. A doorway and a glass side lie in line with the wall, so the
four together form one continuous band, the boundary of the rooms. This module follows that band:

1. boundary band   wall + column + door + window pixels, free-standing columns taken out as objects
2. graph           its centre-lines as nodes and edges; edges share their nodes, so what was closed stays closed
3. straightening   edges near the main directions are put on them by moving NODES (never cutting an edge)
4. walls           collinear edges become one wall, with the thickness measured on that wall
5. openings        stretches of a wall labelled door / window belong to that wall, whatever their width
6. rooms           closed faces of the graph; what is doubtful is kept and flagged with a reason, not deleted

Lengths are relative to the local wall thickness, the pixel size and (when known) the scale; there is no thickness
for the whole drawing and no largest door.
"""
from __future__ import annotations

import math

import cv2
import numpy as np
from skimage.morphology import skeletonize

from .vector import _NB, _STEPS, _trace

WALL, DOOR, WINDOW, COLUMN = 1, 2, 3, 5


# ---------------------------------------------------------------- 1. the boundary band
def boundary(labels: np.ndarray, ppm: float) -> tuple[np.ndarray, list[dict]]:
    """(mask of everything that bounds a room, free-standing columns)."""
    band = np.isin(labels, (WALL, DOOR, WINDOW, COLUMN)).astype(np.uint8)
    r = max(1, int(round(0.04 * ppm)))                       # breaks of a pixel or two in the labels
    band = cv2.morphologyEx(band, cv2.MORPH_CLOSE, np.ones((2 * r + 1, 2 * r + 1), np.uint8))
    # specks of other labels inside a wall: no room is smaller than 0.25 m2
    n, lab, st, _ = cv2.connectedComponentsWithStats(1 - band, connectivity=4)
    small = np.zeros(n, bool)
    small[1:] = st[1:, cv2.CC_STAT_AREA] < 0.25 * ppm * ppm
    band[small[lab]] = 1
    n, lab, st, cen = cv2.connectedComponentsWithStats(band, connectivity=8)
    columns, drop = [], np.zeros(n, bool)
    for i in range(1, n):
        w, h, a = st[i, cv2.CC_STAT_WIDTH], st[i, cv2.CC_STAT_HEIGHT], st[i, cv2.CC_STAT_AREA]
        if max(w, h) <= 1.5 * ppm and a >= 0.5 * w * h:      # compact and alone
            drop[i] = True
            if a >= (0.15 * ppm) ** 2:
                columns.append({"x": float(cen[i][0]), "y": float(cen[i][1]), "width": int(w), "height": int(h)})
        elif max(w, h) < 0.5 * ppm:
            drop[i] = True
    band[drop[lab]] = 0
    return band, columns


# ---------------------------------------------------------------- 2. the graph
class Graph:
    """Nodes (x, y) and edges (node, node, half width of the band along it)."""

    def __init__(self):
        self.xy: list[list[float]] = []
        self.edges: list[list] = []

    def node(self, x, y) -> int:
        self.xy.append([float(x), float(y)])
        return len(self.xy) - 1

    def length(self, e) -> float:
        (ax, ay), (bx, by) = self.xy[e[0]], self.xy[e[1]]
        return math.hypot(bx - ax, by - ay)

    def incident(self) -> dict[int, list[int]]:
        inc: dict[int, list[int]] = {}
        for i, e in enumerate(self.edges):
            inc.setdefault(e[0], []).append(i)
            inc.setdefault(e[1], []).append(i)
        return inc

    def merge(self, keep: int, gone: int) -> None:
        for e in self.edges:
            if e[0] == gone:
                e[0] = keep
            if e[1] == gone:
                e[1] = keep
        seen, out = set(), []
        for e in self.edges:
            k = (min(e[0], e[1]), max(e[0], e[1]))
            if e[0] != e[1] and k not in seen:
                seen.add(k)
                out.append(e)
        self.edges = out


def trace_graph(band: np.ndarray) -> Graph:
    """Centre-lines of the band as a graph. A bend inside a branch becomes a node of its own."""
    dt = cv2.distanceTransform(band, cv2.DIST_L2, 5)
    sk = skeletonize(band > 0)
    nb = cv2.filter2D(sk.astype(np.uint8), -1, _NB, borderType=cv2.BORDER_CONSTANT)
    junction = (sk & (nb >= 3)).astype(np.uint8)
    n_j, j_lab, _, j_cen = cv2.connectedComponentsWithStats(junction, connectivity=8)
    g = Graph()
    node_of = {i: g.node(*j_cen[i]) for i in range(1, n_j)}
    branches = (sk & (junction == 0)).astype(np.uint8)
    n_b, b_lab = cv2.connectedComponents(branches, connectivity=8)
    groups: dict[int, list] = {}
    ys, xs = np.nonzero(branches)
    for y, x, i in zip(ys.tolist(), xs.tolist(), b_lab[ys, xs].tolist()):
        groups.setdefault(i, []).append((y, x))
    h, w = band.shape

    def at(p):
        win = j_lab[max(0, p[0] - 1):min(h, p[0] + 2), max(0, p[1] - 1):min(w, p[1] + 2)]
        ids = win[win > 0]
        return int(ids[0]) if ids.size else 0

    for pix in groups.values():
        branch = set(pix)
        ends = [p for p in pix if sum((p[0] + dy, p[1] + dx) in branch for dy, dx in _STEPS) <= 1]
        path = _trace(branch, ends[0] if ends else pix[0])
        half = float(np.median([dt[p] for p in path]))
        ja, jb = at(path[0]), at(path[-1])
        if len(path) == 1:                                   # one pixel between two junctions
            y, x = path[0]
            ids = np.unique(j_lab[max(0, y - 1):y + 2, max(0, x - 1):x + 2])
            ids = [int(i) for i in ids if i]
            ja, jb = (ids + [0, 0])[:2]
        pts = [(x, y) for y, x in path]
        a = node_of[ja] if ja else g.node(*pts[0])
        if not ends:                                         # a closed loop without a junction
            jb_node = a
        else:
            jb_node = node_of[jb] if jb else g.node(*pts[-1])
        line = np.array([g.xy[a]] + pts + [g.xy[jb_node]], np.float32).reshape(-1, 1, 2)
        poly = cv2.approxPolyDP(line, max(1.5, 0.5 * half), False)[:, 0, :]
        if len(poly) == 2 and a == jb_node:
            mid = line[len(line) // 2][0]
            poly = np.array([poly[0], mid, poly[1]])
        prev = a
        for v in poly[1:-1]:
            k = g.node(*v)
            g.edges.append([prev, k, half])
            prev = k
        if prev != jb_node:
            g.edges.append([prev, jb_node, half])
    return g


def tidy(g: Graph, dt: np.ndarray) -> None:
    """Removes what thinning leaves at thick corners: whiskers shorter than the wall is wide, and the short links
    between two junction points of one corner (their nodes become one)."""
    h, w = dt.shape

    def half_at(n):
        x, y = g.xy[n]
        return float(dt[min(h - 1, max(0, int(round(y)))), min(w - 1, max(0, int(round(x))))])

    for _ in range(6):
        inc = g.incident()
        whisk = [i for i, e in enumerate(g.edges)
                 if (len(inc[e[0]]) == 1) != (len(inc[e[1]]) == 1)
                 and g.length(e) <= 1.25 * half_at(e[0] if len(inc[e[0]]) > 1 else e[1]) + 2]
        if not whisk:
            break
        gone = set(whisk)
        g.edges = [e for i, e in enumerate(g.edges) if i not in gone]
    while True:
        best = None
        for e in g.edges:
            ln = g.length(e)
            if ln <= max(half_at(e[0]), half_at(e[1])) + 1 and (best is None or ln < best[0]):
                best = (ln, e)
        if best is None:
            return
        e = best[1]
        inc = g.incident()

        def weight(n):                                       # the longer walls decide where the corner is
            return sum(g.length(g.edges[i]) for i in inc[n] if g.edges[i] is not e) + 1e-6

        a, b = e[0], e[1]
        wa, wb = weight(a), weight(b)
        xy = [(g.xy[a][k] * wa + g.xy[b][k] * wb) / (wa + wb) for k in (0, 1)]
        g.merge(a, b)
        g.xy[a] = xy


# ---------------------------------------------------------------- 3. straightening
def main_angle(g: Graph) -> float:
    """Direction (degrees, 0-45 either side) most of the wall length follows; 0 for a drawing that is level."""
    hist = np.zeros(180)
    for e in g.edges:
        (ax, ay), (bx, by) = g.xy[e[0]], g.xy[e[1]]
        ln = math.hypot(bx - ax, by - ay)
        if ln > 4 * e[2]:
            hist[int(round(2 * (math.degrees(math.atan2(by - ay, bx - ax)) % 90))) % 180] += ln
    if not hist.any():
        return 0.0
    s = np.convolve(np.r_[hist[-3:], hist, hist[:3]], np.ones(5) / 5, "same")[3:-3]
    a = int(s.argmax()) / 2.0
    a = a - 90 if a > 45 else a
    return 0.0 if abs(a) <= 1.0 else a


def straighten(g: Graph) -> None:
    """Level edges share one y, upright edges one x: the nodes move, so every joint stays joined. Nodes are grouped
    edge by edge, longest first, and only while the group stays within half a wall of being level already."""
    rot = math.radians(main_angle(g))
    c, s = math.cos(rot), math.sin(rot)
    pts = [[x * c + y * s, -x * s + y * c] for x, y in g.xy]
    for axis in (1, 0):                                      # 1: level edges, 0: upright ones
        parent = list(range(len(pts)))
        lo, hi = [p[axis] for p in pts], [p[axis] for p in pts]
        num, den = [0.0] * len(pts), [0.0] * len(pts)

        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        for e in sorted(g.edges, key=g.length, reverse=True):
            a, b = e[0], e[1]
            across, along = abs(pts[a][axis] - pts[b][axis]), abs(pts[a][1 - axis] - pts[b][1 - axis])
            tol = max(2.0, 0.8 * e[2])
            if along <= across or (across > tol and math.degrees(math.atan2(across, along)) > 3.0):
                continue
            mid, ln = (pts[a][axis] + pts[b][axis]) / 2, max(along, 1e-6)
            ra, rb = find(a), find(b)
            if ra != rb:
                nlo, nhi = min(lo[ra], lo[rb]), max(hi[ra], hi[rb])
                if nhi - nlo > max(3.0, 1.2 * e[2], across + 1e-6):
                    continue
                parent[rb] = ra
                lo[ra], hi[ra] = nlo, nhi
                num[ra] += num[rb]
                den[ra] += den[rb]
            num[ra] += mid * ln
            den[ra] += ln
        for i in range(len(pts)):
            r = find(i)
            if den[r] > 0:
                pts[i][axis] = num[r] / den[r]
    g.xy = [[x * c - y * s, x * s + y * c] for x, y in pts]


# ---------------------------------------------------------------- 4-5. walls and their openings
def wall_chains(g: Graph) -> list[list[int]]:
    """Edges that run on in one line with about the same thickness form one wall: node lists, in order."""
    inc = g.incident()

    def vec(e, n):
        o = e[1] if e[0] == n else e[0]
        v = np.array(g.xy[o]) - np.array(g.xy[n])
        return v / max(float(np.hypot(*v)), 1e-9)

    nxt: dict[tuple[int, int], int] = {}
    for n, es in inc.items():
        pairs = []
        for i, x in enumerate(es):
            for y in es[i + 1:]:
                ex, ey = g.edges[x], g.edges[y]
                cosang = float(-vec(ex, n) @ vec(ey, n))
                ratio = max(ex[2], ey[2]) / max(min(ex[2], ey[2]), 1e-6)
                if cosang > math.cos(math.radians(3)) and ratio < 1.6:
                    pairs.append((-cosang, x, y))
        used = set()
        for _, x, y in sorted(pairs):
            if x not in used and y not in used:
                used |= {x, y}
                nxt[(x, n)], nxt[(y, n)] = y, x
    out, seen = [], set()
    for i, e in enumerate(g.edges):
        if i in seen:
            continue
        seen.add(i)
        chain = [e[0], e[1]]
        edges = [i]
        for head in (False, True):
            cur, n = i, chain[0] if head else chain[-1]
            while (cur, n) in nxt and nxt[(cur, n)] not in seen:
                cur = nxt[(cur, n)]
                seen.add(cur)
                q = g.edges[cur]
                n = q[1] if q[0] == n else q[0]
                chain.insert(0, n) if head else chain.append(n)
                edges.append(cur)
        out.append((chain, edges))
    return out


def read_openings(a, b, half: float, labels: np.ndarray, ppm: float) -> list[dict]:
    """Stretches of the wall a-b that the model labels door or window, with how sure it is."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    ln = float(np.hypot(*(b - a)))
    if ln < 2:
        return []
    u = (b - a) / ln
    nrm = np.array([-u[1], u[0]])
    ts = np.arange(0.0, ln, 1.0)
    r = max(2, int(round(half + 1)))
    offs = np.arange(-r, r + 1)
    p = a + ts[:, None, None] * u + offs[None, :, None] * nrm
    h, w = labels.shape
    v = labels[np.clip(np.rint(p[..., 1]).astype(int), 0, h - 1), np.clip(np.rint(p[..., 0]).astype(int), 0, w - 1)]
    n = np.stack([np.isin(v, (WALL, COLUMN)).sum(1), (v == DOOR).sum(1), (v == WINDOW).sum(1)], 1).astype(float)
    k = max(1, int(round(0.1 * ppm)))                        # smooth over 0.2 m
    ker = np.ones(2 * k + 1)
    n = np.stack([np.convolve(n[:, i], ker)[k:k + len(ts)] for i in range(3)], 1)   # also for walls shorter than that
    kind = np.where(n.sum(1) > 0, n.argmax(1), -1)
    out, i = [], 0
    while i < len(kind):
        j = i
        while j < len(kind) and kind[j] == kind[i]:
            j += 1
        if kind[i] in (1, 2):
            out.append({"kind": "door" if kind[i] == 1 else "window", "t0": float(ts[i]), "t1": float(ts[j - 1] + 1),
                        "share": float((n[i:j, kind[i]] / n[i:j].sum(1)).mean())})
        i = j
    return out


# ---------------------------------------------------------------- all together
def rebuild(labels: np.ndarray, ppm: float, *, gray: np.ndarray | None = None, min_room_m2: float = 1.0) -> dict:
    """Walls, openings, rooms and columns in pixels of `labels`. ppm: pixels per metre (an estimate is enough).
    gray: the drawing itself, same size, dark ink on white; without it beam lines cannot be told from walls."""
    from shapely.geometry import LineString, Polygon
    from shapely.ops import polygonize, unary_union

    beams = []
    if gray is not None:
        labels, beams = drop_beams(labels, gray, ppm)
    band, columns = boundary(labels, ppm)
    dt = cv2.distanceTransform(band, cv2.DIST_L2, 5)
    solid = np.isin(labels, (WALL, COLUMN)).astype(np.uint8)
    dt_wall = cv2.distanceTransform(cv2.bitwise_and(band, cv2.morphologyEx(solid, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))),
                                    cv2.DIST_L2, 5)
    g = trace_graph(band)
    tidy(g, dt)
    straighten(g)
    tidy(g, dt)
    joined = close_gaps(g, labels, ppm)
    walls, openings = [], []
    for chain, edges in wall_chains(g):
        bridge = [frozenset(q) for q in zip(chain, chain[1:]) if frozenset(q) in joined]
        a, b = g.xy[chain[0]], g.xy[chain[-1]]
        ln = math.hypot(b[0] - a[0], b[1] - a[1])
        if ln < 1:
            continue
        # thickness of THIS wall: its solid pixels, else the band (a glass side)
        ts = np.linspace(0, 1, max(3, int(ln)))
        px = np.clip(np.rint(a[0] + (b[0] - a[0]) * ts).astype(int), 0, dt.shape[1] - 1)
        py = np.clip(np.rint(a[1] + (b[1] - a[1]) * ts).astype(int), 0, dt.shape[0] - 1)
        d = cv2.dilate(dt_wall, np.ones((3, 3), np.uint8))[py, px] if ln < 1 else dt_wall[py, px]
        d = d[d > 0.5]
        half = float(np.median(d)) if len(d) >= 3 else float(np.median([g.edges[i][2] for i in edges]))
        wi = len(walls)
        walls.append({"a": list(a), "b": list(b), "thicknessPx": max(1.0, 2 * half - 0.5), "nodes": chain, "flags": [],
                      "joined": [[list(g.xy[i]) for i in q] for q in bridge]})
        u = ((b[0] - a[0]) / ln, (b[1] - a[1]) / ln)
        for o in read_openings(a, b, half, labels, ppm):
            o.update(wall=wi, start=[a[0] + u[0] * o["t0"], a[1] + u[1] * o["t0"]],
                     end=[a[0] + u[0] * o["t1"], a[1] + u[1] * o["t1"]], widthM=(o["t1"] - o["t0"]) / ppm, flags=[])
            if o["widthM"] < 0.5:
                o["flags"].append("narrower than 0.5 m")
            if o["share"] < 0.5:
                o["flags"].append("the model is not sure")
            openings.append(o)
    rooms = []
    for f in polygonize(unary_union([LineString([g.xy[e[0]], g.xy[e[1]]]) for e in g.edges if g.length(e) > 0])):
        m2 = f.area / ppm ** 2
        if m2 < min_room_m2:
            continue
        inner = _inside(f, band)
        r = {"polygon": [list(p) for p in f.exterior.coords[:-1]], "areaM2": m2, "netAreaM2": inner / ppm ** 2, "flags": [],
             "holes": [[list(p) for p in q.coords[:-1]] for q in f.interiors]}
        if inner < 0.25 * f.area:
            r["flags"].append("mostly wall: a cavity, not a room")
        rooms.append(r)
    flag_yards(rooms, labels, ppm)
    flag_outside(walls, openings, rooms, ppm)
    return {"walls": walls, "openings": openings, "rooms": rooms, "columns": columns, "beams": beams, "graph": g}


def drop_beams(labels: np.ndarray, gray: np.ndarray, ppm: float) -> tuple[np.ndarray, list[dict]]:
    """Beam and grid lines run from column to column, drawn much fainter than the walls. Only a line that is both,
    inside a grid of equal columns (three or more each way), is taken out (set to floor); it is reported in the second value."""
    solid = np.isin(labels, (WALL, COLUMN)).astype(np.uint8)
    k = max(3, int(round(0.5 * ppm)))
    n, _, st, cen = cv2.connectedComponentsWithStats(cv2.morphologyEx(solid, cv2.MORPH_OPEN, np.ones((k, k), np.uint8)))
    cols = [(cen[i], max(st[i, 2], st[i, 3]) / 2) for i in range(1, n)
            if max(st[i, 2], st[i, 3]) <= 1.6 * ppm and max(st[i, 2], st[i, 3]) <= 1.7 * min(st[i, 2], st[i, 3])]
    ink = 255 - gray.astype(np.int16)
    sk = skeletonize(np.isin(labels, (WALL, DOOR, WINDOW)))
    dark = cv2.dilate(np.clip(ink, 0, 255).astype(np.uint8), np.ones((5, 5), np.uint8))[sk]
    if len(cols) < 3 or not dark.size:
        return labels, []
    ref = float(np.percentile(dark, 75))

    def rows_of(ax, cols):
        rows: list[list[int]] = []
        for i in sorted(range(len(cols)), key=lambda i: cols[i][0][1 - ax]):
            if rows and abs(cols[i][0][1 - ax] - np.mean([cols[j][0][1 - ax] for j in rows[-1]])) <= 0.3 * ppm:
                rows[-1].append(i)
            else:
                rows.append([i])
        return [sorted(q, key=lambda i: cols[i][0][ax]) for q in rows if len(q) >= 3]

    # the columns of one grid are of one size: take the size that gives the largest grid
    tol, best = max(1.5, 0.05 * ppm), None
    for size in np.unique([round(c[1] / tol) * tol for c in cols]):
        some = [c for c in cols if abs(c[1] - size) <= tol]
        rows = [rows_of(0, some), rows_of(1, some)]
        grid = {i for q in rows[0] for i in q} & {i for q in rows[1] for i in q}
        if best is None or len(grid) > len(best[2]):
            best = (some, rows, grid)
    cols, rows, grid = best
    out, beams, bays = labels.copy(), [], 0
    r = max(2, int(round(0.4 * ppm)))
    for ax in (0, 1):                                         # rows along x, then along y; never the outermost row
        for row in [q for q in rows[ax] if len(grid & set(q)) >= 3][1:-1]:
            for i, j in zip(row, row[1:]):
                a, b = cols[i], cols[j]
                s, e = int(a[0][ax] + a[1] + 2), int(b[0][ax] - b[1] - 2)
                if not {i, j} & grid or not 2 * ppm <= e - s <= 15 * ppm:
                    continue
                bays += 1
                m = int(round((a[0][1 - ax] + b[0][1 - ax]) / 2))
                box = (slice(max(0, m - r), m + r + 1), slice(s, e))
                box = box if ax == 0 else box[::-1]
                part = out[box]
                hit = np.isin(part, (WALL, DOOR, WINDOW))
                wide = (slice(max(0, m - int(ppm)), m + int(ppm) + 1), slice(s, e))   # a wall that crosses the row
                across = np.isin(out[wide if ax == 0 else wide[::-1]], (WALL, DOOR, WINDOW)).mean(axis=ax) > 0.85   # is kept
                along = hit.any(axis=ax) & ~across
                if along.mean() < 0.3 or np.median(ink[box].max(axis=ax)[along]) >= 0.6 * ref:
                    continue
                part[hit & (~across[None, :] if ax == 0 else ~across[:, None])] = 4
                beams.append({"a": [s, m] if ax == 0 else [m, s], "b": [e, m] if ax == 0 else [m, e]})
    # beams fill the grid; a few faint lines on it are light partitions or glass, and stay
    return (out, beams) if bays >= 6 and len(beams) >= 0.5 * bays else (labels, [])


def close_gaps(g: Graph, labels: np.ndarray, ppm: float, longest_m: float = 3.5) -> set:
    """Joins a loose wall end to the wall that goes on in the same line, but only where the space beside the gap is not
    closed anyway: an opening inside a room is left as it is. A join that closes no floor is undone. Returns the joins (pairs of nodes)."""
    from shapely import STRtree
    from shapely.geometry import LineString, Point
    from shapely.ops import polygonize, unary_union

    joined: set = set()
    inc = g.incident()

    def heading(n, i):
        """Direction in which the wall of edge i arrives at node n, over about a metre of it, and that length."""
        at, cur, seen = n, i, {i}
        while True:
            e = g.edges[cur]
            at = e[1] if e[0] == at else e[0]
            v = np.array(g.xy[n]) - np.array(g.xy[at])
            ln = float(np.hypot(*v))
            if ln >= ppm or ln == 0:
                break
            best = None
            for j in inc[at]:
                if j not in seen:
                    q = g.edges[j]
                    w = np.array(g.xy[at]) - np.array(g.xy[q[1] if q[0] == at else q[0]])
                    c = float(w @ v) / max(float(np.hypot(*w)) * ln, 1e-9)
                    if c > 0.94 and (best is None or c > best[0]):
                        best = (c, j)
            if best is None:
                break
            cur = best[1]
            seen.add(cur)
        return (n, v / ln, ln) if ln >= 0.8 * ppm else None

    # loose ends first; a corner or junction whose wall runs on away from the gap may be the other side of it
    ends = [q for n, es in inc.items() if len(es) == 1 for q in [heading(n, es[0])] if q]
    loose = len(ends)
    ends += [q for n, es in inc.items() if len(es) > 1 for i in es for q in [heading(n, i)] if q]
    lines = [LineString([g.xy[e[0]], g.xy[e[1]]]) for e in g.edges if g.length(e) > 0]
    pairs = []
    for i, (n, u, l1) in enumerate(ends[:loose]):
        for m, w, l2 in ends[i + 1:]:
            d = np.array(g.xy[m]) - np.array(g.xy[n])
            gap = float(np.hypot(*d))
            if not 0 < gap <= longest_m * ppm or l1 + l2 < gap or float(u @ w) > -0.98:
                continue
            if float(u @ d) > 0 and abs(float(u[0] * d[1] - u[1] * d[0])) <= max(3.0, 0.25 * ppm):
                pairs.append((gap, n, m))
    if not pairs:
        return joined
    tree = STRtree(lines)
    used: set = set()
    for gap, n, m in sorted(pairs):
        if n in used or m in used:
            continue
        s = LineString([g.xy[n], g.xy[m]])
        mid, d = s.interpolate(0.5, normalized=True), (np.array(g.xy[m]) - np.array(g.xy[n])) / gap
        core = LineString([s.interpolate(0.05, normalized=True), s.interpolate(0.95, normalized=True)])
        if any(lines[i].intersects(core) for i in tree.query(core)):
            continue
        rooms = [f for f in polygonize(unary_union(lines)) if f.area >= ppm * ppm]
        off = 0.3 * ppm
        sides = [Point(mid.x - q * off * d[1], mid.y + q * off * d[0]) for q in (1, -1)]
        if all(any(f.contains(p) for f in rooms) for p in sides):
            continue
        g.edges.append([n, m, 1.0])
        lines.append(s)
        used |= {n, m}
        joined.add(frozenset((n, m)))
    floors = [f for f in polygonize(unary_union(lines)) if f.area >= ppm * ppm and _inside(f, labels != 4) >= 0.35 * f.area]
    for q in list(joined):
        n, m = tuple(q)
        s = LineString([g.xy[n], g.xy[m]])
        beside = sum(f.boundary.intersection(s.buffer(1)).length > 0.5 * s.length for f in floors)
        if beside != 1:                                      # 0: closes no floor; 2: an opening inside the building
            joined.discard(q)
            g.edges = [e for e in g.edges if frozenset(e[:2]) != q]
    return joined


def flag_yards(rooms: list[dict], labels: np.ndarray, ppm: float) -> None:
    """Spaces along the outer edge that the model does not see as floor (planting, paving, yards) are no rooms.
    A space with other rooms all round is never judged by this. Repeated, as a yard may lie outside another."""
    from shapely.geometry import Polygon
    from shapely.ops import unary_union

    polys = [Polygon(r["polygon"], r["holes"]).buffer(0) for r in rooms]
    share = []
    for p in polys:
        area = max(p.area, 1.0)
        share.append([_inside(p, labels != k) / area for k in (0, 4, 15)])
    for _ in range(5):
        live = [i for i, r in enumerate(rooms) if not r["flags"]]
        if not live:
            return
        whole = unary_union([polys[i].buffer(1) for i in live])
        rim = unary_union([Polygon(q.exterior) for q in getattr(whole, "geoms", [whole])]).boundary.buffer(3)
        found = False
        for i in live:
            bg, floor, void = share[i]
            if not ((bg > 0.2 and floor < 0.35) or void > 0.5):
                continue
            if polys[i].exterior.intersection(rim).length >= 0.25 * polys[i].exterior.length:
                rooms[i]["flags"].append("at the outer edge and not floor: a yard, planting or background")
                found = True
        if not found:
            return


def flag_outside(walls: list[dict], openings: list[dict], rooms: list[dict], ppm: float) -> None:
    """Flags lines that close no room and lie outside the building (leader arrows, dimension lines, site lines), and
    rooms apart from it. The building is every group of touching rooms at least a tenth as large as the largest."""
    from shapely.geometry import LineString, Point, Polygon
    from shapely.ops import unary_union

    if not rooms:
        return
    polys = [Polygon(r["polygon"], r["holes"]).buffer(0) for r in rooms]
    groups = unary_union([p.buffer(1) for p in polys])
    groups = list(getattr(groups, "geoms", [groups]))
    top = max(q.area for q in groups)
    building = unary_union([Polygon(q.exterior) for q in groups if q.area >= 0.1 * top])
    for r, p in zip(rooms, polys):
        if not building.intersects(p.representative_point()):
            r["flags"].append("apart from the building")
    near = building.buffer(max(3.0, 0.15 * ppm))
    for w in walls:
        s = LineString([w["a"], w["b"]])
        if s.intersection(near).length < 0.5 * s.length:
            w["flags"].append("outside the building and closes no room")
    edge = unary_union([p.boundary for p in polys])
    for o in openings:
        if walls[o["wall"]]["flags"]:
            o["flags"].append("in a doubtful wall")
        elif edge.distance(Point((o["start"][0] + o["end"][0]) / 2, (o["start"][1] + o["end"][1]) / 2)) > 3:
            o["flags"].append("in a wall end that separates nothing")


def _inside(f, band) -> int:
    """Pixels of the face that are not set in `band` (with the walls: its net floor area)."""
    m = np.zeros(band.shape, np.uint8)
    cv2.fillPoly(m, [np.round(np.array(f.exterior.coords)).astype(np.int32)], 1)
    for q in f.interiors:
        cv2.fillPoly(m, [np.round(np.array(q.coords)).astype(np.int32)], 0)
    return int(((m > 0) & (band == 0)).sum())
