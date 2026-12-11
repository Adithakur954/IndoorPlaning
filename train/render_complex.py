"""Run 7 complex buildings (dataset v7): the drawings the user's sample folder shows, generated from exact geometry.

Every building is built here in metres (shapely) and drawn by render_hard's drawing code, so the labels are exact,
in the same 16 classes and file layout as dataset v6. What this adds over v6:

  building shapes   organic / free-form outlines (smooth curves, bulges, rounded ends), blobs, faceted industrial
                    outlines with angled walls, research campuses with several courtyards, airport terminals with
                    boarding piers, courtyard housing blocks
  layouts           a ring of rooms along the curved facade, cut perpendicular to it (wedge rooms, walls meeting at
                    any angle), ring corridors, rooms around every courtyard, cross corridors, oval atriums with a
                    gallery corridor, service spines with rooms on both sides, cores (stairs, lifts, toilets, shafts)
  drawing           structural grid with numbered / lettered bubbles on every side, dimension chains in mm,
                    columns on the grid, tank farms, pipe racks, cooling towers, trees and landscape in courtyards,
                    roads, kerbs, parking rows, title block with legend / notes / key plan, drawing frame
  sheets            single drawing sheets and presentation sheets with 2-5 buildings, each with its own frame,
                    caption and title strip

Labels follow render_hard: building floor 4, walls 1, doors 2, windows 3, columns 5, stairs 14, atrium / shafts 15.
Courtyards are holes in the building (background 0). Everything drawn on top (grid, dimensions, tanks, pipe racks,
trees, roads, text, title block) never changes a label.
"""
from __future__ import annotations

import math
import os
import random

import cv2
import numpy as np
from shapely import affinity
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import polygonize, unary_union

import damage_v6
import render_hard as rh

BG, WALL, FLOOR, VOID, COLUMN = rh.BG, rh.WALL, rh.FLOOR, rh.VOID, rh.COLUMN
CJK_FONT = next((p for p in (r"C:\Windows\Fonts\YuGothM.ttc", r"C:\Windows\Fonts\msyh.ttc",
                             r"C:\Windows\Fonts\SimsunExtG.ttf") if os.path.exists(p)), None)

# ------------------------------------------------------------------ building types (drawing settings for render_hard)
_BASE = dict(layout=("bsp",), rf=0.15, mep=0.25, void=0.05, cols=0.0)
TYPES = {
    "c_hospital":    dict(_BASE, w=(90, 160), d=(35, 60), room=(14, 45), furn="hospital", w_ext=(0.3, 0.5), w_int=(0.1, 0.2)),
    "c_campus":      dict(_BASE, w=(110, 170), d=(45, 70), room=(20, 90), furn="school", w_ext=(0.3, 0.5), w_int=(0.1, 0.2)),
    "c_mall":        dict(_BASE, w=(100, 160), d=(45, 70), room=(60, 260), furn="retail", w_ext=(0.3, 0.55), w_int=(0.12, 0.25)),
    "c_terminal":    dict(_BASE, w=(200, 300), d=(40, 60), room=(40, 300), furn="retail", w_ext=(0.3, 0.55), w_int=(0.12, 0.25)),
    "c_plant":       dict(_BASE, w=(100, 150), d=(60, 100), room=(400, 2600), furn="industrial", w_ext=(0.3, 0.6), w_int=(0.15, 0.35)),
    "c_residential": dict(_BASE, w=(55, 90), d=(55, 90), room=(10, 30), furn="home", w_ext=(0.25, 0.45), w_int=(0.1, 0.18)),
    "c_office":      dict(_BASE, w=(70, 130), d=(30, 55), room=(12, 60), furn="office", w_ext=(0.25, 0.45), w_int=(0.08, 0.16)),
}
for _k, _v in TYPES.items():
    rh.THEMES[_k] = _v
TYPE_WEIGHTS = {"c_plant": 24, "c_hospital": 16, "c_campus": 14, "c_mall": 13, "c_terminal": 11, "c_office": 12,
                "c_residential": 10}

ROOM_NAMES = {
    "c_hospital": ["WARD-A (24 BEDS)", "WARD-B", "ICU (12 BEDS)", "HDU", "OT-1", "OT-2", "OT-3", "PRE-OP HOLD",
                   "POST-OP RECOVERY", "X-RAY", "ULTRASOUND", "IMAGING (CT/MRI)", "PHARMACY", "NURSE STATION",
                   "ISOLATION", "EMERGENCY / TRIAGE", "WAITING", "REGISTRATION", "CONSULTATION", "LAB", "NICU",
                   "STERILE STORE", "SCRUB", "RADIOLOGY", "ADMIN", "DIRTY UTILITY", "CLEAN UTILITY"],
    "c_campus": ["LABS (BIO)", "LABS (CHEM)", "RESEARCH LABS", "MEETING ROOMS", "OFFICE ZONE", "LIBRARY / RESOURCE",
                 "AUDITORIUM (250 SEATS)", "COLLABORATION SPACE", "ADMIN", "INCUBATION / STARTUP ZONE", "INNOVATION HUB",
                 "CONFERENCE", "LAB BLOCK - A", "LAB BLOCK - B", "SEMINAR", "FACULTY"],
    "c_mall": ["RETAIL - 01", "RETAIL - 02", "RETAIL - 03", "RETAIL - 05", "RETAIL - 07", "F&B (RESTAURANT)",
               "SUPERMARKET (1,200 m²)", "FOOD COURT", "PLANT ROOM", "LOADING / SERVICE", "ANCHOR STORE", "CINEMA",
               "ELEC.", "KIOSK", "BANK", "PHARMACY"],
    "c_terminal": ["DEPARTURE HALL (CHECK-IN)", "SECURITY SCREENING", "BAGGAGE HANDLING", "BAGGAGE SORTATION",
                   "ARRIVAL HALL", "INTERNATIONAL DEPARTURES", "DOMESTIC DEPARTURES", "VIP LOUNGE", "CIP",
                   "OPS CONTROL", "CONVENTION HALL (3,000 m²)", "EXHIBITION HALL - 1", "EXHIBITION HALL - 2",
                   "BOARDING GATES (A1 - A8)", "CONCOURSE - B", "IMMIGRATION", "CUSTOMS"],
    "c_plant": ["PROCESS HALL - LINE 1", "PROCESS HALL - LINE 2", "PACKAGING HALL", "FINISHED GOODS STORE",
                "RAW MATERIAL RECEIVING", "RAW MATERIAL STORE", "CHEMICAL STORE", "MAINTENANCE WORKSHOP",
                "SPARE PARTS STORE", "TOOLS STORE", "QC LAB", "R&D LAB", "CONTROL ROOM", "IT / SCADA", "AHU",
                "ELECTRICAL ROOM", "UPS", "CIP", "FIRE PUMP", "WATER TREATMENT", "DISPATCH", "ADMINISTRATION",
                "LOBBY", "TRAINING", "MEETING", "MIXING", "WAREHOUSE", "COMPRESSOR ROOM", "CHILLER PLANT"],
    "c_residential": ["BEDROOM", "LIVING / DINING", "KITCHEN", "BATH", "WC", "BALCONY", "STUDY", "UTILITY"],
    "c_office": ["OPEN OFFICE", "MEETING", "CONF. ROOM", "PANTRY", "SERVER ROOM", "HR", "RECEPTION", "BOARD ROOM",
                 "HUDDLE", "CABIN", "STORE", "TRAINING ROOM"],
}
CJK_NAMES = ["作業廠房", "裝卸平台", "空調機房", "管理室", "垃圾暫存區", "昇降機間", "電氣室", "會議室", "倉庫"]
PROJECTS = {"c_hospital": "MULTI SPECIALITY HOSPITAL", "c_campus": "RESEARCH & INNOVATION CAMPUS",
            "c_mall": "MIXED-USE RETAIL & COMMERCIAL", "c_terminal": "AIRPORT TERMINAL / CONVENTION FACILITY",
            "c_plant": "INDUSTRIAL PROCESS PLANT", "c_residential": "RESIDENTIAL COURTYARD BLOCK",
            "c_office": "CORPORATE OFFICE BUILDING"}
