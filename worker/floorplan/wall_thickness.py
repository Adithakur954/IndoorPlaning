"""Wall thickness from the drawing itself (vector PDF): the distance between the two faces of each wall.

A CAD drawing draws a wall as its two face lines, exactly placed; between them it may be filled, hatched, empty or
have the wall's axis drawn down the middle. The PDF keeps those lines exact, so the thickness is read from them, not
from pixels. For each wall, with its centre line from the reconstruction (which may be off by part of the thickness):

1. Stations (the PDF's lines; method "faces"). Every STATION_M along the wall (not within END_SKIP_M of its ends,
   where other walls join) the straight lines parallel to it (within 2 degrees) that are drawn at that station are
   taken: lines within SAME_FACE_M are one face (a thick stroke's two edges), a line in the middle of two others
   (within AXIS_M) is a drawn axis and dropped, and the nearest face on each side of the centre line are the wall's
   faces. Stations with nothing drawn (a door, an opening) are skipped. The thickness is the one most stations agree
   on (within AGREE_M = 1 cm), face centre to face centre as a CAD drawing dimensions it. Confidence: the share of
   stations that agree, and whether they agree along enough of the wall (MIN_RUN_M, or 60 % of a short piece).
   A wall whose faces step (two thicknesses each held MIN_RUN_M) is given its steps and a low confidence: one
   thickness would be wrong for part of it, so it is for review, not for automatic use.
2. Band (the picture; method "band"), only when the lines give no sure answer on a wall of at least MIN_WALL_M: the
   page's darkness averaged along the wall at every offset across it; the dark run around the centre line, edges at
   half their stroke's darkness, snapped to a face line nearby, and only with empty paper just outside it.
3. Runs (method "run"): a piece not measured on its own that continues a measured wall in line takes its faces
   only when both of those face lines are drawn along the piece.

When an expected thickness is known, the answer must be within 0.5-2.2 x of it.

The answer is the value as drawn (not rounded to a standard size), with a confidence; the caller uses it only at
USE_CONFIDENCE or more and keeps what it had otherwise. Units: any, the same for walls and lines; `per_m` units in a
metre; `image_scale` picture pixels per unit.
"""
from __future__ import annotations

import math

import numpy as np

PARALLEL_SIN = math.sin(math.radians(2.0))
MIN_FACE_COVER = 0.4       # share of the wall a face runs along
MAX_THICKNESS_M = 1.0
MIN_THICKNESS_M = 0.04
SAME_FACE_M = 0.02         # lines this close in offset are one face (the two edges of a thick stroke)
SEARCH_M = 0.75            # how far either side of the centre line the wall is looked for
MIN_WALL_M = 1.0          # shorter pieces sit between junctions and columns: a profile there crosses other walls,
                          # so they are measured from their face lines only
MIN_PIECE_M = 0.3         # nothing shorter is measured at all
RUN_ANGLE_SIN = 0.035     # a piece continues a measured wall's run: within 2 degrees of it ...
RUN_OFFSET_M = 0.03       # ... its centre line within 3 cm of the run's ...
RUN_GAP_M = 0.5           # ... and its end within this of the measured wall's
PAPER = 20.0               # darkness (0-255) of empty paper, at most
NEAR_CENTRE_M = 0.15       # the band must start this close to the centre line
GAP_M = 0.03               # white gaps bridged inside a band
OUTSIDE_M = 0.12           # width of the strips read outside each edge
USE_CONFIDENCE = 0.6       # a measurement is used only this sure (else the caller keeps its own value)
SNAP_M = 0.05              # a band edge takes the face line this far outside it
INSIDE_M = 0.1             # ... or this far inside it
EDGE_M = 0.06              # the stroke at a band edge is looked for this far inside it


def _union(intervals: list[tuple[float, float]]) -> float:
    total, end = 0.0, -math.inf
    for lo, hi in sorted(intervals):
        if hi <= end:
            continue
        total += hi - max(lo, end)
        end = hi
    return total


