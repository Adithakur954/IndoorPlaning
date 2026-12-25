"""Reads a CAD PDF directly: its own lines on its own layers -> the label map that rebuild.py turns into walls, openings
and rooms. No model and no guessing from pixels.

A PDF exported from CAD keeps every line and, usually, the layer it was drawn on ("A-WALL", "A-DOOR-SWNG", "S-COLS").
The layer says WHAT a line is, the line says WHERE it is. When the PDF is a scan, or its layers do not say which lines
are walls, `read` returns None with the reason and the import reads the page as a picture, as before.
"""
from __future__ import annotations

import ctypes
import math
import re
from dataclasses import dataclass, field

import cv2
import numpy as np

WALL, DOOR, WINDOW, FLOOR, COLUMN = 1, 2, 3, 4, 5

# What a layer name says. Names differ between companies: words are looked for, not whole names. A layer with one of the
# _NOT words holds text, tags, sizes or lines above / below the floor, whatever else its name says.
_NOT = {"IDEN", "ANNO", "TEXT", "TXT", "DIM", "DIMS", "TAG", "TAGS", "NOTE", "NOTES", "SYMB", "TTLB", "SCHD", "GRID",
        "DEMO", "HDLN", "HIDDEN", "ABOVE", "BELOW", "BEYOND", "OVHD", "OVERHEAD", "FNDN", "NUMBER", "NO", "ELEV", "LEGEND"}
_KINDS = (
    ("door", re.compile(r"^(DOORS?|DOOR\w*|DR|DRS|TUER|PORTES?|PUERTAS?)$")),
    ("glass", re.compile(r"^(GLAZ\w*|GLASS\w*|WINDOWS?|WINDOW\w*|WIND|WIN|WDW|CURTAIN\w*|CWMG|FENSTER|FENETRES?|VENTANAS?)$")),
    ("column", re.compile(r"^(COLS?|COLUMNS?|PILLARS?|STUETZEN?|POTEAUX?)$")),
    ("wall", re.compile(r"^(\w*WALLS?|PARTITIONS?|PARTN|PRTN|WAND|WAENDE|MURS?|MUROS?|CLOISONS?)$")),
)


def layer_kind(name: str) -> str | None:
    """wall / door / glass / column, or None. "XREF$0$A-WALL" is the layer A-WALL of a linked drawing."""
    words = [w for w in re.split(r"[^A-Z0-9]+", re.split(r"\$\d+\$|\|", name.upper())[-1]) if w]
    if not words or _NOT & set(words):
        return None
    for kind, pattern in _KINDS:
        if any(pattern.match(w) for w in words):
            return kind
    return None


def choose_layers(names) -> dict[str, str]:
    """{layer: kind} of the layers to read. Where a layer also exists as "<name>-C" (what is CUT at eye level) the plain
    one shows edges seen further down (a parapet, a sill) and is left out."""
    names = {n for n in names if n}
    return {n: k for n in names if (k := layer_kind(n)) and f"{n}-C" not in names}


@dataclass
class CadPage:
    layers: dict[str, str]                                  # layer -> kind
    paths: list[dict] = field(default_factory=list)         # {"kind", "layer", "fill", "parts": [("l"|"c", points)]}
    texts: list[dict] = field(default_factory=list)


def _layer_of(raw, obj) -> str | None:
    buf, n = ctypes.create_string_buffer(1024), ctypes.c_ulong()
    for i in range(raw.FPDFPageObj_CountMarks(obj)):
        ok = raw.FPDFPageObjMark_GetParamStringValue(raw.FPDFPageObj_GetMark(obj, i), b"Name",
                                                     ctypes.cast(buf, ctypes.POINTER(raw.FPDF_WCHAR)), len(buf), n)
        if ok and n.value > 2:
            return buf.raw[: n.value - 2].decode("utf-16-le", "replace")
    return None


def _objects(raw, count, get, matrix, layer, depth=0):
    """Every object with its layer and placement, also those inside blocks (form objects)."""
    for i in range(count):
        o = get(i)
        name = _layer_of(raw, o) or layer
        m = raw.FS_MATRIX()
        if not raw.FPDFPageObj_GetMatrix(o, m):
            m.a = m.d = 1.0
        # PDF row vectors: own placement first, then the block's
        here = np.array([[m.a, m.b, 0], [m.c, m.d, 0], [m.e, m.f, 1]]) @ matrix
        if raw.FPDFPageObj_GetType(o) == raw.FPDF_PAGEOBJ_FORM:
            if depth < 8:
                yield from _objects(raw, raw.FPDFFormObj_CountObjects(o), lambda k, o=o: raw.FPDFFormObj_GetObject(o, k),
                                    here, name, depth + 1)
        else:
            yield o, name, here


