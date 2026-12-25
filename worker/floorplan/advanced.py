"""The advanced import (options["reconstruction"] = "rebuild"), beside the current one, which it never touches.

Two ways in, one way on:
  a CAD PDF whose layers say which lines are walls -> cad_pdf.py: walls, doors, glass and columns from the lines
  a picture, a scan, a PDF without such layers     -> the trained model's label map
  both                                             -> rebuild.py: walls, openings and rooms from the label map
The result has the same form as the current import's, plus "doubtful": what was found but not used, and why.
"""
from __future__ import annotations

import json
import math

import cv2
import numpy as np

from .openings import Opening
from .overlay import draw_overlay
from .room_names import name_rooms
from .rooms import Room, topology_report
from .walls import Wall

DEFAULT_PX_PER_M = 40.0      # no scale yet: only to have lengths to compare with; the user is asked for the scale
CAD_PX_PER_M = 40.0          # the CAD lines are read at 2.5 cm a pixel or finer, whatever the page was rendered at


def read_cad(path, opts: dict, prepared, aspect_y: float):
    """(CadPage in pixels of the prepared picture | None, sentence)."""
    from pathlib import Path

    from . import cad_pdf

    if Path(path).suffix.lower() != ".pdf":
        return None, "not a PDF"
    try:
        cad, why = cad_pdf.read(path, page=int(opts["page"]), dpi=opts["pdf_dpi"], rotate=opts["rotate"])
    except Exception as error:          # an unusual PDF must not stop the import: it is read as a picture
        return None, f"its lines could not be read ({error})"
    if cad is None:
        return None, why
    # the same steps preprocess.prepare took with the picture: stretch, resize, straighten
    h, w = prepared.gray.shape
    ow, oh = prepared.original_size
    m = np.array([[w / ow, 0, 0], [0, h / oh, 0]], float)
    if prepared.deskew_deg:
        m = cv2.getRotationMatrix2D((w / 2, h / 2), prepared.deskew_deg, 1.0) @ np.vstack([m, [0, 0, 1]])
    cad_pdf.move(cad, m)
    return cad, why


def _scaled(found: dict, k: float, dx: float, dy: float) -> None:
    """Coordinates of a finer, cropped label map back to pixels of the picture."""
    at = lambda p: [(p[0] + dx) / k, (p[1] + dy) / k]
    found["graph"].xy = [at(p) for p in found["graph"].xy]
    for w in found["walls"]:
        w["a"], w["b"], w["thicknessPx"] = at(w["a"]), at(w["b"]), w["thicknessPx"] / k
    for o in found["openings"]:
        o["start"], o["end"] = at(o["start"]), at(o["end"])
    for r in found["rooms"]:
        r["polygon"], r["holes"] = [at(p) for p in r["polygon"]], [[at(p) for p in q] for q in r["holes"]]
    for c in found["columns"]:
        c["x"], c["y"] = at((c["x"], c["y"]))
        c["width"], c["height"] = c["width"] / k, c["height"] / k


def geometry(label_map: np.ndarray, ppm: float, gray, k: float = 1.0, names=None) -> dict:
    """rebuild() on the part of the map that holds the building, in pixels of the picture."""
    from .rebuild import rebuild

    ys, xs = np.nonzero(np.isin(label_map, (1, 2, 3, 5)))
    if not len(xs):
        return {"walls": [], "openings": [], "rooms": [], "columns": [], "beams": [], "graph": None}
    pad = int(round(2 * ppm * k))
    y0, x0 = max(0, ys.min() - pad), max(0, xs.min() - pad)
    box = (slice(y0, ys.max() + pad + 1), slice(x0, xs.max() + pad + 1))
    found = rebuild(label_map[box], ppm * k, gray=None if gray is None else gray[box],
                    names=[(x - x0, y - y0, t) for x, y, t in names or []])
    _scaled(found, k, x0, y0)
    return found