def _profile(image: np.ndarray, scale: float, a, u, n, length: float, offsets: np.ndarray, per_m: float) -> np.ndarray:
    """Mean darkness at each offset across the wall, along its middle 80 %."""
    h, w = image.shape
    s = np.arange(0.1 * length, 0.9 * length, max(1.0 / scale, 0.05 * per_m))
    if not len(s):
        s = np.array([length / 2])
    pts = a + s[:, None, None] * u + offsets[None, :, None] * n
    x = np.clip(np.rint(pts[..., 0] * scale).astype(int), 0, w - 1)
    y = np.clip(np.rint(pts[..., 1] * scale).astype(int), 0, h - 1)
    return 255.0 - image[y, x].mean(axis=0)


def _faces(p, q, unit, mid, a, u, n, length, per_m) -> list[dict]:
    """Face lines along one wall: offset and the share of the wall they run along."""
    parallel = np.abs(unit[:, 0] * u[1] - unit[:, 1] * u[0]) <= PARALLEL_SIN
    off = (mid - a) @ n
    near = parallel & (np.abs(off) <= SEARCH_M * per_m)
    if not near.any():
        return []
    s0, s1 = (p[near] - a) @ u, (q[near] - a) @ u
    lo, hi = np.clip(np.minimum(s0, s1), 0, length), np.clip(np.maximum(s0, s1), 0, length)
    offs = off[near]
    faces: list[dict] = []
    for i in np.argsort(offs):
        if hi[i] - lo[i] <= 0:
            continue
        if faces and offs[i] - faces[-1]["last"] <= SAME_FACE_M * per_m:
            f = faces[-1]
        else:
            f = {"offs": [], "spans": [], "last": offs[i]}
            faces.append(f)
        f["offs"].append(offs[i])
        f["spans"].append((lo[i], hi[i]))
        f["last"] = offs[i]
    for f in faces:
        f["cover"] = _union(f["spans"]) / length
        f["at"] = (min(f["offs"]) + max(f["offs"])) / 2
    return [f for f in faces if f["cover"] >= MIN_FACE_COVER]


STATION_M = 0.05           # the PDF method measures across the wall every 5 cm along it ...
END_SKIP_M = 0.08          # ... except this close to its ends (junctions)
AXIS_M = 0.01              # a line this close to the middle of two others is a drawn axis, not a face
AGREE_M = 0.01             # measurements within 1 cm of each other are the same thickness
CAVITY_M = 0.35            # both faces with another wall line this close beyond them: two walls and a gap, not one
MIN_RUN_M = 1.0            # a thickness held this far along the wall is a run of its own (a wall that steps); a
                           # column the wall passes is shorter