CAPTIONS = {"c_hospital": "HOSPITAL BUILDING - TYPICAL FLOOR PLAN (LEVEL {l})", "c_campus": "RESEARCH CAMPUS - FIRST FLOOR PLAN",
            "c_mall": "MIXED-USE BUILDING - GROUND FLOOR PLAN", "c_terminal": "TERMINAL & CONVENTION COMPLEX - GROUND FLOOR PLAN",
            "c_plant": "INDUSTRIAL PROCESS BUILDING - GROUND FLOOR PLAN", "c_residential": "RESIDENTIAL BLOCK - TYPICAL FLOOR PLAN",
            "c_office": "OFFICE BUILDING - LEVEL {l} PLAN"}


# ------------------------------------------------------------------ helpers
def _clean(g):
    g = g.buffer(0)
    return g if not g.is_empty else Polygon()


def _largest(g):
    ps = rh.parts(g)
    return max(ps, key=lambda p: p.area) if ps else None


def _smooth_noise(rng, n_terms, amp):
    """A smooth periodic function on [0, 1): sum of a few sines with falling amplitude."""
    terms = [(k, amp * rng.uniform(0.3, 1.0) / k ** 0.8, rng.uniform(0, 2 * math.pi)) for k in range(1, n_terms + 1)]
    return lambda t: sum(a * math.sin(2 * math.pi * k * t + ph) for k, a, ph in terms)


# ------------------------------------------------------------------ footprints (metres)
def organic_band(rng, L, D, round_ends=True):
    """A long free-form building: wavy top and bottom facades, a gently curved spine, rounded ends."""
    n = 160
    top, bot = _smooth_noise(rng, 4, 0.22), _smooth_noise(rng, 4, 0.22)
    spine = _smooth_noise(rng, 2, 0.10)
    m = rng.uniform(4, 10)
    up, lo = [], []
    for i in range(n + 1):
        t = i / n
        x = t * L
        taper = (1 - abs(2 * t - 1) ** m) ** 0.5 if round_ends else 1.0
        taper = max(taper, 0.0)
        c = spine(t) * D
        up.append((x, c + D / 2 * max(0.35, 1 + top(t)) * taper))
        lo.append((x, c - D / 2 * max(0.35, 1 + bot(t)) * taper))
    poly = Polygon(up + lo[::-1])
    return _largest(_clean(poly))


def blob(rng, W, D):
    """A free-form island: radius varies smoothly with the angle (ellipse with bulges and waists)."""
    f = _smooth_noise(rng, 5, 0.16)
    pts = []
    for i in range(180):
        t = i / 180
        a = 2 * math.pi * t
        r = 1 + f(t)
        pts.append((W / 2 * r * math.cos(a), D / 2 * r * math.sin(a)))
    return _largest(_clean(Polygon(pts)))


def faceted(rng, W, D):
    """Industrial outline: straight facets at many angles, notches and a few big chamfers."""
    k = rng.randint(9, 15)
    pts = []
    for i in range(k):
        a = 2 * math.pi * (i + rng.uniform(-0.25, 0.25)) / k
        # superellipse: a rounded rectangle, so most facets stay long and nearly straight
        c, s = math.cos(a), math.sin(a)
        e = rng.uniform(4, 8)
        r = (abs(c) ** e + abs(s) ** e) ** (-1 / e)
        r *= rng.uniform(0.86, 1.08)
        pts.append((W / 2 * r * c, D / 2 * r * s))
    poly = _clean(Polygon(pts))
    core = box(-W * 0.36, -D * 0.34, W * 0.36, D * 0.34)
    poly = unary_union([poly, core])
    for _ in range(rng.randint(0, 3)):          # rectangular notches (loading bays, yards)
        nw, nd = rng.uniform(8, 20), rng.uniform(5, 12)
        x = rng.uniform(-W / 2, W / 2 - nw)
        y = -D / 2 - 2 if rng.random() < 0.5 else D / 2 - nd
        poly = poly.difference(box(x, y, x + nw, y + nd + 2))
    return _largest(_clean(poly))


def terminal(rng, L, D):
    """A long curved concourse with boarding piers (fingers) at angles and a straight landside edge."""
    band = organic_band(rng, L, D)
    x0, y0, x1, y1 = band.bounds
    if rng.random() < 0.6:   # straight kerb-side facade on the bottom
        cut = y0 + (y1 - y0) * rng.uniform(0.12, 0.22)
        band = _largest(_clean(band.difference(box(x0 + L * 0.12, y0 - 5, x1 - L * 0.12, cut))))
    fingers = []
    n = rng.randint(4, 9)
    for i in range(n):
        x = x0 + L * (0.08 + 0.84 * (i + 0.5) / n)
        top = band.intersection(LineString([(x, y0 - 50), (x, y1 + 50)]))
        if top.is_empty:
            continue
        ytop = top.bounds[3]
        fl, fw = rng.uniform(12, 26), rng.uniform(3.5, 5.5)
        ang = rng.uniform(-55, 55) if rng.random() < 0.7 else 0
        f = box(-fw / 2, -2, fw / 2, fl)
        if rng.random() < 0.5:   # a jet-bridge head at the end
            f = unary_union([f, box(-fw, fl - 3, fw, fl)])
        f = affinity.rotate(f, ang, origin=(0, 0))
        fingers.append(affinity.translate(f, x, ytop - 1))
    return _largest(_clean(unary_union([band] + fingers)))


def campus(rng, L, D):
    """Research campus: a free-form ring of wings around 2-3 landscaped courtyards, wings at angles."""
    outer = organic_band(rng, L, D) if rng.random() < 0.6 else blob(rng, L, D)
    wings = []
    for _ in range(rng.randint(1, 3)):
        p = outer.exterior.interpolate(rng.uniform(0, outer.exterior.length))
        ww, wl = rng.uniform(12, 18), rng.uniform(16, 30)
        w = affinity.rotate(box(-ww / 2, -wl / 2, ww / 2, wl / 2), rng.uniform(0, 180), origin=(0, 0))
        wings.append(affinity.translate(w, p.x, p.y))
    outer = _largest(_clean(unary_union([outer] + wings)))
    inner = outer.buffer(-rng.uniform(13, 17))
    holes = []
    if not inner.is_empty:
        x0, y0, x1, y1 = inner.bounds
        n = rng.randint(2, 3)
        for i in range(n):
            cx = x0 + (x1 - x0) * (i + 0.5) / n + rng.uniform(-3, 3)
            cy = (y0 + y1) / 2 + rng.uniform(-3, 3)
            rx, ry = (x1 - x0) / n * rng.uniform(0.28, 0.38), (y1 - y0) * rng.uniform(0.25, 0.4)
            if rng.random() < 0.5:
                c = affinity.scale(Point(cx, cy).buffer(1, 48), rx, ry)
            else:   # irregular polygonal courtyard with angled sides
                c = Polygon([(cx + rx * math.cos(a) * rng.uniform(0.8, 1.1), cy + ry * math.sin(a) * rng.uniform(0.8, 1.1))
                             for a in np.linspace(0, 2 * math.pi, rng.randint(5, 8), endpoint=False)])
            c = c.intersection(inner)
            if not c.is_empty and c.area > 60:
                holes.append(_largest(c))
    if holes:
        outer = _largest(_clean(outer.difference(unary_union(holes))))
    return outer


def courtyard_block(rng, W, D):
    """Housing block around a big courtyard, rounded or angled corners, sometimes open on one side (U)."""
    r = rng.uniform(4, 12)
    outer = box(r, r, W - r, D - r).buffer(r, 16 if rng.random() < 0.6 else 2)
    if rng.random() < 0.4:   # one slanted facade
        k = rng.uniform(3, 8)
        outer = outer.difference(Polygon([(-1, -1), (k + 1, -1), (-1, D * 0.45)]))
    depth = rng.uniform(13, 18)
    court = box(depth, depth, W - depth, D - depth)
    if rng.random() < 0.4:
        court = box(depth, depth, W - depth, D + 5)   # open courtyard on one side: a U
    return _largest(_clean(outer.difference(court)))