def _pieces(found: dict, ppm: float) -> tuple[list[Wall], list[str], list[int], list[dict]]:
    """The walls, cut where they stop bounding a room, with their role and the wall each came from."""
    from shapely import STRtree
    from shapely.geometry import LineString, Polygon

    rooms = [Polygon(r["polygon"], r["holes"]) for r in found["rooms"] if not r["flags"]]
    rims = [r.boundary for r in rooms]
    tree = STRtree(rims) if rims else None
    xy = found["graph"].xy if found["graph"] else []
    walls, roles, source, doubtful = [], [], [], []
    for i, w in enumerate(found["walls"]):
        if w["flags"]:
            doubtful.append({"type": "wall", "a": w["a"], "b": w["b"], "why": w["flags"]})
            continue
        # a chain runs on in one straight line: its nodes are put on it
        a, b = np.array(w["a"]), np.array(w["b"])
        ln = float(np.hypot(*(b - a)))
        u = (b - a) / max(ln, 1e-9)
        cuts, sides = [0.0], []
        for n, m in zip(w["nodes"], w["nodes"][1:]):
            s = LineString([xy[n], xy[m]])
            mid = s.interpolate(0.5, normalized=True).buffer(0.6)
            sides.append(min(2, sum(rims[j].intersects(mid) for j in tree.query(mid))) if tree is not None else 0)
            cuts.append(float((np.array(xy[m]) - a) @ u))
        cuts[-1] = ln
        horizontal, vertical = abs(u[1]) < 0.02, abs(u[0]) < 0.02
        k = 0
        while k < len(sides):
            j = k
            while j < len(sides) and (sides[j] == sides[k]):
                j += 1
            p, q = a + u * cuts[k], a + u * cuts[j]
            if cuts[j] - cuts[k] >= 1:
                walls.append(Wall(tuple(map(float, p)), tuple(map(float, q)), float(w["thicknessPx"]), 0.9 if sides[k] else 0.75,
                                  "h" if horizontal else "v" if vertical else "d"))
                roles.append(("free", "exterior", "interior")[sides[k]])
                source.append(i)
                gap = sum(math.dist(*q_) for q_ in w["joined"])
                if gap and gap > 0.5 * ln:
                    walls[-1].confidence = 0.5
                    walls[-1].notes.append("a gap in the drawn outer line was closed here: check it")
            k = j
    return walls, roles, source, doubtful


def _loose(walls, roles, source, ppm: float):
    """On a plain sketch a short line that ends in the open on both sides is an arrow (also when it crosses a wall)."""
    ends: dict[int, int] = {}
    for d in topology_report(walls, [], tol=0.3 * ppm)["danglingEnds"]:
        ends[source[d["wall"]]] = ends.get(source[d["wall"]], 0) + 1
    length: dict[int, float] = {}
    for w, s in zip(walls, source):
        length[s] = length.get(s, 0.0) + w.length
    bounds = {s for r, s in zip(roles, source) if r != "free"}
    lean = {s for w, s in zip(walls, source) if w.orientation == "d"}        # a slanted one of any length: a crossing-out
    out = {s for s, n in ends.items() if n >= 2 and s not in bounds and (s in lean or length[s] < 6 * ppm)}
    keep = [i for i, s in enumerate(source) if s not in out]
    gone = [{"type": "wall", "a": list(walls[i].a), "b": list(walls[i].b), "why": ["ends in the open on both sides"]}
            for i, s in enumerate(source) if s in out]
    return [walls[i] for i in keep], [roles[i] for i in keep], [source[i] for i in keep], gone