def _parts(raw, path) -> list[tuple[str, np.ndarray]]:
    """Straight pieces and curves of one path, in its own coordinates."""
    out, start, cur, curve = [], None, None, []
    x, y = ctypes.c_float(), ctypes.c_float()
    for i in range(raw.FPDFPath_CountSegments(path)):
        s = raw.FPDFPath_GetPathSegment(path, i)
        raw.FPDFPathSegment_GetPoint(s, x, y)
        p, kind = (x.value, y.value), raw.FPDFPathSegment_GetType(s)
        if kind == raw.FPDF_SEGMENT_MOVETO:
            start = cur = p
        elif kind == raw.FPDF_SEGMENT_LINETO:
            out.append(("l", np.array([cur, p])))
            cur = p
        else:
            curve.append(p)
            if len(curve) == 3:
                out.append(("c", np.array([cur, *curve])))
                cur, curve = p, []
        if raw.FPDFPathSegment_GetClose(s) and start is not None and cur != start:
            out.append(("l", np.array([cur, start])))
            cur = start
    return out


def _view(raw, pg, w: int, h: int, rotate: int) -> np.ndarray:
    """Page points -> pixels of the page rendered w x h, then the quarter turn chosen by the user (3 x 3, row vectors)."""
    cx, cy = ctypes.c_int(), ctypes.c_int()
    far = 100000                                        # a big square target keeps the integer result exact enough
    corners = []
    for px, py in ((0, 0), (1000, 0), (0, 1000)):
        raw.FPDF_PageToDevice(pg, 0, 0, far, far, 0, px, py, cx, cy)
        corners.append((cx.value * w / far, cy.value * h / far))
    o_, ex, ey = (np.array(c) for c in corners)
    view = np.array([[*((ex - o_) / 1000), 0], [*((ey - o_) / 1000), 0], [*o_, 1]])
    turn = int(rotate or 0) % 360
    if turn == 90:
        view = view @ np.array([[0, 1, 0], [-1, 0, 0], [h, 0, 1.0]])
    elif turn == 180:
        view = view @ np.array([[-1, 0, 0], [0, -1, 0], [w, h, 1.0]])
    elif turn == 270:
        view = view @ np.array([[0, -1, 0], [1, 0, 0], [0, w, 1.0]])
    return view