def make_footprint(rng, typ):
    th = TYPES[typ]
    W, D = rng.uniform(*th["w"]), rng.uniform(*th["d"])
    if typ == "c_terminal":
        fp = terminal(rng, W, D)
    elif typ == "c_campus":
        fp = campus(rng, W, D)
    elif typ == "c_plant":
        fp = faceted(rng, W, D) if rng.random() < 0.7 else organic_band(rng, W, D * 0.8, round_ends=False)
    elif typ == "c_residential":
        fp = courtyard_block(rng, W, D)
    elif typ == "c_mall":
        fp = blob(rng, W, D) if rng.random() < 0.5 else organic_band(rng, W, D)
    else:
        fp = rng.choice([organic_band, blob])(rng, W, D) if rng.random() < 0.8 else faceted(rng, W, D)
    if rng.random() < 0.25:   # some buildings are drawn rotated on the sheet
        fp = affinity.rotate(fp, rng.uniform(-25, 25), origin="centroid")
    x0, y0, _, _ = fp.bounds
    return affinity.translate(fp, -x0, -y0)


# ------------------------------------------------------------------ layouts
def _normal_cuts(ring, inside, step_rng, depth, rng, outward=False):
    """Cut lines perpendicular to a (curved) ring, every few metres, reaching `depth` into the building."""
    cuts = []
    L = ring.length
    s = rng.uniform(0, step_rng[1])
    while s < L:
        p, q = ring.interpolate(s), ring.interpolate((s + 0.6) % L)
        tx, ty = q.x - p.x, q.y - p.y
        n = math.hypot(tx, ty) or 1.0
        nx, ny = -ty / n, tx / n
        probe = Point(p.x + nx * 0.6, p.y + ny * 0.6)
        if inside.contains(probe) == outward:
            nx, ny = -nx, -ny
        cuts.append(LineString([(p.x - nx * 0.5, p.y - ny * 0.5), (p.x + nx * depth, p.y + ny * depth)]))
        s += rng.uniform(*step_rng)
    return cuts


def _split_by_lines(area, lines):
    if area.is_empty:
        return []
    pieces = polygonize(unary_union([area.boundary] + [l.intersection(area.buffer(0.01)) for l in lines]))
    out = []
    for p in pieces:
        if p.area > 0.3 and area.buffer(0.02).contains(p.representative_point()):
            out.append(p)
    return out


def _merge_small(polys, min_area, min_width=1.8):
    """Slivers join the neighbour they share the longest wall with."""
    polys = [p for p in polys if p.area > 0.05]
    changed = True
    while changed:
        changed = False
        for i, p in enumerate(polys):
            mrr = p.minimum_rotated_rectangle
            sides = [LineString(mrr.exterior.coords[k:k + 2]).length for k in range(2)] if mrr.geom_type == "Polygon" else [0, 0]
            if p.area >= min_area and min(sides) >= min_width:
                continue
            best, bl = None, 0.0
            for j, q in enumerate(polys):
                if j == i:
                    continue
                sh = p.boundary.intersection(q.buffer(0.02)).length
                if sh > bl:
                    best, bl = j, sh
            if best is None or bl < 0.3:
                continue
            merged = _largest(_clean(unary_union([p, polys[best]]).buffer(0.01).buffer(-0.01)))
            if merged is None:
                continue
            polys[best] = merged
            polys.pop(i)
            changed = True
            break
    return polys


def _no_holes(polys):
    """Rooms are simple polygons (the vector truth stores outer rings only): annuli are split in two."""
    out, stack = [], list(polys)
    while stack:
        p = stack.pop()
        if not isinstance(p, Polygon) or p.is_empty:
            continue
        if not p.interiors:
            out.append(p)
            continue
        c = Polygon(p.interiors[0]).centroid
        x0, y0, x1, y1 = p.bounds
        halves = [box(x0 - 1, y0 - 1, c.x, y1 + 1), box(c.x, y0 - 1, x1 + 1, y1 + 1)]
        for h in halves:
            stack += rh.parts(p.intersection(h))
    return out


def layout_ring(fp, rng, typ, diff):
    """Rooms along every facade (outer and courtyard), ring corridors behind them, a core in the middle."""
    th = TYPES[typ]
    ext = Polygon(fp.exterior)
    holes = [Polygon(h) for h in fp.interiors]
    d1 = rng.uniform(6.5, 10.5) if typ != "c_residential" else rng.uniform(5.5, 7.5)
    cw = rng.uniform(2.2, 3.4)
    jr = 2 if typ in ("c_plant",) else 1
    rooms = []
    taken = Polygon()

    def add(geom, kind):
        nonlocal taken
        g = _clean(geom.intersection(fp).difference(taken))
        if g.is_empty:
            return []
        taken = unary_union([taken, g])
        return [(p, kind) for p in rh.parts(g) if p.area > 0.5]

    band = add(fp.difference(ext.buffer(-d1, join_style=jr)), "band")
    hole_bands = []
    for h in holes:
        hole_bands += add(h.buffer(d1 * rng.uniform(0.7, 1.0), join_style=jr), "hband")
    corr = add(ext.buffer(-d1, join_style=jr).difference(ext.buffer(-d1 - cw, join_style=jr)), "corridor")
    for h in holes:
        corr += add(h.buffer(d1 + cw, join_style=jr).difference(h.buffer(d1, join_style=jr)), "corridor")
    core = _clean(fp.difference(taken))
    # facade rooms: cut perpendicular to the facade
    step = (3.6, 9.0) if typ in ("c_hospital", "c_residential", "c_office") else (5.0, 16.0)
    cuts = _normal_cuts(fp.exterior, ext, step, d1 + 1.5, rng)
    band_rooms = []
    for p, _ in band:
        band_rooms += _split_by_lines(p, cuts)
    for h in holes:
        hc = _normal_cuts(h.exterior, h, step, d1 + 1.5, rng, outward=True)
        for p, _ in hole_bands:
            if p.distance(h) < 0.5:
                band_rooms += _split_by_lines(p, hc)
    band_rooms = _merge_small(band_rooms, 9.0)
    # cross corridors through the core (connect the ring corridors, like hospital spines)
    spokes = []
    if not core.is_empty:
        x0, y0, x1, y1 = core.bounds
        for _ in range(rng.randint(1, 3) if (x1 - x0) > 40 else rng.randint(0, 1)):
            x = rng.uniform(x0 + 0.2 * (x1 - x0), x1 - 0.2 * (x1 - x0))
            s = box(x - cw / 2, y0 - 1, x + cw / 2, y1 + 1)
            if rng.random() < 0.3:
                s = affinity.rotate(s, rng.uniform(-30, 30), origin=(x, (y0 + y1) / 2))
            spokes.append(s)
        if rng.random() < 0.5 and (y1 - y0) > 22:
            y = (y0 + y1) / 2 + rng.uniform(-4, 4)
            spokes.append(box(x0 - 1, y - cw / 2, x1 + 1, y + cw / 2))
    spoke_area = _clean(unary_union(spokes).intersection(core)) if spokes else Polygon()
    core = _clean(core.difference(spoke_area))
    atrium = []
    if typ in ("c_mall", "c_terminal", "c_campus") and not core.is_empty and rng.random() < 0.75:
        big = _largest(core)
        inner = big.buffer(-4)
        if not inner.is_empty and inner.area > 200:
            c = inner.centroid
            bx0, by0, bx1, by1 = inner.bounds
            rx, ry = min((bx1 - bx0) * 0.3, 30), min((by1 - by0) * 0.38, 14)
            ell = affinity.scale(Point(c.x, c.y).buffer(1, 64), rx, ry).intersection(inner)
            if ell.area > 80:
                gal = ell.buffer(rng.uniform(3, 5)).difference(ell).intersection(big)
                atrium = [(_largest(ell), "atrium")]
                spoke_area = unary_union([spoke_area, gal])
                core = _clean(core.difference(ell.buffer(rng.uniform(3, 5))))
    core_rooms = []
    for p in rh.parts(core):
        if p.area < 3:
            continue
        for q, k in rh.bsp(p, rng, th["room"], 0.15, oblique_p=0.04 * max(0, diff - 2)):
            core_rooms.append((q, k))
    out = [(p, "room") for p in band_rooms]
    out += [(p, "corridor") for p, _ in corr]
    out += [(p, "corridor") for p in rh.parts(spoke_area) if p.area > 1.0]
    out += atrium + core_rooms
    return out