def _rooms(found: dict, ppm: float, size) -> tuple[list[Room], list[dict]]:
    from shapely.geometry import Polygon

    out, doubtful = [], []
    for r in found["rooms"]:
        p = Polygon(r["polygon"], r["holes"])
        why = list(r["flags"])
        # a room is at least 0.6 m wide somewhere: less is the space between two leaves of a wall
        if not why and p.buffer(-0.3 * ppm).is_empty:
            why.append("narrower than 0.6 m")
        if why:
            doubtful.append({"type": "room", "polygon": r["polygon"], "why": why})
            continue
        s = Polygon(p.exterior).simplify(max(1.0, 0.04 * ppm), preserve_topology=True)
        pts = [(float(x), float(y)) for x, y in s.exterior.coords[:-1]]
        room = Room(pts, float(p.area), 0.9)
        x0, y0, x1, y1 = p.bounds
        if x0 < 2 or y0 < 2 or x1 > size[0] - 2 or y1 > size[1] - 2:
            room.confidence = 0.6
            room.notes.append("touches the image border (drawing may be cut off)")
        if r["holes"]:
            room.notes.append(f"{len(r['holes'])} closed area(s) stand inside it")
        out.append(room)
    return out, doubtful


def _openings(found: dict, walls: list[Wall], source: list[int]) -> tuple[list[Opening], list[dict]]:
    out, doubtful = [], []
    for o in found["openings"]:
        mid = (np.array(o["start"]) + np.array(o["end"])) / 2
        on = [i for i, s in enumerate(source) if s == o["wall"]]
        if o["flags"] or not on:
            doubtful.append({"type": o["kind"], "start": o["start"], "end": o["end"], "why": o["flags"] or ["in a doubtful wall"]})
            continue

        def off(i):
            a, b = np.array(walls[i].a), np.array(walls[i].b)
            t = np.clip((mid - a) @ (b - a) / max(float((b - a) @ (b - a)), 1e-9), 0, 1)
            return float(np.hypot(*(a + (b - a) * t - mid)))

        i = min(on, key=off)
        width = math.dist(o["start"], o["end"])
        out.append(Opening(i, o["kind"], tuple(map(float, o["start"])), tuple(map(float, o["end"])), width,
                           round(min(0.95, 0.4 + 0.55 * o["share"]), 3)))
        if walls[i].orientation != "d":
            k = 0 if walls[i].orientation == "h" else 1
            walls[i].gaps.append(tuple(sorted((o["start"][k], o["end"][k]))))
    return out, doubtful


def _stretch(to, walls, openings, rooms, texts, doubtful, things, ppm: float) -> None:
    """Everything found moves with the picture; thicknesses and the sizes of furniture and symbols stay."""
    from shapely.geometry import Polygon

    ends = [(w.a, w.b) for w in walls]
    for x in walls:
        x.a, x.b = to.point(x.a), to.point(x.b)
        x.gaps = []
    for o in openings:
        (a, b), x = ends[o.wall_index], walls[o.wall_index]
        if x.orientation == "d":        # stays on its slanted wall
            a, d = np.array(a), np.array(b) - np.array(a)
            on = [float((np.array(p) - a) @ d / max(d @ d, 1e-9)) for p in (o.start, o.end)]
            o.start, o.end = (tuple(float(v) for v in np.array(x.a) + (np.array(x.b) - np.array(x.a)) * t) for t in on)
        else:
            o.start, o.end = to.point(o.start), to.point(o.end)
            k = 0 if x.orientation == "h" else 1
            x.gaps.append(tuple(sorted((o.start[k], o.end[k]))))
        o.width = math.dist(o.start, o.end)
    for r in rooms:
        before = Polygon(r.polygon).area
        r.polygon = [to.point(p) for p in r.polygon]
        r.area_px *= Polygon(r.polygon).area / max(before, 1e-9)      # the closed areas inside it stay left out
    for t in texts:
        if t.get("box") is not None:
            t["box"] = [list(to.point(p)) for p in t["box"]]
        if "x" in t and "y" in t:
            t["x"], t["y"] = to.point((t["x"], t["y"]))
    for d in doubtful:
        for k in ("a", "b", "start", "end"):
            if k in d:
                d[k] = list(to.point(d[k]))
        if "polygon" in d:
            d["polygon"] = [list(to.point(p)) for p in d["polygon"]]
    for group in things:
        for q in group:
            q["x"], q["y"] = (round(v, 1) for v in to.point((q["x"], q["y"])))
            if "left" in q:
                q["left"], q["top"] = round(q["x"] - q["widthPx"] / 2, 1), round(q["y"] - q["depthPx"] / 2, 1)
            if q.get("xM") is not None:
                q["xM"], q["yM"] = round(q["x"] / ppm, 3), round(q["y"] / ppm, 3)