def _stations(p, q, unit, mid, a, u, n, length, per_m, axes: bool = True) -> dict | None:
    """The PDF's own lines, measured across the wall every STATION_M: at each station the lines drawn there (double
    strokes merged, an axis drawn down the middle dropped), and the nearest one each side of the wall's centre line
    are its faces. Returns the thickness most stations agree on, with the share and length that agree, and the runs
    of each thickness held at least MIN_RUN_M (more than one: the wall steps)."""
    parallel = np.abs(unit[:, 0] * u[1] - unit[:, 1] * u[0]) <= PARALLEL_SIN
    off = (mid - a) @ n
    near = parallel & (np.abs(off) <= SEARCH_M * per_m)
    if not near.any():
        return None
    s0, s1 = (p[near] - a) @ u, (q[near] - a) @ u
    lo, hi, offs = np.minimum(s0, s1), np.maximum(s0, s1), off[near]
    step = STATION_M * per_m
    skip = min(END_SKIP_M * per_m, 0.25 * length)
    stations = np.arange(skip, length - skip + 1e-9, step) if length > 2 * skip else np.array([length / 2])
    same, axis, agree = SAME_FACE_M * per_m, AXIS_M * per_m, AGREE_M * per_m
    found = []                                   # (station, thickness, centre)
    cavity = 0
    for s in stations:
        o = np.sort(offs[(lo <= s) & (hi >= s)])
        if len(o) < 2:
            continue
        groups, cur = [], [o[0]]
        for x in o[1:]:
            if x - cur[-1] <= same:
                cur.append(x)
            else:
                groups.append(cur)
                cur = [x]
        groups.append(cur)
        if axes:                                  # no layers: a line in the middle of two others is a drawn axis
            mids = [(g[0] + g[-1]) / 2 for g in groups]
            groups = [g for k, g in enumerate(groups)
                      if not (0 < k < len(groups) - 1 and abs((mids[k - 1] + mids[k + 1]) / 2 - mids[k]) <= axis
                              and mids[k + 1] - mids[k - 1] <= MAX_THICKNESS_M * per_m)]
        # a face drawn as two lines (the finish and the wall's core, or a stroke's two edges): its outer line
        left = [g for g in groups if g[0] + g[-1] < 0]
        right = [g for g in groups if g[0] + g[-1] > 0]
        reach = NEAR_CENTRE_M * per_m
        if left and right:
            pair = (left[-1][0], right[0][-1])
            if (len(left) >= 2 and left[-1][0] - left[-2][-1] <= CAVITY_M * per_m
                    and len(right) >= 2 and right[1][0] - right[0][-1] <= CAVITY_M * per_m):
                cavity += 1                       # each face could as well belong to a wall beyond it
                continue
        elif len(left) >= 2 and left[-1][-1] >= -reach:      # the centre line lies just outside the wall
            pair = (left[-2][0], left[-1][-1])
        elif len(right) >= 2 and right[0][0] <= reach:
            pair = (right[0][0], right[1][-1])
        else:
            continue
        th = pair[1] - pair[0]
        if MIN_THICKNESS_M * per_m <= th <= MAX_THICKNESS_M * per_m:
            found.append((s, th, (pair[0] + pair[1]) / 2))
    if not found:
        return {"thickness": 0.0, "centre": 0.0, "share": 0.0, "agreeLength": 0.0, "measuredLength": 0.0,
                "stations": len(stations), "steps": [], "cavity": 1.0} if cavity else None
    ths = np.array([x[1] for x in found])
    best, best_n = None, 0
    for th in ths:                                # the thickness most stations agree with (within AGREE_M)
        k = int((np.abs(ths - th) <= agree).sum())
        if k > best_n:
            best, best_n = th, k
    pick = np.abs(ths - best) <= agree
    thickness = float(np.median(ths[pick]))
    centre = float(np.median([x[2] for x, k in zip(found, pick) if k]))
    runs, cur = [], None
    for (s, th, _), k in zip(found, np.abs(ths - thickness) <= agree):
        if cur and abs(cur["th"] - th) <= agree and s - cur["to"] <= 1.5 * step:
            cur["to"] = s
            cur["vals"].append(th)
        else:
            cur = {"from": s, "to": s, "th": th, "vals": [th]}
            runs.append(cur)
    runs = [{"from": r["from"], "to": r["to"], "thickness": float(np.median(r["vals"]))} for r in runs
            if r["to"] - r["from"] + step >= MIN_RUN_M * per_m]
    steps = []
    for r in sorted(runs, key=lambda r: r["from"]):
        if not steps or abs(steps[-1]["thickness"] - r["thickness"]) > agree:
            steps.append(dict(r))
        else:
            steps[-1]["to"] = r["to"]
    return {"thickness": thickness, "centre": centre, "share": best_n / len(found),
            "agreeLength": best_n * step, "measuredLength": len(found) * step, "stations": len(stations),
            "steps": steps if len(steps) > 1 else [], "cavity": cavity / (cavity + len(found))}


def _band(prof: np.ndarray, offsets: np.ndarray, per_m: float) -> tuple[int, int] | None:
    """Indexes (lo, hi) of the drawn band around the centre line."""
    dark = prof > PAPER
    centre = int(np.argmin(np.abs(offsets)))
    step = offsets[1] - offsets[0]
    reach = int(round(NEAR_CENTRE_M * per_m / step))
    start = None
    for k in range(reach + 1):           # nearest dark offset to the centre line
        for i in (centre - k, centre + k):
            if 0 <= i < len(dark) and dark[i]:
                start = i
                break
        if start is not None:
            break
    if start is None:
        return None
    gap = int(round(GAP_M * per_m / step))
    lo = hi = start
    while True:                          # grow, bridging short white gaps
        nxt = next((j for j in range(lo - 1, max(-1, lo - 2 - gap), -1) if dark[j]), None)
        if nxt is None:
            break
        lo = nxt
    while True:
        nxt = next((j for j in range(hi + 1, min(len(dark), hi + 2 + gap)) if dark[j]), None)
        if nxt is None:
            break
        hi = nxt
    # each edge where the darkness falls to half of the stroke's (the picture's anti-aliasing blurs past the line)
    k = max(1, int(round(EDGE_M * per_m / step)))
    lo_peak = prof[lo:min(hi + 1, lo + k)].max()
    hi_peak = prof[max(lo, hi - k + 1):hi + 1].max()
    while lo < hi and prof[lo] < 0.5 * lo_peak:
        lo += 1
    while hi > lo and prof[hi] < 0.5 * hi_peak:
        hi -= 1
    return lo, hi