def all_lines(path, page: int = 0, dpi: int = 200, rotate: int = 0, *, with_kinds: bool = False):
    """Every straight piece drawn on the page, whatever its layer, in pixels of the page rendered at `dpi`: (N, 2, 2).
    None for a page with no drawn lines (a scan). Used to measure wall thickness (wall_thickness.py). With
    `with_kinds`: (lines, kinds), kinds[i] the kind of line i's layer as `choose_layers` reads it ("wall", "glass",
    "door", "column"), "" on a layer of another kind, None when the PDF has no layers at all."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw

    from .preprocess import check_page

    pdf = pdfium.PdfDocument(str(path))
    try:
        pg = pdf[check_page(page, len(pdf))]
        w, h = math.ceil(pg.get_width() * dpi / 72), math.ceil(pg.get_height() * dpi / 72)
        view = _view(raw, pg, w, h, rotate)
        mode, stroke = ctypes.c_int(), ctypes.c_int()
        segs, names = [], []
        for o, name, m in _objects(raw, raw.FPDFPage_CountObjects(pg), lambda i: raw.FPDFPage_GetObject(pg, i),
                                    np.eye(3), None):
            if raw.FPDFPageObj_GetType(o) != raw.FPDF_PAGEOBJ_PATH:
                continue
            raw.FPDFPath_GetDrawMode(o, mode, stroke)
            if not mode.value and not stroke.value:
                continue                                    # a clip outline: nothing is drawn
            t = m @ view
            for k, pts in _parts(raw, o):
                if k == "l":
                    segs.append(np.c_[pts, np.ones(2)] @ t[:, :2])
                    names.append(name)
        lines = np.array(segs) if segs else None
        if not with_kinds:
            return lines
        if lines is None:
            return None, None
        chosen = choose_layers(set(names))
        layered = any(names)
        return lines, [chosen.get(n, "") if layered else None for n in names]
    finally:
        pdf.close()


def move_lines(lines: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    """A 2 x 3 picture transform applied to (N, 2, 2) segments."""
    flat = np.c_[lines.reshape(-1, 2), np.ones(lines.shape[0] * 2)] @ matrix.T
    return flat.reshape(-1, 2, 2)


def read(path, page: int = 0, dpi: int = 200, rotate: int = 0) -> tuple[CadPage | None, str]:
    """(the walls, doors, glass and columns of the page in pixels of the page rendered at `dpi`, a sentence about it).
    None when the page cannot be read this way; the sentence says why."""
    import pypdfium2 as pdfium
    import pypdfium2.raw as raw

    from .preprocess import check_page

    pdf = pdfium.PdfDocument(str(path))
    try:
        pg = pdf[check_page(page, len(pdf))]
        w, h = math.ceil(pg.get_width() * dpi / 72), math.ceil(pg.get_height() * dpi / 72)   # as pypdfium2 renders it
        found = [(o, name, m) for o, name, m in _objects(raw, raw.FPDFPage_CountObjects(pg),
                                                         lambda i: raw.FPDFPage_GetObject(pg, i), np.eye(3), None)
                 if raw.FPDFPageObj_GetType(o) == raw.FPDF_PAGEOBJ_PATH]
        if not found:
            return None, "the page holds no drawn lines (a scan or a picture)"
        layers = choose_layers({name for _, name, _ in found})
        if "wall" not in layers.values():
            return None, ("its lines are on layers, but no layer name says which lines are walls"
                          if any(name for _, name, _ in found) else "its lines carry no layer names")

        view = _view(raw, pg, w, h, rotate)
        out = CadPage(layers)
        mode, stroke = ctypes.c_int(), ctypes.c_int()
        for o, name, m in found:
            if name not in layers:
                continue
            raw.FPDFPath_GetDrawMode(o, mode, stroke)
            if not mode.value and not stroke.value:
                continue                                    # a clip outline: nothing is drawn
            t = m @ view
            parts = [(k, np.c_[p, np.ones(len(p))] @ t[:, :2]) for k, p in _parts(raw, o)]
            if parts:
                out.paths.append({"kind": layers[name], "layer": name, "fill": bool(mode.value), "parts": parts})
        return out, "read from the layers " + ", ".join(sorted(layers))
    finally:
        pdf.close()


def move(cad: CadPage, matrix: np.ndarray) -> None:
    """Applies a 2 x 3 picture transform (resize, straightening) to every point."""
    for p in cad.paths:
        p["parts"] = [(k, np.c_[q, np.ones(len(q))] @ matrix.T) for k, q in p["parts"]]


def _bezier(p: np.ndarray, n: int = 24) -> np.ndarray:
    t = np.linspace(0, 1, n)[:, None]
    return (1 - t) ** 3 * p[0] + 3 * (1 - t) ** 2 * t * p[1] + 3 * (1 - t) * t * t * p[2] + t ** 3 * p[3]


# ---------------------------------------------------------------- doors
def _swings(cad: CadPage, ppm: float) -> list[tuple[np.ndarray, np.ndarray, np.ndarray]]:
    """(hinge, end, end) of every door swing: an arc of 60-120 degrees with the radius of a door leaf. The arc may be a
    curve or a chain of short lines."""
    chains, bits = [], []                                   # an arc may also be cut into little curves or lines
    for p in cad.paths:
        if p["kind"] != "door":
            continue
        cur = []
        for kind, q in p["parts"]:
            pts = _bezier(q) if kind == "c" else q
            if 0 < np.hypot(*(pts[0] - pts[-1])) < (3.0 if kind == "c" else 0.35) * ppm:
                bits.append(list(pts))
            if cur and np.hypot(*(cur[-1] - pts[0])) < 0.02 * ppm:
                cur.extend(pts[1:])
            else:
                chains.append(cur)
                cur = list(pts)
            if kind == "c":
                chains.append(list(pts))                    # a curve on its own, whatever it is joined to
        chains.append(cur)
    chains = [c for c in chains if len(c) >= 6] + _join(bits, 0.02 * ppm)
    out = []
    for c in chains:
        c = np.array(c)
        if len(c) < 6:
            continue
        A = np.c_[2 * c, np.ones(len(c))]
        sol, *_ = np.linalg.lstsq(A, (c ** 2).sum(1), rcond=None)
        centre = sol[:2]
        r = math.sqrt(max(0.0, sol[2] + centre @ centre))
        off = np.abs(np.hypot(*(c - centre).T) - r).max()
        turn = np.unwrap(np.arctan2(*(c - centre).T[::-1]))
        if 0.5 * ppm < r < 2.0 * ppm and off < max(0.02 * ppm, 0.6) and 60 <= math.degrees(abs(turn[-1] - turn[0])) <= 120:
            if not any(np.hypot(*(centre - q[0])) < 0.15 * ppm and
                       min(np.hypot(*(c[0] - q[k])) + np.hypot(*(c[-1] - q[3 - k])) for k in (1, 2)) < 0.3 * ppm for q in out):
                out.append((centre, c[0], c[-1]))
    return out


def _join(bits: list, tol: float) -> list[list]:
    """Chains of short pieces that meet end to end and run on without a sharp corner."""
    out, ends = [], {}
    key = lambda p: (int(round(p[0] / tol)), int(round(p[1] / tol)))
    for i, b in enumerate(bits):
        for e in (0, -1):
            ends.setdefault(key(b[e]), []).append(i)
    used = set()

    def nxt(chain, i):
        p, v = chain[-1], chain[-1] - chain[-2]
        x, y = key(p)
        for dx in (0, -1, 1):
            for dy in (0, -1, 1):
                for j in ends.get((x + dx, y + dy), ()):
                    if j in used or j == i:
                        continue
                    q = bits[j]
                    if np.hypot(*(q[0] - p)) > np.hypot(*(q[-1] - p)):
                        q = q[::-1]
                    d = q[1] - q[0]
                    if np.hypot(*(q[0] - p)) <= 2 * tol and v @ d > 0.7 * np.hypot(*v) * np.hypot(*d):
                        return j, q
        return None

    for i, b in enumerate(bits):
        if i in used:
            continue
        used.add(i)
        chain = list(b)
        for _ in range(2):
            while (more := nxt(chain, i)) is not None:
                used.add(more[0])
                chain.extend(more[1][1:])
            chain.reverse()
        out.append(chain)
    return out


def _leaves(cad: CadPage, wall: np.ndarray, k: float, ppm: float) -> list[tuple[np.ndarray, np.ndarray]]:
    """The doorway of every swing: from the hinge to the end of the arc that lies in line with the wall. Two leaves that
    meet are one double door."""
    h, w = wall.shape
    r = max(1, int(round(0.15 * ppm * k)))
    near = cv2.blur(wall.astype(np.float32), (2 * r + 1, 2 * r + 1))

    def hit(p):
        x, y = int(round(p[0] * k)), int(round(p[1] * k))
        return float(near[y, x]) if 0 <= x < w and 0 <= y < h else 0.0

    leaves = []
    for hinge, a, b in _swings(cad, ppm):
        score = []
        for tip in (a, b):
            u = (tip - hinge) / max(np.hypot(*(tip - hinge)), 1e-6)
            steps = [s * ppm for s in (0.2, 0.3, 0.45)]
            score.append(max(hit(hinge - u * s) for s in steps) + 0.5 * max(hit(tip + u * s) for s in steps))
        if max(score) > 0.05:
            leaves.append((hinge, (a, b)[int(np.argmax(score))]))
    out, used = [], set()
    for i, (hinge, tip) in enumerate(leaves):
        if i in used:
            continue
        pair = [j for j in range(i + 1, len(leaves)) if j not in used and np.hypot(*(leaves[j][1] - tip)) < 0.25 * ppm]
        if pair:
            used.add(pair[0])
            out.append((hinge, leaves[pair[0]][0]))
        else:
            out.append((hinge, tip))
    return out


# ---------------------------------------------------------------- the label map
def labels(cad: CadPage, shape: tuple[int, int], ppm: float, k: float = 1.0) -> tuple[np.ndarray, dict]:
    """Label map (the model's classes) of a picture of `shape`, k times finer, and what was drawn on it."""
    h, w = int(round(shape[0] * k)), int(round(shape[1] * k))
    unit = ppm * k                                          # pixels of the map per metre
    lines = {n: np.zeros((h, w), np.uint8) for n in ("wall", "glass", "column", "door")}
    sub = 4                                                 # quarter-pixel positions
    for p in cad.paths:
        m, whole = lines[p["kind"]], []
        for kind, q in p["parts"]:
            pts = np.round((_bezier(q) if kind == "c" else q) * k * 2 ** sub).astype(np.int32)
            cv2.polylines(m, [pts], False, 1, 1, cv2.LINE_8, sub)
            whole.append(pts)
        if p["fill"] and p["kind"] != "door":
            cv2.fillPoly(m, [np.concatenate(whole)], 1, cv2.LINE_8, sub)
    square = lambda m: np.ones((2 * int(round(m * unit / 2)) + 1,) * 2, np.uint8)

    wall = _solid(lines["wall"], unit)
    wall = cv2.morphologyEx(wall, cv2.MORPH_CLOSE, square(0.2))
    column = _fill(cv2.morphologyEx(lines["column"], cv2.MORPH_CLOSE, square(0.1)), 1e9)
    glass = cv2.morphologyEx(lines["glass"], cv2.MORPH_CLOSE, square(0.15))
    out = np.zeros((h, w), np.uint8)
    out[glass > 0] = WINDOW
    doors = _leaves(cad, wall | column | glass, k, ppm)
    at = lambda p: tuple(int(round(v * k)) for v in p)
    gate, clear = np.zeros((h, w), np.uint8), np.zeros((h, w), np.uint8)
    for a, b in doors:
        cv2.line(gate, at(a), at(b), 1, max(3, int(round(0.2 * unit))))
        n = (b - a) / max(np.hypot(*(b - a)), 1e-6)         # a sill or frame line drawn across the doorway is no wall
        side, inset = np.array([-n[1], n[0]]) * 0.2 * ppm, n * 0.12 * ppm
        cv2.fillPoly(clear, [np.array([at(a + inset + side), at(b - inset + side), at(b - inset - side), at(a + inset - side)])], 1)
    out[gate > 0] = DOOR
    out[column > 0] = COLUMN
    out[(wall > 0) & (clear == 0)] = WALL
    out[(wall > 0) & (clear > 0)] = DOOR
    # inside the building: what cannot be reached from the edge of the sheet once gaps of a door's width are shut
    shut = cv2.copyMakeBorder((out > 0).astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_CONSTANT)
    f = max(1, int(round(unit / 8)))                        # a coarse copy is enough for this
    small = cv2.dilate(cv2.resize(shut * 255, None, fx=1 / f, fy=1 / f, interpolation=cv2.INTER_AREA), np.ones((3, 3), np.uint8)) > 0
    small = cv2.morphologyEx(small.astype(np.uint8), cv2.MORPH_CLOSE,
                             cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * int(round(1.25 * unit / f)) + 1,) * 2))
    _, lab = cv2.connectedComponents(1 - small, connectivity=4)
    outside = np.isin(lab, np.setdiff1d(np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]]), [0]))
    inside = cv2.resize((~outside).astype(np.uint8), (w + 2, h + 2), interpolation=cv2.INTER_NEAREST)[1:-1, 1:-1] > 0
    out[inside & (out == 0)] = FLOOR
    return out, {"doors": len(doors), "wallPx": int((wall > 0).sum())}


def _fill(m: np.ndarray, largest: float) -> np.ndarray:
    """Closed outlines (up to `largest` pixels) filled."""
    n, lab, st, _ = cv2.connectedComponentsWithStats(1 - m, connectivity=4)
    edge = np.unique(np.r_[lab[0], lab[-1], lab[:, 0], lab[:, -1]])
    take = st[:, cv2.CC_STAT_AREA] <= largest
    take[edge] = take[0] = False
    out = m.copy()
    out[take[lab]] = 1
    return out


def _solid(m: np.ndarray, unit: float) -> np.ndarray:
    """A wall drawn as an outline is filled: a closed space nowhere wider than 0.6 m lies inside a wall."""
    n, lab, st, _ = cv2.connectedComponentsWithStats(1 - m, connectivity=4)
    if n < 2:
        return m
    dt = cv2.distanceTransform(1 - m, cv2.DIST_L2, 5)
    widest = np.zeros(n, np.float32)
    np.maximum.at(widest, lab.ravel(), dt.ravel())
    take = widest <= 0.3 * unit
    take[0] = False
    out = m.copy()
    out[take[lab]] = 1
    return out