def refine_thickness(walls, source_path, opts: dict, prepared, px_per_m, aspect_y: float, warnings: list) -> None:
    """A vector PDF: each wall's thickness measured on the PDF itself, face line to face line (wall_thickness.py),
    replaces the picture's when the measurement is confident. A picture or a scan keeps the picture's."""
    from pathlib import Path

    if not walls or not px_per_m or not source_path or Path(source_path).suffix.lower() != ".pdf" or abs(aspect_y - 1) > 0.005:
        return
    from . import wall_thickness

    h, w = prepared.gray.shape
    m = lambda p: [p[0] / px_per_m, p[1] / px_per_m]
    try:
        found, info = wall_thickness.page_measure(
            source_path, [{"a": m(x.a), "b": m(x.b)} for x in walls], (w / px_per_m, h / px_per_m),
            page=int(opts.get("page") or 0), rotate=int(opts.get("rotate") or 0), deskew_deg=prepared.deskew_deg)
    except Exception as error:          # an unusual PDF must not stop the import: the picture's thickness stays
        warnings.append(f"wall thickness could not be measured on the PDF's lines ({error}); the picture's is used")
        return
    if not info["vector"]:
        return
    used = 0
    for x, r in zip(walls, found):
        if r and r["confidence"] < wall_thickness.USE_CONFIDENCE:
            x.thickness_note = "two walls" if r.get("twoWalls") else "steps" if r.get("steps") else "unsure"
        if r and r["confidence"] >= wall_thickness.USE_CONFIDENCE:
            x.thickness = r["thicknessM"] * px_per_m
            x.thickness_source = "pdf-lines" if r["method"] in ("faces", "run") else "pdf-picture"
            x.thickness_confidence = r["confidence"]
            used += 1
    warnings.append(f"wall thickness measured on the PDF itself for {used} of {len(walls)} wall(s) "
                    f"({info['cmPerPixel']} cm a pixel, face lines read from the PDF); the others keep the picture's")