FACE_KINDS = ("wall",)   # a wall's faces: wall layers only (doors, windows and glass are their own things, never a wall)


def measure(walls: list[dict], lines: np.ndarray | None, per_m: float, image: np.ndarray | None = None,
            image_scale: float = 1.0, kinds: list | None = None) -> list[dict | None]:
    """walls: [{a: (x, y), b: (x, y), expected?: thickness}], lines: (N, 2, 2) straight segments, image: the page in
    grey (uint8), kinds: each line's layer kind (cad_pdf.all_lines). When the PDF's layers name its wall layers only
    their lines are faces (grid lines, text, columns and furniture are not); without layers every line counts and a
    line in the middle of two others is taken for a drawn axis.
    Returns per wall None or {thickness, confidence, centreOffset, method, layers}."""
    if lines is None or not len(lines):
        lines = np.zeros((0, 2, 2))
    lines = np.asarray(lines, float)
    layered = bool(kinds) and len(kinds) == len(lines) and any(k in FACE_KINDS for k in kinds)
    if layered:
        lines = lines[np.array([k in FACE_KINDS for k in kinds], bool)]
    p, q = lines[:, 0], lines[:, 1]
    d = q - p
    seg_len = np.hypot(d[:, 0], d[:, 1])
    keep = seg_len >= 0.05 * per_m
    p, q, d, seg_len = p[keep], q[keep], d[keep], seg_len[keep]
    mid = (p + q) / 2
    unit = d / np.maximum(seg_len[:, None], 1e-12)
    step = max(1.0 / image_scale, 0.005 * per_m) if image is not None else 0.005 * per_m
    offsets = np.arange(-SEARCH_M * per_m, SEARCH_M * per_m + step / 2, step)
    out: list[dict | None] = []
    faces_of: list[list[dict]] = []
    for w in walls:
        a, b = np.asarray(w["a"], float), np.asarray(w["b"], float)
        length = float(np.hypot(*(b - a)))
        if length < MIN_PIECE_M * per_m:
            out.append(None)
            faces_of.append([])
            continue
        u = (b - a) / length
        n = np.array([-u[1], u[0]])
        faces = _faces(p, q, unit, mid, a, u, n, length, per_m)
        faces_of.append(faces)
        expected = w.get("expected")
        ok = lambda th: MIN_THICKNESS_M * per_m <= th <= MAX_THICKNESS_M * per_m and (
            not expected or 0.5 * expected <= th <= 2.2 * expected)
        found = None
        st = _stations(p, q, unit, mid, a, u, n, length, per_m, axes=not layered)
        if st:
            need = min(MIN_RUN_M * per_m, 0.6 * length)
            conf = st["share"] * min(1.0, st["agreeLength"] / need) * (1 - st["cavity"])
            if st["steps"]:                       # the wall steps: one thickness would be wrong for part of it
                conf = min(conf, 0.5)
            if ok(st["thickness"]) or st["steps"] or st["cavity"] >= 0.5:
                found = (st["thickness"], conf, st["centre"], "faces", st)
        if (found is None or found[1] < USE_CONFIDENCE) and image is not None and length >= MIN_WALL_M * per_m:
            prof = _profile(image, image_scale, a, u, n, length, offsets, per_m)
            band = _band(prof, offsets, per_m)
            if band:
                lo, hi = offsets[band[0]] - step / 2, offsets[band[1]] + step / 2
                inside = float(prof[band[0]:band[1] + 1].mean())
                strip = int(round(OUTSIDE_M * per_m / step))
                outside = max(float(prof[max(0, band[0] - strip):band[0]].mean()) if band[0] > 0 else 255.0,
                              float(prof[band[1] + 1:band[1] + 1 + strip].mean()) if band[1] + 1 < len(prof) else 255.0)
                if outside <= max(PAPER, inside / 3):
                    def snap(edge, inward):
                        # the face line nearest the edge, up to SNAP_M outside it or INSIDE_M inside it (a stroke's
                        # centre lies inside the band's edge by half its width)
                        near = [f for f in faces if -SNAP_M * per_m <= (f["at"] - edge) * inward <= INSIDE_M * per_m]
                        return min(near, key=lambda f: abs(f["at"] - edge)) if near else None
                    fl, fr = snap(lo, 1), snap(hi, -1)
                    left, right = (fl["at"] if fl else lo), (fr["at"] if fr else hi)
                    th = right - left
                    if ok(th):
                        centre = (left + right) / 2
                        cover = min(fl["cover"] if fl else 0.5, fr["cover"] if fr else 0.5)
                        clear = 1 - outside / max(PAPER, inside / 3)
                        conf = min(1.0, cover / 0.8) * (0.7 + 0.3 * clear) * (1 - min(0.5, abs(centre) / th))
                        # the picture's dark band (edges snapped to face lines where there are some): a fallback,
                        # trusted less than the PDF's lines measured station by station
                        conf *= 0.8
                        if found is None or conf > found[1]:
                            found = (th, conf, centre, "band", None)
        r = None
        if found is not None:
            r = {"thickness": float(found[0]), "confidence": round(float(found[1]), 3),
                 "centreOffset": float(found[2]), "method": found[3], "layers": layered}
            if found[4]:
                r["agreeShare"] = round(found[4]["share"], 3)
                if found[4]["cavity"] >= 0.5:
                    r["twoWalls"] = True              # two walls with a gap between them: for review
                r["steps"] = [{"from": s["from"], "to": s["to"], "thickness": s["thickness"]} for s in found[4]["steps"]]
        out.append(r)
    _continue_runs(walls, out, faces_of, per_m)
    return out