def layout_plant(fp, rng, typ, diff):
    """Process plant: big halls; a service spine (2.4 m corridor) with small rooms on both sides; admin wing."""
    th = TYPES[typ]
    x0, y0, x1, y1 = fp.bounds
    W, D = x1 - x0, y1 - y0
    t = rng.uniform(0.38, 0.62)
    sd = rng.uniform(16, 24)
    strip = box(x0 - 1, y0 + D * t - sd / 2, x1 + 1, y0 + D * t + sd / 2)
    rooms = []
    sp = _clean(fp.intersection(strip))
    for p in rh.parts(sp):
        if p.area > 30:
            rooms += [(q, k) for q, k in rh.double_loaded(p, rng, (25, 180))]
    rest = _clean(fp.difference(strip))
    for p in rh.parts(rest):
        if p.area < 5:
            continue
        for q, k in rh.bsp(p, rng, th["room"], 0.08):
            rooms.append((q, "hall" if q.area > 300 else k))
    # split the biggest halls' corner off as small stores / plant rooms (rooms inside rooms, angled walls)
    return rooms


def _special(rooms, rng, typ, diff):
    """Stairs, lift cores, toilets, shafts, names."""
    small = [r for r in rooms if r["kind"] == "room" and 8 < r["poly"].area < 45]
    rng.shuffle(small)
    k = 0
    for r in small[: rng.randint(2, 5)]:
        r["kind"] = rng.choice(["stair", "stair", "spiral"]) if diff >= 4 and rng.random() < 0.2 else "stair"
        k += 1
    for r in small[k: k + rng.randint(1, 3)]:
        r["kind"] = "toilet"
        r["name"] = rng.choice(["MALE TOILET", "FEMALE TOILET", "TOILET", "WC"])
        k += 1
    for r in small[k: k + rng.randint(0, 3)]:
        r["kind"] = "void"
        r["name"] = rng.choice(["SHAFT", "DUCT", "RISER", "OTS", "VOID", "AHU SHAFT"])
        k += 1
    cand = [r for r in rooms if r["kind"] == "room" and 10 < r["poly"].area < 40]
    if cand and rng.random() < 0.8:   # a lift core: 2-4 cars in a row and a lobby
        core = rng.choice(cand)
        bx0, by0, bx1, by1 = core["poly"].bounds
        n = max(1, min(4, int((bx1 - bx0) // 2.3)))
        cells = []
        for i in range(n):
            c = core["poly"].intersection(box(bx0 + i * (bx1 - bx0) / n, by0, bx0 + (i + 1) * (bx1 - bx0) / n, min(by1, by0 + 2.4)))
            if c.area > 2 and isinstance(c, Polygon):
                cells.append(c)
        rest = core["poly"].difference(unary_union(cells)) if cells else core["poly"]
        if cells and rh.parts(rest):
            rooms.remove(core)
            for i, c in enumerate(cells):
                rooms.append(dict(poly=c, kind="lift", name=f"LIFT L{i + 1}", part=0))
            for q in rh.parts(rest):
                if q.area > 1:
                    rooms.append(dict(poly=q, kind="corridor", name="LIFT LOBBY", part=0))
    names = ROOM_NAMES[typ]
    for r in rooms:
        if r["name"]:
            continue
        if r["kind"] in ("stair", "spiral"):
            r["name"] = rng.choice(["STAIR", "STAIR-1", "STAIR-2", "FIRE ESCAPE", ""])
        elif r["kind"] == "atrium":
            r["name"] = rng.choice(["ATRIUM (OPEN TO ABOVE)", "ATRIUM", "VOID (OPEN TO ABOVE)"])
        elif r["kind"] == "corridor":
            r["name"] = rng.choice(["", "", "CORRIDOR", "2,400 mm WIDE SERVICE CORRIDOR", "GALLERY"]) if r["poly"].area > 60 else ""
        else:
            r["name"] = rng.choice(names) if rng.random() < 0.85 else ""
            if CJK_FONT and rng.random() < 0.06:
                r["name"] = rng.choice(CJK_NAMES)


def build(rng, typ, diff):
    """A render_hard.Plan for one complex building."""
    th = TYPES[typ]
    plan = rh.Plan()
    plan.diff = diff
    plan.t_ext = rng.uniform(*th["w_ext"])
    plan.t_int = rng.uniform(*th["w_int"])
    fp = make_footprint(rng, typ)
    plan.footprint = fp.buffer(0.001).buffer(-0.001)
    if typ == "c_plant" and rng.random() < 0.75:
        lr = layout_plant(fp, rng, typ, diff)
    else:
        lr = layout_ring(fp, rng, typ, diff)
    polys = _no_holes([p for p, _ in lr])
    kinds = []
    for p in polys:   # kind of the piece it came from
        src = max(lr, key=lambda e: e[0].intersection(p).area if e[0].intersects(p) else 0.0)
        kinds.append(src[1])
    rooms = [dict(poly=p, kind=k, name="", part=0) for p, k in zip(polys, kinds) if p.area > 0.8]
    # small pieces of corridor / band merge into neighbours, everything must stay a simple polygon
    rooms = [r for r in rooms if isinstance(r["poly"], Polygon)]
    if typ == "c_office":
        for r in rooms:
            if r["kind"] == "room" and r["poly"].area > 110:
                r["kind"] = "open"
    if typ == "c_campus":
        for r in rooms:
            if r["kind"] == "room" and r["poly"].area > 140 and rng.random() < 0.4:
                r["kind"] = "auditorium"
    _special(rooms, rng, typ, diff)
    items = rh.furnish(rooms, th, rng, diff)
    plan.rooms = rooms
    plan.items = items
    # structural grid and columns on it
    x0, y0, x1, y1 = fp.bounds
    s = rng.choice([7.5, 8.0, 8.4, 9.0]) if typ != "c_plant" else rng.choice([7.5, 8.0, 8.5, 10.0, 12.0])
    xs = list(np.arange(x0 + rng.uniform(0, s), x1, s * rng.choice([1.0, 1.0, 1.5])))
    ys = list(np.arange(y0 + rng.uniform(0, s), y1, s))
    plan.grid = (xs, ys, s)
    if rng.random() < 0.8:
        size = rng.uniform(0.45, 0.8)
        inner = fp.buffer(-0.4)
        round_c = rng.random() < 0.25
        for x in xs:
            for y in ys:
                g = Point(x, y).buffer(size / 2, 12) if round_c else box(x - size / 2, y - size / 2, x + size / 2, y + size / 2)
                if inner.contains(g) and rng.random() < 0.9:
                    plan.items.append(("column", g, {}))
    plan.v7 = dict(type=typ)
    return plan


# ------------------------------------------------------------------ extra drawing (hooked into render_hard.draw_sheet)
def _layer(shape):
    return np.zeros(shape[:2], np.uint8)


def _put(cv, layer, col, allow):
    on = (layer > 0) & allow
    cv.img[on] = col
    return on


def _free(cv, keep_from_walls=2):
    """Pixels where overlays may draw: not on walls, doors, windows or columns."""
    struct = np.isin(cv.mask, [rh.WALL, rh.DOOR, rh.WINDOW, rh.COLUMN]).astype(np.uint8)
    if keep_from_walls:
        struct = cv2.dilate(struct, np.ones((2 * keep_from_walls + 1,) * 2, np.uint8))
    return struct == 0


def draw_grid(cv, plan, rng, st):
    """Structural grid lines over the whole plan, bubbles with numbers / letters, dimension chains in mm."""
    xs, ys, s = plan.grid
    H, W = cv.mask.shape
    ink = st["ink"]
    col = ink if rng.random() < 0.55 else rng.choice([st["faint"], (90, 90, 90), (60, 60, 160)])
    x0, y0, x1, y1 = plan.footprint.bounds
    top, left = cv.p(x0, y0)[1], cv.p(x0, y0)[0]
    bottom, right = H - cv.p(x1, y1)[1], W - cv.p(x1, y1)[0]
    r = max(5.0, min(cv.ppm * rng.uniform(0.7, 1.1), 18))
    size = max(7, r * 1.15)
    lay = _layer(cv.mask.shape)
    sides = [k for k, room in (("top", top), ("left", left), ("bottom", bottom), ("right", right)) if room > 4 * r + 10]
    if rng.random() < 0.3 and "bottom" in sides:
        sides.remove("bottom")
    dash = rng.choice([(16, 3, 2, 3), (12, 4), None])
    for k, x in enumerate(xs):
        px = cv.p(x, 0)[0]
        ya = 2 * r + 4 if "top" in sides else cv.p(0, y0)[1] - 6
        yb = H - 2 * r - 4 if "bottom" in sides else cv.p(0, y1)[1] + 6
        _dash_line(lay, (px, ya), (px, yb), dash)
        if "top" in sides:
            cv2.circle(cv.img, (int(px), int(r + 3)), int(r), col, 1, cv2.LINE_AA)
            rh.text(cv, px, r + 3, str(k + 1), size, col)
        if "bottom" in sides:
            cv2.circle(cv.img, (int(px), int(H - r - 3)), int(r), col, 1, cv2.LINE_AA)
            rh.text(cv, px, H - r - 3, f"{k + 1}'" if rng.random() < 0.3 else str(k + 1), size, col)
    letters = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    for k, y in enumerate(ys):
        py = cv.p(0, y)[1]
        xa = 2 * r + 4 if "left" in sides else cv.p(x0, 0)[0] - 6
        xb = W - 2 * r - 4 if "right" in sides else cv.p(x1, 0)[0] + 6
        _dash_line(lay, (xa, py), (xb, py), dash)
        if "left" in sides:
            cv2.circle(cv.img, (int(r + 3), int(py)), int(r), col, 1, cv2.LINE_AA)
            rh.text(cv, r + 3, py, letters[k % len(letters)], size, col)
        if "right" in sides:
            cv2.circle(cv.img, (int(W - r - 3), int(py)), int(r), col, 1, cv2.LINE_AA)
            rh.text(cv, W - r - 3, py, letters[k % len(letters)], size, col)
    _put(cv, lay, col, _free(cv, 0) & (cv.mask != rh.WALL))
    # dimension chains between grid lines (mm), plus the overall size
    dcol = ink
    dsize = max(6.5, size * 0.85)
    if "top" in sides and len(xs) > 1:
        yy = 2 * r + 10 + dsize
        for a, b in zip(xs, xs[1:]):
            pa, pb = cv.p(a, 0)[0], cv.p(b, 0)[0]
            rh.polyline(cv.img, [(pa, yy), (pb, yy)], dcol, 1)
            for pp in (pa, pb):
                rh.polyline(cv.img, [(pp - 3, yy + 3), (pp + 3, yy - 3)], dcol, 1)
            rh.text(cv, (pa + pb) / 2, yy - dsize * 0.7, f"{(b - a) * 1000:,.0f}", dsize, dcol)
        if rng.random() < 0.7:
            y2 = yy - dsize * 1.9
            pa, pb = cv.p(xs[0], 0)[0], cv.p(xs[-1], 0)[0]
            if y2 > 2 * r + 4:
                rh.polyline(cv.img, [(pa, y2), (pb, y2)], dcol, 1)
                rh.text(cv, (pa + pb) / 2, y2 - dsize * 0.7, f"{(xs[-1] - xs[0]) * 1000:,.0f}", dsize, dcol)
    if "left" in sides and len(ys) > 1:
        xx = 2 * r + 10 + dsize
        for a, b in zip(ys, ys[1:]):
            pa, pb = cv.p(0, a)[1], cv.p(0, b)[1]
            rh.polyline(cv.img, [(xx, pa), (xx, pb)], dcol, 1)
            for pp in (pa, pb):
                rh.polyline(cv.img, [(xx - 3, pp + 3), (xx + 3, pp - 3)], dcol, 1)
            rh.text(cv, xx - dsize * 0.7, (pa + pb) / 2, f"{(b - a) * 1000:,.0f}", dsize, dcol, angle=90)


def _dash_line(lay, a, b, dash):
    if dash is None:
        cv2.line(lay, (int(a[0]), int(a[1])), (int(b[0]), int(b[1])), 255, 1, cv2.LINE_AA)
        return
    L = math.hypot(b[0] - a[0], b[1] - a[1])
    if L < 1:
        return
    ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
    t, k, on = 0.0, 0, True
    while t < L:
        seg = dash[k % len(dash)]
        if on:
            e = min(L, t + seg)
            cv2.line(lay, (int(a[0] + ux * t), int(a[1] + uy * t)), (int(a[0] + ux * e), int(a[1] + uy * e)), 255, 1, cv2.LINE_AA)
        t += seg
        k += 1
        on = not on


def tree(cv, lay, x, y, r, rng):
    """Landscape tree: scalloped crown with a few inner strokes."""
    n = rng.randint(7, 12)
    pts = []
    for i in range(n * 4):
        a = 2 * math.pi * i / (n * 4)
        rr = r * (0.82 + 0.18 * abs(math.sin(a * n / 2)))
        pts.append((x + rr * math.cos(a), y + rr * math.sin(a)))
    cv2.polylines(lay, [rh._ipts(pts)], True, 255, 1, cv2.LINE_AA, 4)
    for _ in range(rng.randint(2, 5)):
        a = rng.uniform(0, 2 * math.pi)
        rr = r * rng.uniform(0.2, 0.6)
        cv2.line(lay, (int(x), int(y)), (int(x + rr * math.cos(a)), int(y + rr * math.sin(a))), 255, 1, cv2.LINE_AA)


def draw_site(cv, plan, rng, st):
    """Around the building: rounded site boundary, road with kerbs, parking rows, trees; trees in courtyards."""
    G = cv.g
    ink = st["ink"]
    H, W = cv.mask.shape
    bg = cv.mask == BG
    lay = _layer(cv.mask.shape)
    fp = plan.footprint
    g1 = rng.uniform(4, 9)
    site = fp.buffer(g1, 24 if rng.random() < 0.7 else 2)
    rh.stroke(lay, G(Polygon(site.exterior)), 255, 1)
    if rng.random() < 0.7:
        road = Polygon(site.exterior).buffer(rng.uniform(6, 9), 24)
        rh.stroke(lay, G(Polygon(road.exterior)), 255, 1)
        mid = Polygon(site.exterior).buffer(rng.uniform(3, 4.5), 24).exterior
        mid_px = G(mid)
        pts = list(mid_px.coords)
        for i in range(0, len(pts) - 1, 2):
            cv2.line(lay, tuple(int(v) for v in pts[i]), tuple(int(v) for v in pts[i + 1]), 255, 1, cv2.LINE_AA)
    # parking rows in the margin
    if rng.random() < 0.6:
        x0, y0, x1, y1 = fp.bounds
        yb = y1 + g1 + rng.uniform(2, 6)
        xa = x0 + (x1 - x0) * rng.uniform(0.3, 0.6)
        for i in range(rng.randint(8, 24)):
            b = box(xa + i * 2.5, yb, xa + (i + 1) * 2.5, yb + 5)
            rh.stroke(lay, G(b), 255, 1)
    # trees: outside along the site, and in every courtyard
    spots = []
    ring = Polygon(site.exterior).buffer(rng.uniform(2, 5), 16).exterior
    for _ in range(rng.randint(6, 30)):
        p = ring.interpolate(rng.uniform(0, ring.length))
        spots.append((p.x, p.y, rng.uniform(1.6, 3.2)))
    for h in fp.interiors:
        hp = Polygon(h)
        for _ in range(int(hp.area / 25) + 3):
            p = rh.rand_point(hp, rng, inset=1.5)
            spots.append((p.x, p.y, rng.uniform(1.2, 2.6)))
        if rng.random() < 0.6:   # paths through the courtyard
            c = hp.centroid
            bx0, by0, bx1, by1 = hp.bounds
            for ln in (LineString([(bx0, c.y), (bx1, c.y + rng.uniform(-4, 4))]),
                       LineString([(c.x, by0), (c.x + rng.uniform(-4, 4), by1)])):
                seg = ln.intersection(hp)
                for l in rh.lines_of(seg):
                    rh.stroke(lay, G(l.buffer(0.8, cap_style=2)), 255, 1)
    for x, y, rr in spots:
        px, py = cv.p(x, y)
        tree(cv, lay, px, py, max(3.0, rr * cv.ppm), rng)
    col = rng.choice([ink, ink, (60, 140, 60), (110, 110, 110)])
    _put(cv, lay, col, bg)


def draw_plant(cv, plan, rng, st):
    """Process plant outside and inside: tank farm, cooling towers, pipe racks, cable trays, equipment skids."""
    G = cv.g
    ink = st["ink"]
    fp = plan.footprint
    free = _free(cv, 2)
    bg = cv.mask == BG
    lay_out, lay_in = _layer(cv.mask.shape), _layer(cv.mask.shape)
    x0, y0, x1, y1 = fp.bounds
    # tank farm beside the building (background)
    side_y = y0 - rng.uniform(6, 14) if rng.random() < 0.5 else y1 + rng.uniform(6, 14)
    n = rng.randint(2, 5)
    xa = x0 + (x1 - x0) * rng.uniform(0.2, 0.55)
    for i in range(n):
        r = rng.uniform(3, 6)
        cx = xa + i * (2 * r + rng.uniform(1.5, 4))
        c = Point(cx, side_y)
        if c.buffer(r).intersects(fp.buffer(1)):
            continue
        px, py = cv.p(cx, side_y)
        cv2.circle(lay_out, (int(px), int(py)), int(r * cv.ppm), 255, 1, cv2.LINE_AA)
        cv2.circle(lay_out, (int(px), int(py)), int(r * cv.ppm * 0.85), 255, 1, cv2.LINE_AA)
        rh.text(cv, px, py, f"T-0{i + 1}", max(7, r * cv.ppm * 0.35), ink)
    if rng.random() < 0.6:   # bund wall around the tanks
        b = box(xa - 3, side_y - 8, xa + n * 12, side_y + 8)
        if not b.intersects(fp.buffer(1)):
            rh.stroke(lay_out, G(b), 255, 1)
    # pipe racks: double dashed lines running through halls and out of the building
    for _ in range(rng.randint(2, 6)):
        vert = rng.random() < 0.5
        if vert:
            x = rng.uniform(x0, x1)
            a, b = (x, y0 - 10), (x, y1 + 10)
        else:
            y = rng.uniform(y0, y1)
            a, b = (x0 - 10, y), (x1 + 10, y)
        w = rng.uniform(1.0, 2.5)
        for off in (-w / 2, w / 2):
            pa = cv.p(a[0] + (off if vert else 0), a[1] + (0 if vert else off))
            pb = cv.p(b[0] + (off if vert else 0), b[1] + (0 if vert else off))
            _dash_line(lay_in, pa, pb, (10, 4))
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        for t in np.arange(0, L, rng.uniform(4, 7)):   # rack frames
            if vert:
                pa, pb = cv.p(a[0] - w / 2, a[1] + t), cv.p(a[0] + w / 2, a[1] + t)
            else:
                pa, pb = cv.p(a[0] + t, a[1] - w / 2), cv.p(a[0] + t, a[1] + w / 2)
            cv2.line(lay_in, (int(pa[0]), int(pa[1])), (int(pb[0]), int(pb[1])), 255, 1, cv2.LINE_AA)
    # equipment skids in halls: rectangles with nozzles, vessels (circles), motors
    halls = [r for r in plan.rooms if r["kind"] in ("hall", "room") and r["poly"].area > 250]
    for r in halls:
        inner = r["poly"].buffer(-2.0)
        if inner.is_empty:
            continue
        for _ in range(int(r["poly"].area / 90) + rng.randint(0, 6)):
            p = rh.rand_point(inner, rng)
            kind = rng.random()
            if kind < 0.4:
                s = rng.uniform(0.6, 1.8)
                px, py = cv.p(p.x, p.y)
                cv2.circle(lay_in, (int(px), int(py)), max(2, int(s * cv.ppm)), 255, 1, cv2.LINE_AA)
                if rng.random() < 0.5:
                    cv2.circle(lay_in, (int(px), int(py)), max(1, int(s * cv.ppm * 0.5)), 255, 1, cv2.LINE_AA)
            else:
                w_, h_ = rng.uniform(1.5, 6), rng.uniform(1, 3)
                g = box(p.x - w_ / 2, p.y - h_ / 2, p.x + w_ / 2, p.y + h_ / 2)
                if inner.contains(g):
                    rh.stroke(lay_in, G(g), 255, 1)
                    if rng.random() < 0.6:
                        rh.stroke(lay_in, G(g.buffer(-0.3, join_style=2)), 255, 1)
                    if rng.random() < 0.5:   # pipe from the skid
                        q = rh.rand_point(inner, rng)
                        pa, pb = cv.p(p.x, p.y), cv.p(q.x, p.y)
                        pc = cv.p(q.x, q.y)
                        cv2.polylines(lay_in, [np.array([pa, pb, pc], np.int32)], False, 255, 1, cv2.LINE_AA)
    _put(cv, lay_out, ink, bg)
    _put(cv, lay_in, ink if rng.random() < 0.7 else rng.choice([(90, 90, 90), (60, 60, 160)]), free)


def draw_room_areas(cv, plan, rng, st):
    """Second label line under room names: area and finished floor level, like the samples."""
    ink = st["ink"]
    for r in plan.rooms:
        if not r["name"] or r["kind"] in ("corridor", "lift", "void") or rng.random() < 0.35:
            continue
        p = r["poly"].representative_point()
        x, y = cv.p(p.x, p.y)
        b = r["poly"].bounds
        size = max(6.5, min(max(0.3, min(b[2] - b[0], b[3] - b[1]) * 0.07), 1.0) * cv.ppm)
        s = rng.choice([f"({r['poly'].area:,.0f} m²)", f"({r['poly'].area:,.0f} m²)", "FFL +0.300", "FFL ±0.000",
                        f"({rng.randint(4, 24)} BEDS)"])
        rh.text(cv, x, y + size * 2.3, s, size, ink)


_ORIG_DRAW_SHEET = rh.draw_sheet
_ORIG_SHEET_STYLE = rh.sheet_style
_FORCE = {"mode": None}


def _draw_sheet(cv, plan, rng, st, diff):
    v7 = getattr(plan, "v7", None)
    if v7 is None:
        return _ORIG_DRAW_SHEET(cv, plan, rng, st, diff)
    if rng.random() < 0.85:
        draw_site(cv, plan, rng, st)
    if v7["type"] == "c_plant" or rng.random() < 0.08:
        draw_plant(cv, plan, rng, st)
    if rng.random() < 0.9:
        draw_grid(cv, plan, rng, st)
    draw_room_areas(cv, plan, rng, st)
    if rng.random() < 0.25:
        _ORIG_DRAW_SHEET(cv, plan, rng, st, diff)


def _sheet_style(rng, theme, diff):
    st = _ORIG_SHEET_STYLE(rng, theme, diff)
    if theme in TYPES:
        # architectural CAD sheets: mostly black line-work on white, some colour CAD layers, few dark / blueprint
        mode = _FORCE["mode"] or rng.choices(["white", "grey", "sepia", "dark", "blueprint"], [78, 8, 6, 5, 3])[0]
        if mode == "white":
            st.update(mode="white", bg=(255, 255, 255), ink=(rng.randint(0, 35),) * 3, faint=(170, 170, 170))
        elif mode == "grey":
            st.update(mode="grey", bg=(238, 238, 238), ink=(30, 30, 30), faint=(160, 160, 160))
        elif mode == "sepia":
            st.update(mode="sepia", bg=(205, 228, 240), ink=(40, 50, 70), faint=(150, 165, 180))
        elif mode == "dark":
            st.update(mode="dark", bg=(22, 20, 18), ink=(235, 235, 235), faint=(90, 90, 90))
        else:
            st.update(mode="blueprint", bg=(120, 60, 20), ink=(250, 240, 230), faint=(170, 120, 80))
        st["walls"] = rng.choices(["outline_hatch", "poche", "solid", "mixed", "outline", "thin", "cad_colour", "material"],
                                  [18, 16, 16, 16, 12, 8, 10, 4])[0]
        if st["walls"] in ("material", "cad_colour") and mode not in ("white", "grey"):
            st["walls"] = "solid"
        st["fills"] = rng.random() < 0.06
    return st


rh.draw_sheet = _draw_sheet
rh.sheet_style = _sheet_style


# ------------------------------------------------------------------ sheets: title block, frame, presentation sheets
def _canvas(img):
    cv = rh.Canvas(img.shape[1], img.shape[0], 1.0, 0, 0, (255, 255, 255))
    cv.img = img
    return cv


def _pad(img, mask, lines, gt, left, top, right, bottom, bg):
    H, W = mask.shape
    out = np.empty((H + top + bottom, W + left + right, 3), np.uint8)
    out[:] = bg
    out[top:top + H, left:left + W] = img
    m = np.zeros(out.shape[:2], np.uint8)
    m[top:top + H, left:left + W] = mask
    l_ = np.zeros(out.shape[:2], np.uint8)
    l_[top:top + H, left:left + W] = lines
    return out, m, l_, gt_affine(gt, 1.0, left, top)


def gt_affine(gt, f, dx, dy):
    def sc(pts):
        return [[round(x * f + dx, 1), round(y * f + dy, 1)] for x, y in pts]
    return dict(rooms=[{**r, "polygon": sc(r["polygon"])} for r in gt["rooms"]],
                doors=[{**d, "line": sc(d["line"])} for d in gt["doors"]],
                windows=[{**w, "line": sc(w["line"])} for w in gt["windows"]],
                wall_lines=[sc(l) for l in gt["wall_lines"]])


def title_strip(img, mask, x, y, w, h, rng, typ, ink, small=False):
    """Title block: legend of wall types, notes, key plan (the building's silhouette), project, drawing no."""
    cv = _canvas(img)
    size = max(7.0, min(w * 0.055, 15))
    cv2.rectangle(img, (int(x), int(y)), (int(x + w), int(y + h)), ink, 1)
    yy = y + size * 1.2
    blocks = ["LEGEND :", "NOTES :", "KEY PLAN :", "PROJECT :", "DRAWING :", "DWG"] if not small else \
        ["LEGEND", "NOTES", "PROJECT", "DRAWING", "DWG"]
    for blk in blocks:
        if yy > y + h - size * 2:
            break
        cv2.line(img, (int(x), int(yy - size * 1.1)), (int(x + w), int(yy - size * 1.1)), ink, 1)
        rh.text(cv, x + size * 0.6, yy, blk, size, ink, anchor="lm", bold=True)
        yy += size * 1.6
        if blk.startswith("LEGEND"):
            for name in rng.sample(["R.C.C. WALL / COLUMN", "BLOCK WALL (200 mm)", "PARTITION WALL (100 mm)",
                                    "GLAZING / CURTAIN WALL", "DOOR WITH SWING", "DOUBLE DOOR", "SLIDING DOOR",
                                    "ROLLER SHUTTER", "EQUIPMENT (INDICATIVE)", "PIPE RACK (OVERHEAD)",
                                    "CABLE TRAY (OVERHEAD)", "FIRE RATED WALL"], rng.randint(4, 9)):
                if yy > y + h - size * 3:
                    break
                sx = x + size * 0.8
                k = rng.random()
                if k < 0.4:
                    cv2.rectangle(img, (int(sx), int(yy - size * 0.3)), (int(sx + size * 2.4), int(yy + size * 0.3)), ink, 1)
                    rh.pattern(img, _rect_mask(img.shape, sx, yy - size * 0.3, size * 2.4, size * 0.6), "diag", 3, ink, 1)
                elif k < 0.7:
                    cv2.line(img, (int(sx), int(yy)), (int(sx + size * 2.4), int(yy)), ink, 2)
                else:
                    cv2.line(img, (int(sx), int(yy - 2)), (int(sx + size * 2.4), int(yy - 2)), ink, 1)
                    cv2.line(img, (int(sx), int(yy + 2)), (int(sx + size * 2.4), int(yy + 2)), ink, 1)
                rh.text(cv, sx + size * 3.0, yy, name, size * 0.8, ink, anchor="lm")
                yy += size * 1.25
        elif blk.startswith("NOTES"):
            for i, note in enumerate(rng.sample(["ALL DIMENSIONS ARE IN mm.", "FFL ±0.000 = 100.000 m.",
                                                 "REFER MEP DRAWINGS FOR SERVICES.", "EQUIPMENT LAYOUT IS INDICATIVE.",
                                                 "READ WITH STRUCTURAL DRAWINGS.", "DO NOT SCALE FROM DRAWING."],
                                                rng.randint(2, 4))):
                if yy > y + h - size * 3:
                    break
                rh.text(cv, x + size * 0.8, yy, f"{i + 1}. {note}", size * 0.75, ink, anchor="lm")
                yy += size * 1.1
        elif blk.startswith("KEY PLAN"):
            kh = min(h * 0.12, w * 0.5)
            sil = (mask != BG).astype(np.uint8) * 255
            if sil.any() and yy + kh < y + h:
                ys_, xs_ = np.nonzero(sil)
                crop = sil[ys_.min():ys_.max() + 1, xs_.min():xs_.max() + 1]
                f = min((w - 2 * size) / crop.shape[1], kh / crop.shape[0])
                small_ = cv2.resize(crop, (max(1, int(crop.shape[1] * f)), max(1, int(crop.shape[0] * f))), interpolation=cv2.INTER_AREA)
                edge = cv2.morphologyEx((small_ > 127).astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
                ox, oy = int(x + size), int(yy)
                sub = img[oy:oy + edge.shape[0], ox:ox + edge.shape[1]]
                e = edge[:sub.shape[0], :sub.shape[1]]
                sub[e] = ink
                yy += kh + size
        elif blk.startswith("PROJECT"):
            rh.text(cv, x + size * 0.8, yy, PROJECTS[typ], size * 0.85, ink, anchor="lm")
            yy += size * 1.8
        elif blk.startswith("DRAWING"):
            rh.text(cv, x + size * 0.8, yy, rng.choice(["GROUND FLOOR PLAN", "FIRST FLOOR PLAN", "TYPICAL FLOOR PLAN",
                                                        "GROUND FLOOR PLAN (PROCESS & UTILITIES)"]), size * 0.85, ink, anchor="lm")
            yy += size * 1.3
            rh.text(cv, x + size * 0.8, yy, f"SCALE : 1:{rng.choice([200, 250, 300, 400])}    DATE : 10 DEC 2026",
                    size * 0.7, ink, anchor="lm")
            yy += size * 1.8
        else:
            rh.text(cv, x + w / 2, yy + size * 0.6, f"{rng.choice('AHRMT')}-{rng.randint(100, 1999)}", size * 1.6, ink)
            yy += size * 2.5
    rh.render_texts(cv, rng)
    return cv.img


def _rect_mask(shape, x, y, w, h):
    m = np.zeros(shape[:2], bool)
    m[int(y):int(y + h), int(x):int(x + w)] = True
    return m


def caption(img, x, y, num, s, scale, size, ink, rng):
    cv = _canvas(img)
    r = size * 0.9
    cv2.circle(img, (int(x + r), int(y)), int(r), ink, 1, cv2.LINE_AA)
    rh.text(cv, x + r, y, f"{num:02d}", size * 0.8, ink)
    rh.text(cv, x + 2 * r + size * 0.6, y - size * 0.25, s, size, ink, anchor="lm", bold=True)
    rh.text(cv, x + 2 * r + size * 0.6, y + size * 0.95, f"SCALE 1:{scale}", size * 0.75, ink, anchor="lm")
    rh.render_texts(cv, rng)
    return cv.img


def render_building(rng, np_rng, typ=None, diff=None, mode=None):
    typ = typ or rng.choices(list(TYPE_WEIGHTS), list(TYPE_WEIGHTS.values()))[0]
    diff = diff or rng.choices([3, 4, 5], [25, 40, 35])[0]
    _FORCE["mode"] = mode
    try:
        plan = build(rng, typ, diff)
        img, mask, lines, meta, gt = rh.draw_plan(plan, rng, np_rng, typ, diff)
    finally:
        _FORCE["mode"] = None
    meta["kind"] = "complex_v7"
    meta["building"] = typ
    return img, mask, lines, meta, gt


def single_sheet(rng, np_rng, typ=None):
    """One building on a drawing sheet with frame and title block at the right."""
    img, mask, lines, meta, gt = render_building(rng, np_rng, typ)
    bg = tuple(int(v) for v in img[1, 1])
    ink = (20, 20, 20) if sum(bg) > 380 else (230, 230, 230)
    H, W = mask.shape
    if rng.random() < 0.85:
        tw = int(W * rng.uniform(0.16, 0.22))
        m = int(min(W, H) * 0.015) + 4
        img, mask, lines, gt = _pad(img, mask, lines, gt, m, m, tw + 2 * m, m, bg)
        H2, W2 = mask.shape
        cv2.rectangle(img, (m // 2, m // 2), (W2 - m // 2, H2 - m // 2), ink, 2)
        img = title_strip(img, mask, W2 - tw - m, m, tw, H2 - 2 * m, rng, meta["building"], ink)
        meta["sheet"] = "single+title"
    return img, mask, lines, meta, gt


def presentation_sheet(rng, np_rng, out_w=2400, out_h=1600):
    """2-5 buildings on one sheet, each in its own frame with caption and title strip (like the samples)."""
    layout = rng.choice(["5", "5", "4", "3", "2"])
    gap = 8
    if layout == "5":
        cells = [(0, 0, 0.5, 0.33), (0.5, 0, 0.5, 0.33), (0, 0.33, 0.5, 0.33), (0.5, 0.33, 0.5, 0.33), (0, 0.66, 1.0, 0.34)]
    elif layout == "4":
        cells = [(0, 0, 0.5, 0.5), (0.5, 0, 0.5, 0.5), (0, 0.5, 0.5, 0.5), (0.5, 0.5, 0.5, 0.5)]
    elif layout == "3":
        cells = [(0, 0, 1.0, 0.33), (0, 0.33, 1.0, 0.33), (0, 0.66, 1.0, 0.34)]
    else:
        cells = [(0, 0, 0.5, 1.0), (0.5, 0, 0.5, 1.0)] if rng.random() < 0.5 else [(0, 0, 1.0, 0.5), (0, 0.5, 1.0, 0.5)]
    sheet = np.full((out_h, out_w, 3), 255, np.uint8)
    smask = np.zeros((out_h, out_w), np.uint8)
    slines = np.zeros((out_h, out_w), np.uint8)
    gts, metas = [], []
    ink = (20, 20, 20)
    types = list(TYPE_WEIGHTS)
    rng.shuffle(types)
    for i, (cx, cy, cw, ch) in enumerate(cells):
        x, y = int(cx * out_w) + gap, int(cy * out_h) + gap
        w, h = int(cw * out_w) - 2 * gap, int(ch * out_h) - 2 * gap
        typ = "c_terminal" if (cw > 0.9 and rng.random() < 0.6) else types[i % len(types)]
        img, mask, lines, meta, gt = render_building(rng, np_rng, typ, mode="white")
        tw = int(w * (0.13 if cw > 0.9 else 0.2))
        cap_h = int(max(22, h * 0.09))
        aw, ah = w - tw - 12, h - cap_h - 8
        f = min(aw / mask.shape[1], ah / mask.shape[0])
        if f < 1:
            img, mask, lines = damage_v6.shrink(img, mask, lines, f)
            gt = gt_affine(gt, f, 0, 0)
        else:
            f = 1.0
        ox, oy = x + 6 + (aw - mask.shape[1]) // 2, y + 4 + (ah - mask.shape[0]) // 2
        sheet[oy:oy + mask.shape[0], ox:ox + mask.shape[1]] = img
        smask[oy:oy + mask.shape[0], ox:ox + mask.shape[1]] = mask
        slines[oy:oy + mask.shape[0], ox:ox + mask.shape[1]] = lines
        gts.append(gt_affine(gt, 1.0, ox, oy))
        cv2.rectangle(sheet, (x, y), (x + w, y + h), ink, 2)
        sub_mask = np.zeros_like(smask)
        sub_mask[oy:oy + mask.shape[0], ox:ox + mask.shape[1]] = mask
        sheet = title_strip(sheet, sub_mask, x + w - tw, y, tw, h, rng, typ, ink, small=True)
        sheet = caption(sheet, x + 10, y + h - cap_h / 2 - 2, i + 1,
                        CAPTIONS[typ].format(l=f"{rng.randint(1, 5):02d}"), rng.choice([200, 250, 300, 400]),
                        max(9, cap_h * 0.38), ink, rng)
        meta["panel_scale"] = round(f, 3)
        metas.append(meta)
    # merge the vector truth of all panels (room indices of doors move with each panel)
    rooms, doors, windows, wl = [], [], [], []
    for g in gts:
        off = len(rooms)
        rooms += g["rooms"]
        doors += [{**d, "rooms": [a + off if a >= 0 else a for a in d["rooms"]]} for d in g["doors"]]
        windows += g["windows"]
        wl += g["wall_lines"]
    gt = dict(rooms=rooms, doors=doors, windows=windows, wall_lines=wl)
    m0 = metas[0]
    meta = dict(kind="complex_v7_sheet", theme="sheet", building="sheet", difficulty=max(m["difficulty"] for m in metas),
                style=dict(mode="white", walls="+".join(m["style"]["walls"] for m in metas), fills=False, void=""),
                panels=[dict(building=m["building"], scale=m["panel_scale"], walls=m["style"]["walls"]) for m in metas],
                px_per_m=round(min(m["px_per_m"] * m["panel_scale"] for m in metas), 3),
                wall_px=round(min(m["wall_px"] * m["panel_scale"] for m in metas), 2),
                ext_wall_px=m0["ext_wall_px"], rooms=len(rooms), doors=len(doors), windows=len(windows))
    return sheet, smask, slines, meta, gt


def render(rng, np_rng, theme=None):
    """(image, mask, centre-lines, meta, vector truth) for one v7 complex drawing."""
    if theme == "sheet" or (theme is None and rng.random() < 0.3):
        return presentation_sheet(rng, np_rng)
    return single_sheet(rng, np_rng, theme)