def reconstruct(*, prepared, colour, texts, labels, model_meta, model_struct, cad, cad_note, px_per_m, scale_json,
                opts, out, meter, warnings, version, source_path=None, aspect_y: float = 1.0) -> dict:
    """The rest of the import after loading, OCR, the scale and (for a picture) the model. Same result form."""
    h, w = prepared.gray.shape
    ppm = px_per_m or DEFAULT_PX_PER_M
    if px_per_m is None:
        warnings.append("no scale: give a known length for metric output")
    if cad is not None:
        from . import cad_pdf

        k = min(4.0, max(1.0, CAD_PX_PER_M / ppm), 12000 / max(h, w))
        label_map, _ = cad_pdf.labels(cad, (h, w), ppm, k)
        found = geometry(label_map, ppm, None, k)
        labels = cv2.resize(label_map, (w, h), interpolation=cv2.INTER_NEAREST)
        warnings.append(f"walls, doors and glass were read directly from the PDF's own CAD lines ({len(cad.layers)} layers), not from a picture")
        meter.mark("CAD lines")
    else:
        found = geometry(labels, ppm, cv2.cvtColor(colour, cv2.COLOR_BGR2GRAY),
                         names=[(t["x"], t["y"], t.get("text", "")) for t in texts if "x" in t and "y" in t])
        if cad_note != "not a PDF":
            warnings.append(f"the PDF was read as a picture: {cad_note}")
    walls, roles, source, doubt_walls = _pieces(found, ppm)
    if found.get("sketch"):
        walls, roles, source, loose = _loose(walls, roles, source, ppm)
        doubt_walls += loose
    openings, doubt_openings = _openings(found, walls, source)
    rooms, doubt_rooms = _rooms(found, ppm, (w, h))
    name_rooms(rooms, texts)
    doubtful = doubt_walls + doubt_openings + doubt_rooms
    if doubt_walls:
        warnings.append(f"{len(doubt_walls)} line(s) outside the building that close no room were not read as walls")
    # pieces under 0.5 m are bits of frames, and what lies on the lines above is covered by that sentence
    minor = {"narrower than 0.5 m", "in a doubtful wall"}
    n = {t: sum(d["type"] == t and not minor & set(d["why"]) for d in doubtful) for t in ("door", "window", "room")}
    if any(n.values()):
        warnings.append("left out as doubtful: " + ", ".join(f"{v} {t}{'s' if v != 1 else ''}" for t, v in n.items() if v)
                        + ". Compare with the drawing and add what is missing")
    if found["beams"]:
        warnings.append(f"{len(found['beams'])} faint line(s) between columns were read as beams, not walls")
    meter.mark("walls, openings and rooms")

    refine_thickness(walls, source_path, opts, prepared, px_per_m, aspect_y, warnings)
    meter.mark("wall thickness")
    thickness = float(np.median([x.thickness for x in walls])) if walls else 0.2 * ppm
    topo = topology_report(walls, rooms, tol=max(2.0, 0.6 * thickness))
    # joined to the outer wall through other walls
    from shapely import STRtree
    from shapely.geometry import LineString

    lines = [LineString([x.a, x.b]) for x in walls]
    group = list(range(len(walls)))

    def find(i):
        while group[i] != i:
            group[i] = group[group[i]]
            i = group[i]
        return i

    if lines:
        near = max(3.0, 0.75 * thickness)
        for i, j in STRtree(lines).query(lines, predicate="dwithin", distance=near).T.tolist():
            group[find(i)] = find(j)
    outer = {find(i) for i, r in enumerate(roles) if r != "free"}

    from . import model as net

    furniture, devices, markers = [], None, []
    if cad is None:
        from . import graph

        furniture = net.furniture(labels, px_per_m) if opts.get("furniture", True) else []
        devices = [d for d in graph.detect_devices(labels, px_per_m, thickness) if d["kind"] != "equipment"]
        markers = model_struct["markers"]
        # a model up to run 6 knows Wi-Fi access point symbols only (no cellular antennas), run 7 antennas and RF
        # devices too. What it finds must be solid, compact, inside a room and
        # not a letter. Logos, dots of dotted lines and stairs are not equipment.
        from shapely.geometry import Point, Polygon
        from shapely.ops import unary_union

        floor = [Polygon(r.polygon).buffer(0) for r in rooms]
        letters = [(b[:, 0].min() - 4, b[:, 1].min() - 4, b[:, 0].max() + 4, b[:, 1].max() + 4)
                   for b in (np.asarray(t["box"], float) for t in texts if t.get("box") is not None)]
        # a letter is no larger than its own line of text
        free = lambda q: not any(a <= q["x"] <= c and b <= q["y"] <= d and q["height"] <= 1.3 * min(c - a, d - b) for a, b, c, d in letters)
        # not every room closes on a real plan: there an access point only has to lie within the building
        whole = floor if found.get("sketch") or not floor else [unary_union(floor).convex_hull.buffer(ppm)]
        real = lambda q, least: (min(q["w"], q["h"]) >= least * ppm and max(q["w"], q["h"]) <= 1.6 * min(q["w"], q["h"])
                                 and any(p.contains(Point(q["x"], q["y"])) for p in whole))
        knows_rf = int(net.info_classes()) > 16
        devices = [d if knows_rf else {**d, "kind": "ap"} for d in devices if (knows_rf or d["kind"] == "antenna") and free({**d, "height": d["heightPx"]})
                   and real({**d, "w": d["widthPx"], "h": d["heightPx"]}, 0.5 if found.get("sketch") else 0.25)
                   and d["areaPx"] >= 0.6 * d["widthPx"] * d["heightPx"]]
        markers = [q for q in markers if free(q) and any(p.contains(Point(q["x"], q["y"])) for p in whole)]
        if found.get("sketch"):
            # stairs and lifts of a plain sketch look like desks to the model
            furniture = []
            found["columns"] = [c for c in found["columns"] if real({**c, "w": c["width"], "h": c["height"]}, 0.3)]
            warnings.append("a plain sketch: walls the model saw only in part were completed along the drawn lines, and no furniture was read")
    # the lengths printed on the drawing are the real ones: the plan takes them, and the picture under it follows
    fit = None
    if cad is None and px_per_m and opts.get("printed_scale", True):
        from . import true_size

        fit = true_size.plan(colour, texts, walls, px_per_m, opts.get("printed_fit"))
    if fit:
        scale_json["fit"] = {k: fit[k] for k in ("sizes", "rest", "changed")}
        if fit["changed"]:
            to = true_size.Stretch(fit, w, h)
            colour, labels = to.picture(colour), to.picture(labels, labels=True)
            w, h = to.size
            _stretch(to, walls, openings, rooms, texts, doubtful, [furniture, devices or [], markers, found["columns"]], px_per_m)
            topo = topology_report(walls, rooms, tol=max(2.0, 0.6 * thickness))
            scale_json["widthM"], scale_json["heightM"] = round(w / px_per_m, 3), round(h / px_per_m, 3)
        # what does not fit is said below, size by size
        warnings[:] = [x for x in warnings if not x.startswith("printed size(s) that do not fit")]
        for q in fit["rest"]:
            warnings.append(f"a part without a printed length became {q['metres']:g} m {'wide' if q['horizontal'] else 'high'} (drawn as "
                            f"{q['drawnM']:g} m), because the printed lengths around it leave that much")
        for s in fit["sizes"]:
            if s["state"] == "conflict":
                warnings.append(f"{s['text']} ({'across' if s['horizontal'] else 'up-down'}) cannot be true together with the other "
                                f"printed sizes: it was drawn as {s['drawnM']:g} m. "
                                + ("Another one was chosen" if (opts.get("printed_fit") or {}).get("use") else "Ask which one is right"))
            elif s["state"] == "loose":
                warnings.append(f"{s['text']} ({'across' if s['horizontal'] else 'up-down'}) was not used: its arrow does not run from wall to wall")
    overlay = draw_overlay(colour, walls, openings, rooms, topo["danglingEnds"], texts)
    from .pipeline import _draw_furniture

    _draw_furniture(overlay, furniture)
    cv2.imwrite(str(out / "overlay.png"), overlay)
    cv2.imwrite(str(out / "walls_mask.png"), np.where(np.isin(labels, (1, 5)), 0, 255).astype(np.uint8))
    cv2.imwrite(str(out / "deskewed.png"), colour)
    cv2.imwrite(str(out / "model_overlay.png"), net.overlay(colour, labels))
    from .legend import read_legend, wall_materials

    legend = read_legend(colour, texts) if texts else []
    mats = wall_materials(colour, walls, legend)
    if legend:
        warnings.append(f"materials legend read ({', '.join(e['label'] for e in legend)}): "
                        f"{sum(m is not None for m in mats)} of {len(walls)} wall(s) took their material from it; check them")
    meter.mark("overlay")

    m = lambda v, digits=4: round(v / px_per_m, digits) if px_per_m else None
    at = lambda p: [m(p[0]), m(p[1])] if px_per_m else None
    px = lambda p: [round(p[0], 2), round(p[1], 2)]
    quality = {}
    if px_per_m:
        original = px_per_m / max(prepared.scale_to_original, 1e-9)
        quality = {"originalPxPerM": round(original, 2), "cmPerPixel": round(100 / original, 1),
                   "resolutionOk": cad is not None or original >= 20}
        if not quality["resolutionOk"]:
            warnings.append(f"the picture is coarse: 1 pixel = {100 / original:.0f} cm, so thin walls and small gaps can be missed")
    wall_json = [{
        "id": f"w{i}", "a": px(x.a), "b": px(x.b), "thicknessPx": round(x.thickness, 2), "thicknessM": m(x.thickness),
        "thicknessSource": x.thickness_source, "thicknessConfidence": x.thickness_confidence,
        **({"thicknessNote": x.thickness_note} if x.thickness_note else {}),
        "orientation": x.orientation, "role": roles[i], "anchored": find(i) in outer, "confidence": round(x.confidence, 3),
        "notes": x.notes, "aM": at(x.a), "bM": at(x.b), "material": mats[i]["material"] if mats[i] else None,
        "materialLabel": mats[i]["label"] if mats[i] else None} for i, x in enumerate(walls)]
    opening_json = [{
        "id": f"o{i}", "wall": f"w{x.wall_index}", "kind": x.kind, "start": px(x.start), "end": px(x.end),
        "widthPx": round(x.width, 2), "widthM": m(x.width, 3), "confidence": x.confidence, "swing": None, "hinge": None,
        "startM": at(x.start), "endM": at(x.end)} for i, x in enumerate(openings)]
    room_json = [{
        "id": f"r{i}", "polygon": [px(p) for p in x.polygon], "polygonM": [at(p) for p in x.polygon] if px_per_m else None,
        "areaPx": round(x.area_px, 1), "areaM2": round(x.area_px / px_per_m ** 2, 2) if px_per_m else None,
        "label": x.label, "confidence": round(x.confidence, 3), "notes": x.notes} for i, x in enumerate(rooms)]
    result = {
        "version": version,
        "image": {"widthPx": w, "heightPx": h, "originalWidthPx": prepared.original_size[0],
                  "originalHeightPx": prepared.original_size[1], "resizeFactor": round(prepared.scale_to_original, 5),
                  "deskewDeg": round(prepared.deskew_deg, 3), "pages": prepared.page_count},
        "scale": scale_json,
        "wallThickness": {"px": round(thickness, 2), "m": m(thickness), "otherCandidatesPx": [],
                          # lines from CAD have real widths: the editor may use the measured thickness
                          "style": "double-line" if cad is not None else "solid"},
        "walls": wall_json, "openings": opening_json, "rooms": room_json, "legend": legend,
        "markers": [{"x": round(q["x"], 1), "y": round(q["y"], 1), "xM": m(q["x"], 3), "yM": m(q["y"], 3)} for q in markers],
        "engine": "cad" if cad is not None else "model", "reconstruction": "rebuild", "graph": None,
        "readFrom": "cad-lines" if cad is not None else "picture", "cadLayers": cad.layers if cad is not None else None,
        "model": model_meta, "furniture": furniture, **({"devices": devices} if devices is not None else {}),
        "columns": [{**c, "xM": m(c["x"], 3), "yM": m(c["y"], 3), "sizeM": m(max(c["width"], c["height"]), 3)}
                    for c in found["columns"]],
        "texts": [{a: b for a, b in t.items() if a != "box"} for t in texts],
        "quality": quality, "doubtful": doubtful,
        "uncertain": sorted([{"type": t, "id": x["id"], "confidence": x["confidence"]}
                             for t, items in (("wall", wall_json), ("room", room_json), ("opening", opening_json))
                             for x in items if x["confidence"] < 0.7], key=lambda x: x["confidence"]),
        "topology": topo, "warnings": warnings,
        "assumptions": [
            "wall material is not visible in a drawing: every wall is assumed to be drywall until you set it",
            "storey height is not in the drawing: the editor default is used until you set it",
        ],
        "files": {"overlay": "overlay.png", "mask": "walls_mask.png", "deskewed": "deskewed.png", "modelOverlay": "model_overlay.png"},
        "metrics": meter.summary(),
        "geometryBackend": {},
    }
    (out / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result