def _continue_runs(walls, out, faces_of, per_m) -> None:
    """A piece not measured on its own (a junction stub, a wall broken by a door) that continues a confidently
    measured wall's run takes that wall's faces, but only when both of those face lines are drawn along the piece
    itself: the PDF confirms them, nothing is assumed. Repeated so a run passes along several pieces."""
    tol = SAME_FACE_M * per_m
    for _ in range(4):
        changed = False
        sure = [i for i, r in enumerate(out) if r and r["confidence"] >= USE_CONFIDENCE]
        for i, w in enumerate(walls):
            if (out[i] and out[i]["confidence"] >= USE_CONFIDENCE) or not faces_of[i]:
                continue
            a, b = np.asarray(w["a"], float), np.asarray(w["b"], float)
            length = float(np.hypot(*(b - a)))
            u = (b - a) / length
            n = np.array([-u[1], u[0]])
            best = None
            for j in sure:
                ja, jb = np.asarray(walls[j]["a"], float), np.asarray(walls[j]["b"], float)
                jl = float(np.hypot(*(jb - ja)))
                ju = (jb - ja) / jl
                if abs(u[0] * ju[1] - u[1] * ju[0]) > RUN_ANGLE_SIN:
                    continue
                jc = (ja + jb) / 2 + np.array([-ju[1], ju[0]]) * out[j]["centreOffset"]
                centre = float(np.dot(jc - a, n))      # wall j's centre line as an offset from this piece's line
                ends = [float(np.dot(e - ja, ju)) for e in (a, b)]
                gap = max(0.0, min(ends) - jl, -max(ends))
                if gap > RUN_GAP_M * per_m or abs(centre) > RUN_OFFSET_M * per_m:
                    continue
                half = out[j]["thickness"] / 2
                left = [f for f in faces_of[i] if abs(f["at"] - (centre - half)) <= tol]
                right = [f for f in faces_of[i] if abs(f["at"] - (centre + half)) <= tol]
                if not left or not right:
                    continue
                fl, fr = max(left, key=lambda f: f["cover"]), max(right, key=lambda f: f["cover"])
                conf = min(1.0, min(fl["cover"], fr["cover"]) / 0.8) * 0.9 * min(1.0, out[j]["confidence"] / 0.8)
                if best is None or conf > best["confidence"]:
                    best = {"thickness": out[j]["thickness"], "confidence": round(conf, 3), "centreOffset": centre,
                            "method": "run", "layers": out[j].get("layers", False)}
            if best and best["confidence"] >= USE_CONFIDENCE:
                out[i] = best
                changed = True
        if not changed:
            return


MAX_RENDER_PX = 14000      # longest side of the page picture used for the profile (about 1 cm a pixel on a 140 m sheet)
TARGET_PX_PER_M = 100.0    # 1 cm a pixel is enough; a smaller sheet is not rendered finer than this


def page_measure(path, walls_m: list[dict], frame_m: tuple[float, float], *, page: int = 0, rotate: int = 0,
                 deskew_deg: float = 0.0) -> tuple[list[dict | None], dict]:
    """Wall thickness on one page of a PDF, for walls given in metres of the import's frame: the page (after the
    quarter turn) straightened by `deskew_deg` about its centre, `frame_m` = (width, height) of that frame in metres,
    origin at its top-left corner. The page is rendered at about 1 cm a pixel and its own lines are read.
    Returns (per wall None or {thicknessM, confidence, method, centreOffsetM}, info)."""
    import cv2
    import pypdfium2 as pdfium

    from . import cad_pdf
    from .preprocess import check_page

    width_m, height_m = frame_m
    pdf = pdfium.PdfDocument(str(path))
    try:
        pg = pdf[check_page(page, len(pdf))]
        w_pt, h_pt = pg.get_width(), pg.get_height()
        if int(rotate or 0) % 180:
            w_pt, h_pt = h_pt, w_pt
        scale = min(TARGET_PX_PER_M * width_m / w_pt, MAX_RENDER_PX / max(w_pt, h_pt))
        scale = max(scale, 1.0)
        picture = pg.render(scale=scale, rotation=int(rotate or 0) % 360, grayscale=True).to_pil().convert("L")
        image = np.asarray(picture)
    finally:
        pdf.close()
    h, w = image.shape
    lines, kinds = cad_pdf.all_lines(path, page, dpi=72 * scale, rotate=rotate, with_kinds=True)
    if deskew_deg:
        m = cv2.getRotationMatrix2D((w / 2, h / 2), deskew_deg, 1.0)
        image = cv2.warpAffine(image, m, (w, h), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=255)
        if lines is not None:
            lines = cad_pdf.move_lines(lines, m)
    sx, sy = w / width_m, h / height_m
    if abs(sx / sy - 1) > 0.02:
        raise ValueError(f"the page is {w}x{h} px but the floor's drawing is {width_m:.2f} x {height_m:.2f} m: "
                         "not the same sheet (or not the same page)")
    per_m = (sx + sy) / 2
    to_px = lambda p: [p[0] * sx, p[1] * sy]
    found = measure([{"a": to_px(x["a"]), "b": to_px(x["b"]), **({"expected": x["expected"] * per_m} if x.get("expected") else {})}
                     for x in walls_m], lines, per_m, image, 1.0, kinds)
    out = []
    for r in found:
        if r is None:
            out.append(None)
            continue
        o = {"thicknessM": round(r["thickness"] / per_m, 4), "confidence": r["confidence"], "method": r["method"],
             "centreOffsetM": round(r["centreOffset"] / per_m, 4), "layers": r["layers"]}
        if "agreeShare" in r:
            o["agreeShare"] = r["agreeShare"]
        if r.get("twoWalls"):
            o["twoWalls"] = True
        if r.get("steps"):
            o["steps"] = [{"fromM": round(s["from"] / per_m, 3), "toM": round(s["to"] / per_m, 3),
                           "thicknessM": round(s["thickness"] / per_m, 4)} for s in r["steps"]]
        out.append(o)
    info = {"pxPerM": round(per_m, 1), "cmPerPixel": round(100 / per_m, 2),
            "lines": 0 if lines is None else int(len(lines)), "vector": lines is not None and len(lines) > 0,
            "wallLayers": bool(kinds) and any(k in FACE_KINDS for k in kinds)}
    return out, info
