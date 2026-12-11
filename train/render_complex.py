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

Labels follow render_hard: building floor 4, walls 1, doors 2, windows 3, columns 5, AP / antenna 6, stairs 14,
atrium / shafts 15, plus two run 7 classes: 16 RF device (splitter, coupler, combiner, riser, via, BBU / RRU box) and
17 equipment / fixture (machines, tanks, vessels, skids, racks, shelves, beds, WC, conveyors).
DAS drawings (draw_das): antennas, splitters, couplers, risers and cable runs as RF design tools export them,
wall material colours, shaft call-outs, pictogram legend.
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

import audit_v6
import damage_v6
import render_hard as rh
import render_programs as rprog

BG, WALL, FLOOR, VOID, COLUMN = rh.BG, rh.WALL, rh.FLOOR, rh.VOID, rh.COLUMN
RF_DEVICE, EQUIP = rh.RF_DEVICE, rh.EQUIPMENT
CJK_FONT = next((p for p in (r"C:\Windows\Fonts\YuGothM.ttc", r"C:\Windows\Fonts\msyh.ttc",
                             r"C:\Windows\Fonts\SimsunExtG.ttf") if os.path.exists(p)), None)

# ------------------------------------------------------------------ building types (drawing settings for render_hard)
_BASE = dict(layout=("bsp",), rf=0.08, mep=0.2, void=0.05, cols=0.0)
TYPES = {
    "c_hospital":    dict(_BASE, w=(90, 160), d=(35, 60), room=(14, 45), furn="hospital", w_ext=(0.3, 0.5), w_int=(0.1, 0.2)),
    "c_campus":      dict(_BASE, w=(110, 170), d=(45, 70), room=(20, 90), furn="school", w_ext=(0.3, 0.5), w_int=(0.1, 0.2)),
    "c_mall":        dict(_BASE, w=(100, 160), d=(45, 70), room=(60, 260), furn="retail", w_ext=(0.3, 0.55), w_int=(0.12, 0.25)),
    "c_terminal":    dict(_BASE, w=(200, 300), d=(40, 60), room=(40, 300), furn="retail", w_ext=(0.3, 0.55), w_int=(0.12, 0.25)),
    "c_plant":       dict(_BASE, w=(100, 150), d=(60, 100), room=(400, 2600), furn="industrial", w_ext=(0.3, 0.6), w_int=(0.15, 0.35)),
    "c_residential": dict(_BASE, w=(55, 90), d=(55, 90), room=(10, 30), furn="home", w_ext=(0.25, 0.45), w_int=(0.1, 0.18)),
    "c_office":      dict(_BASE, w=(70, 130), d=(30, 55), room=(25, 180), furn="office", w_ext=(0.25, 0.45), w_int=(0.08, 0.16)),
    "c_parking":     dict(_BASE, w=(90, 160), d=(45, 75), room=(500, 2400), furn="industrial", w_ext=(0.25, 0.45), w_int=(0.15, 0.3)),
}
for _k, _v in TYPES.items():
    rh.THEMES[_k] = _v
TYPE_WEIGHTS = {"c_plant": 24, "c_hospital": 16, "c_campus": 14, "c_mall": 13, "c_terminal": 11, "c_office": 12, "c_parking": 8,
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
    "c_parking": ["ELECTRICAL ROOM", "PUMP ROOM", "STORE", "FIRE CONTROL ROOM", "DG ROOM", "HVAC SHAFT", "LIFT LOBBY",
                  "SMOKE EXTRACT FAN ROOM", "SECURITY", "METER ROOM", "TOILET"],
    "c_office": ["OPEN OFFICE", "MEETING", "CONF. ROOM", "PANTRY", "SERVER ROOM", "HR", "RECEPTION", "BOARD ROOM",
                 "HUDDLE", "CABIN", "STORE", "TRAINING ROOM"],
}
CJK_NAMES = ["作業廠房", "裝卸平台", "空調機房", "管理室", "垃圾暫存區", "昇降機間", "電氣室", "會議室", "倉庫"]
PROJECTS = {"c_hospital": "MULTI SPECIALITY HOSPITAL", "c_campus": "RESEARCH & INNOVATION CAMPUS",
            "c_mall": "MIXED-USE RETAIL & COMMERCIAL", "c_terminal": "AIRPORT TERMINAL / CONVENTION FACILITY",
            "c_plant": "INDUSTRIAL PROCESS PLANT", "c_residential": "RESIDENTIAL COURTYARD BLOCK",
            "c_office": "CORPORATE OFFICE BUILDING", "c_parking": "MULTI-LEVEL CAR PARK / PODIUM"}
CAPTIONS = {"c_hospital": "HOSPITAL BUILDING - TYPICAL FLOOR PLAN (LEVEL {l})", "c_campus": "RESEARCH CAMPUS - FIRST FLOOR PLAN",
            "c_mall": "MIXED-USE BUILDING - GROUND FLOOR PLAN", "c_terminal": "TERMINAL & CONVENTION COMPLEX - GROUND FLOOR PLAN",
            "c_plant": "INDUSTRIAL PROCESS BUILDING - GROUND FLOOR PLAN", "c_residential": "RESIDENTIAL BLOCK - TYPICAL FLOOR PLAN",
            "c_office": "OFFICE BUILDING - LEVEL {l} PLAN", "c_parking": "PODIUM-{l} PARKING PLAN"}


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
    elif typ == "c_parking":   # podium: a long slab, often with one big rounded / curved end
        fp = organic_band(rng, W, D, round_ends=rng.random() < 0.6) if rng.random() < 0.6 else faceted(rng, W, D)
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
    step = (3.6, 9.0) if typ in ("c_hospital", "c_residential") else (4.5, 14.0) if typ == "c_office" else (5.0, 16.0)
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
    if typ == "c_parking":
        for r in rooms:
            if r["kind"] in ("hall", "room") and r["poly"].area > 150 and not r["name"]:
                r["name"] = rng.choice(["CAR PARKING", "PARKING", "PODIUM-1 PARKING", "CAR PARK (LEVEL 2)", "EV PARKING", ""])
                r["program"] = "parking"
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


FURN_MIX = {"c_hospital": {"hospital": 55, "office": 15, "none": 30},
            "c_campus": {"office": 40, "school": 20, "none": 40},
            "c_mall": {"retail": 60, "none": 40},
            "c_terminal": {"retail": 35, "school": 15, "none": 50},
            "c_plant": {"industrial": 75, "office": 10, "none": 15},
            "c_residential": {"home": 70, "none": 30},
            "c_office": {"office": 75, "none": 25},
            "c_parking": {"industrial": 10, "none": 90}}


def furnish_mixed(rooms, typ, th, rng, diff):
    """Each room furnished in its own way (labs, offices, seating, empty), not one pattern everywhere."""
    groups = {}
    mix = FURN_MIX[typ]
    for r in rooms:
        f = rng.choices(list(mix), list(mix.values()))[0]
        if r["kind"] in ("stair", "spiral", "lift", "toilet"):
            f = th["furn"]
        groups.setdefault(f, []).append(r)
    items = []
    for f, rs in groups.items():
        if f == "none":
            continue
        items += rh.furnish(rs, dict(th, furn=f), rng, diff)
    return items


def build(rng, typ, diff):
    """A render_hard.Plan for one complex building."""
    th = TYPES[typ]
    plan = rh.Plan()
    plan.diff = diff
    plan.t_ext = rng.uniform(*th["w_ext"])
    plan.t_int = rng.uniform(*th["w_int"])
    fp = make_footprint(rng, typ)
    plan.footprint = fp.buffer(0.001).buffer(-0.001)
    if typ == "c_parking" or (typ == "c_plant" and rng.random() < 0.75):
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
            if r["kind"] == "room" and r["poly"].area > 70:
                r["kind"] = "open"
    if typ == "c_campus":
        for r in rooms:
            if r["kind"] == "room" and r["poly"].area > 140 and rng.random() < 0.4:
                r["kind"] = "auditorium"
    _special(rooms, rng, typ, diff)
    # most rooms get a coherent program (desk benches, meeting tables, toilets, bays, plant ...), the rest
    # render_hard's own furnishing (stairs and lifts always)
    items, rest = rprog.furnish_programs(rooms, typ, rng, diff, share=rng.uniform(0.7, 0.95))
    items += furnish_mixed(rest, typ, th, rng, diff)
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
    """Draws the layer in `col`, blended by its anti-aliasing (so 1 px lines stay thin), only where allowed."""
    on = (layer > 0) & allow
    if on.any():
        a = (layer[on].astype(np.float32) / 255.0)[:, None]
        cv.img[on] = (cv.img[on] * (1 - a) + np.array(col, np.float32) * a).astype(np.uint8)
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
    light = st["mode"] in ("white", "grey", "sepia")
    col = rng.choice([(150, 150, 150), (120, 120, 120), (175, 175, 175), (90, 90, 90), (160, 110, 110)]) if light \
        else st["faint"]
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
    eq = _layer(cv.mask.shape)   # equipment footprints (class 17): tanks, vessels, skids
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
        cv2.circle(eq, (int(px), int(py)), int(r * cv.ppm), 1, -1)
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
                cv2.circle(eq, (int(px), int(py)), max(2, int(s * cv.ppm)), 1, -1)
                if rng.random() < 0.5:
                    cv2.circle(lay_in, (int(px), int(py)), max(1, int(s * cv.ppm * 0.5)), 255, 1, cv2.LINE_AA)
            else:
                w_, h_ = rng.uniform(1.5, 6), rng.uniform(1, 3)
                g = box(p.x - w_ / 2, p.y - h_ / 2, p.x + w_ / 2, p.y + h_ / 2)
                if inner.contains(g):
                    rh.stroke(lay_in, G(g), 255, 1)
                    rh.fill_geom(eq, G(g), 1)
                    if rng.random() < 0.6:
                        rh.stroke(lay_in, G(g.buffer(-0.3, join_style=2)), 255, 1)
                    if rng.random() < 0.5:   # pipe from the skid
                        q = rh.rand_point(inner, rng)
                        pa, pb = cv.p(p.x, p.y), cv.p(q.x, p.y)
                        pc = cv.p(q.x, q.y)
                        cv2.polylines(lay_in, [np.array([pa, pb, pc], np.int32)], False, 255, 1, cv2.LINE_AA)
    _put(cv, lay_out, ink, bg)
    _put(cv, lay_in, ink if rng.random() < 0.7 else rng.choice([(90, 90, 90), (60, 60, 160)]), free)
    on = (eq > 0) & (((cv.mask == FLOOR) & free) | bg)
    cv.mask[on] = rh.EQUIPMENT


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


_ORIG_DRAW_WALLS = rh.draw_walls


def _draw_walls(cv, wc, fp, rng, st, lw, plan):
    """Hairline walls: both faces of every wall as 1 px lines, the inside empty, light grey, lightly hatched or
    dotted. The wall label is the band between the lines, as in every other style."""
    if st.get("walls") != "hairline":
        return _ORIG_DRAW_WALLS(cv, wc, fp, rng, st, lw, plan)
    img = cv.img
    reg = rh.region(img.shape[:2], wc)
    fill = st.get("wall_fill", "none")
    light = st["mode"] in ("white", "grey", "sepia")
    if fill == "grey":
        img[reg] = rng.choice([(215, 215, 215), (200, 200, 200), (230, 230, 230)]) if light else st["faint"]
    elif fill == "hatch":
        img[reg] = st["bg"]
        hc = rng.choice([(150, 150, 150), (150, 150, 150), (170, 160, 235), (120, 120, 200), (190, 190, 190)]) if light else st["faint"]
        rh.pattern(img, reg, rng.choice(["diag", "diag", "anti", "cross"]), rng.uniform(2.0, 4.5), hc, 1)
    elif fill == "dots":
        img[reg] = st["bg"]
        rh.pattern(img, reg, "dots", rng.uniform(3, 5), (150, 150, 150) if light else st["faint"], 1)
    else:
        img[reg] = st["bg"]
    rh.stroke(img, wc, st.get("wall_col", st["ink"]), 1)


rh.draw_walls = _draw_walls


def _offset_ring(poly, d, jr=2):
    g = poly.buffer(d, join_style=jr, mitre_limit=4) if d > 0 else poly.buffer(d, join_style=jr)
    return [LineString(p.exterior.coords) for p in rh.parts(g)]


def _arrow(img, a, b, col):
    """Leader: a line with a filled arrow head at a."""
    cv2.line(img, (int(a[0]), int(a[1])), (int(b[0]), int(b[1])), col, 1, cv2.LINE_AA)
    L = math.hypot(b[0] - a[0], b[1] - a[1]) or 1.0
    ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
    h = 7
    tri = [(a[0], a[1]), (a[0] + ux * h - uy * h * 0.35, a[1] + uy * h + ux * h * 0.35),
           (a[0] + ux * h + uy * h * 0.35, a[1] + uy * h - ux * h * 0.35)]
    cv2.fillPoly(img, [rh._ipts(tri)], col, cv2.LINE_AA, 4)


NOTES = ["ROOF ABOVE", "CANOPY ABOVE LINE", "CORNICE BELOW LINE", "EDGE OF PLATFORM +354 (EQUAL TO ANNEX BUILDING)",
         "BUILDING GUTTER 700 x 700 mm.", "AWNING ABOVE", "ACCESS FLOOR", "STEP TERRAIN SEE LANDSCAPE DRAWING",
         "CTR WALL THICKNESS, SEE SE DRAWING", "FLOOR ACCESS PANEL 600 x 600 mm.", "WC & SHOWER AREA ABOVE",
         "EL / ADMI RISER", "MEP FLOOR ACCESS PANEL", "DEMARCATION OF THE NEW BOUNDARY", "ROOF COVERAGE",
         "FUEL UNDERGROUND STORAGE BELOW LINE", "SLOPE 1%", "HVAC CUTOUT", "ELV CUTOUT", "PASSAGE BELOW",
         "REFER DRG. NO. M-A-101 / DETAIL-A FOR COLUMN SETTING OUT", "BEAM ABOVE", "FALSE CEILING LINE",
         "Entrance Mat : 3 meters of Entryway systems."]


def draw_cad_layers(cv, plan, rng, st):
    """What makes real CAD sheets hard: line-work that looks like walls but is not. Roof / canopy / cornice /
    gutter outlines parallel to the facade (dashed AND solid, single and double), beams between columns,
    coloured cladding hairlines beside curved facades, entrance canopies, leaders with notes across the plan,
    room tags. All in the same 1 px pen as the walls; no label changes."""
    G = cv.g
    ink = st["ink"]
    light = st["mode"] in ("white", "grey", "sepia")
    pen = st.get("wall_col", ink) if rng.random() < 0.6 else ink
    allow = cv.mask != rh.WALL
    fp = plan.footprint
    lay = _layer(cv.mask.shape)
    # facade look-alikes: outlines a little outside (roof, gutter, kerb) or inside (cornice, ceiling) the facade
    for _ in range(rng.randint(1, 4)):
        d = rng.choice([1, 1, -1]) * rng.uniform(0.25, 2.5)
        dash = rng.choice([None, None, (10, 4), (14, 3, 2, 3)])
        twin = rng.random() < 0.45      # a double line, like a wall
        for ring in _offset_ring(Polygon(fp.exterior), d):
            for r_ in ([ring] + (_offset_ring(Polygon(fp.exterior), d + rng.uniform(0.15, 0.4) * (1 if d > 0 else -1))
                                 if twin else [])):
                pts = list(G(r_).coords)
                if dash is None:
                    cv2.polylines(lay, [rh._ipts(pts)], True, 255, 1, cv2.LINE_AA, 4)
                else:
                    for a_, b_ in zip(pts, pts[1:]):
                        _dash_line(lay, a_, b_, dash)
    # coloured cladding / glazing hairlines hugging the facade (the red / yellow lines of real CAD layers)
    if rng.random() < 0.6:
        cl = _layer(cv.mask.shape)
        for k in range(rng.randint(1, 3)):
            off = (plan.t_ext / 2 + rng.uniform(0.05, 0.35)) * rng.choice([1, -1])
            for ring in _offset_ring(Polygon(fp.exterior), off, jr=1):
                cv2.polylines(cl, [rh._ipts(list(G(ring).coords))], True, 255, 1, cv2.LINE_AA, 4)
            _put(cv, cl, rng.choice([(40, 40, 230), (0, 220, 230), (200, 120, 40), (60, 170, 60)]), allow)
            cl[:] = 0
    # beams between columns: dashed double lines along the grid, through rooms and across walls
    xs, ys, _s = plan.grid
    if rng.random() < 0.55:
        bw = rng.uniform(0.3, 0.6)
        x0, y0, x1, y1 = fp.bounds
        for x in xs:
            if rng.random() < 0.6:
                for o in (-bw / 2, bw / 2):
                    _dash_line(lay, cv.p(x + o, y0), cv.p(x + o, y1), (12, 5))
        for y in ys:
            if rng.random() < 0.6:
                for o in (-bw / 2, bw / 2):
                    _dash_line(lay, cv.p(x0, y + o), cv.p(x1, y + o), (12, 5))
    # entrance canopies / awnings: dashed arcs or boxes outside the exterior doors; revolving door drums
    for d in plan.doors:
        if not d["exterior"] or rng.random() < 0.3:
            continue
        c = d["line"].centroid
        r = rng.uniform(2.5, 6)
        canopy = Point(c.x, c.y).buffer(r, 32).difference(fp)
        for ring in [LineString(p.exterior.coords) for p in rh.parts(canopy)]:
            pts = list(G(ring).coords)
            for a_, b_ in zip(pts, pts[1:]):
                _dash_line(lay, a_, b_, (8, 4))
    _put(cv, lay, pen, allow)
    # leaders with notes, from inside the building out to the margin
    H, W = cv.mask.shape
    size = max(7.0, min(cv.ppm * rng.uniform(0.6, 1.0), 14))
    tcol = ink if not st.get("light_text") else (150, 150, 150) if light else ink
    for _ in range(rng.randint(3, 12)):
        p = rh.rand_point(fp, rng)
        a = cv.p(p.x, p.y)
        side = rng.choice([-1, 1])
        b = (a[0] + side * rng.uniform(0.1, 0.35) * W, a[1] + rng.uniform(-0.25, 0.25) * H)
        b = (min(max(b[0], 10), W - 10), min(max(b[1], 10), H - 10))
        img2 = cv.img.copy()
        _arrow(img2, a, b, ink)
        e = (b[0] + side * size * 2, b[1])
        cv2.line(img2, (int(b[0]), int(b[1])), (int(e[0]), int(e[1])), ink, 1, cv2.LINE_AA)
        keep = cv.mask == rh.WALL
        img2[keep] = cv.img[keep]
        cv.img = img2
        rh.text(cv, e[0] + side * size * 0.4, e[1], rng.choice(NOTES), size, tcol, anchor="lm" if side > 0 else "rm")
    # room tags: name, boxed code, area, level, in light grey, often running over walls
    for i, r in enumerate(plan.rooms):
        if r["kind"] in ("void", "lift") or rng.random() < 0.45:
            continue
        q = r["poly"].representative_point()
        x, y = cv.p(q.x, q.y)
        ts = max(6.5, min(cv.ppm * 0.5, 12))
        code = f"{rng.choice('GBFL')}{rng.randint(1, 60):02d}"
        bx = ts * 2.6
        cv2.rectangle(cv.img, (int(x - bx), int(y + ts * 0.6)), (int(x + bx), int(y + ts * 2.0)), tcol, 1)
        rh.text(cv, x, y + ts * 1.3, code, ts, tcol)
        rh.text(cv, x, y + ts * 2.8, f"{r['poly'].area:.2f} m²", ts * 0.9, tcol)
        if rng.random() < 0.6:
            rh.text(cv, x, y + ts * 4.2, rng.choice(["FFL +354.00", "FFL +353.95", "FFL ±0.000", "FFL +0.300"]), ts * 1.1, tcol)


# ------------------------------------------------------------------ equipment labels for render_hard's items (run 7)
EQUIP_KINDS = {"machine", "rack", "conveyor", "assembly", "bed", "wc", "shelf", "cabinet"}
_ORIG_ITEM = rh.draw_item


def _draw_item(cv, lab, kind, g, info, rng, st, lw):
    """render_hard draws machines, racks, beds, WC ... but labels them floor; run 7 labels them equipment (17)."""
    if kind.startswith("p_"):
        return rprog.draw_item(cv, lab, kind, g, info, rng, st)
    _ORIG_ITEM(cv, lab, kind, g, info, rng, st, lw)
    if kind in EQUIP_KINDS:
        try:
            gp = cv.g(g)
            if gp.geom_type in ("Polygon", "MultiPolygon") and gp.area > 0:
                rh.fill_geom(lab, gp, EQUIP)
        except Exception:
            pass


rh.draw_item = _draw_item


# ------------------------------------------------------------------ DAS / RF design layer (like the Ravinder plans)
BLUE, DBLUE, RED, BLACK = (205, 110, 20), (140, 60, 10), (40, 40, 220), (20, 20, 20)
MATERIALS = [((230, 210, 40), "Brick"), ((60, 170, 40), "Concrete heavy"), ((40, 200, 235), "Wood"),
             ((60, 60, 210), "Glass"), ((200, 120, 40), "Drywall"), ((170, 60, 170), "Metal")]


def _win(shape, x, y, r):
    H, W = shape[:2]
    x0, y0, x1, y1 = int(x - r), int(y - r), int(x + r) + 1, int(y + r) + 1
    if x0 < 0 or y0 < 0 or x1 > W or y1 > H:
        return None
    return x0, y0, x1, y1


def _ok(free, x, y, r):
    w = _win(free.shape, x, y, r + 2)
    return w is not None and free[w[1]:w[3], w[0]:w[2]].all()


def _label_sym(cv, x, y, r, cls, square=False, rw=None, rh_=None):
    """The symbol's footprint gets the class (only over floor / furniture / equipment, never structure)."""
    rw, rh_ = rw or r, rh_ or r
    w = _win(cv.mask.shape, x, y, max(rw, rh_) + 1)
    if w is None:
        return
    x0, y0, x1, y1 = w
    m = np.zeros((y1 - y0, x1 - x0), np.uint8)
    if square:
        cv2.rectangle(m, (int(x - rw - x0), int(y - rh_ - y0)), (int(x + rw - x0), int(y + rh_ - y0)), 1, -1)
    else:
        cv2.circle(m, (int(x - x0), int(y - y0)), int(r), 1, -1)
    sub = cv.mask[y0:y1, x0:x1]
    ok = (m > 0) & ~np.isin(sub, [BG, WALL, rh.DOOR, rh.WINDOW, COLUMN, rh.STAIRS, VOID])
    sub[ok] = cls


def _tri(img, pts, col):
    cv2.fillPoly(img, [np.array(pts, np.int32)], col, cv2.LINE_AA)


def sym_antenna(img, x, y, r, style, col, bg):
    """Ceiling antenna pictograms: bow-tie in a circle, circle with X, dot, panel with beam arc, Wi-Fi arcs."""
    c, ri = (int(x), int(y)), int(r)
    if style == "bowtie":
        cv2.circle(img, c, ri, bg, -1, cv2.LINE_AA)
        cv2.circle(img, c, ri, col, 1, cv2.LINE_AA)
        k = r * 0.75
        _tri(img, [(x, y), (x - k, y - k * 0.7), (x - k, y + k * 0.7)], col)
        _tri(img, [(x, y), (x + k, y - k * 0.7), (x + k, y + k * 0.7)], col)
    elif style == "cross":
        cv2.circle(img, c, ri, col, max(1, ri // 6), cv2.LINE_AA)
        k = r * 0.7
        cv2.line(img, (int(x - k), int(y - k)), (int(x + k), int(y + k)), col, 1, cv2.LINE_AA)
        cv2.line(img, (int(x - k), int(y + k)), (int(x + k), int(y - k)), col, 1, cv2.LINE_AA)
    elif style == "filled":
        cv2.circle(img, c, ri, col, -1, cv2.LINE_AA)
        cv2.circle(img, c, max(1, int(r * 0.45)), bg, 1, cv2.LINE_AA)
    elif style == "panel":
        cv2.rectangle(img, (int(x - r * 0.9), int(y - r * 0.35)), (int(x + r * 0.9), int(y + r * 0.35)), col, -1)
        cv2.ellipse(img, c, (ri, ri), 0, 200, 340, col, 1, cv2.LINE_AA)
    else:   # wifi
        cv2.circle(img, c, ri, col, 1, cv2.LINE_AA)
        cv2.circle(img, (int(x), int(y + r * 0.45)), max(1, ri // 6), col, -1, cv2.LINE_AA)
        for k in (0.35, 0.6):
            cv2.ellipse(img, (int(x), int(y + r * 0.45)), (int(r * k * 1.4), int(r * k * 1.4)), 0, 225, 315, col, 1, cv2.LINE_AA)


def sym_device(img, x, y, r, kind, col, bg):
    """Passive DAS parts: splitter (black disc, 4 arrow tips), riser (black disc, plug), coupler (box with
    diagonal), combiner (box with merging lines), via (outlined arrow), BBU / RRU (labelled box).
    Returns the half sizes of its footprint (rw, rh) and whether it is square."""
    c, ri = (int(x), int(y)), int(r)
    if kind == "splitter":
        cv2.circle(img, c, ri, col, -1, cv2.LINE_AA)
        for a in range(4):
            u = np.array([math.cos(a * math.pi / 2), math.sin(a * math.pi / 2)])
            n = np.array([-u[1], u[0]])
            p = np.array([x, y]) + u * r * 0.75
            _tri(img, [p, p - u * r * 0.4 + n * r * 0.25, p - u * r * 0.4 - n * r * 0.25], bg)
        return r, r, False
    if kind == "riser":
        cv2.circle(img, c, ri, col, -1, cv2.LINE_AA)
        cv2.rectangle(img, (int(x - r * 0.35), int(y - r * 0.1)), (int(x + r * 0.35), int(y + r * 0.45)), bg, -1)
        for dx in (-0.18, 0.18):
            cv2.line(img, (int(x + dx * r), int(y - r * 0.1)), (int(x + dx * r), int(y - r * 0.5)), bg, max(1, ri // 6))
        return r, r, False
    if kind == "coupler":
        rw, rh_ = r * 1.3, r * 0.7
        cv2.rectangle(img, (int(x - rw), int(y - rh_)), (int(x + rw), int(y + rh_)), bg, -1)
        cv2.rectangle(img, (int(x - rw), int(y - rh_)), (int(x + rw), int(y + rh_)), col, 1)
        cv2.line(img, (int(x - rw), int(y + rh_)), (int(x + rw), int(y - rh_)), col, 1, cv2.LINE_AA)
        return rw, rh_, True
    if kind == "combiner":
        rw = rh_ = r
        cv2.rectangle(img, (int(x - rw), int(y - rh_)), (int(x + rw), int(y + rh_)), col, 1)
        for dy in (-0.5, 0, 0.5):
            cv2.line(img, (int(x - rw), int(y + dy * rh_)), (int(x + rw * 0.4), int(y)), col, 1, cv2.LINE_AA)
        cv2.line(img, (int(x + rw * 0.4), int(y)), (int(x + rw), int(y)), col, 1)
        return rw, rh_, True
    if kind == "via":
        up = 1 if (int(x) + int(y)) % 2 else -1
        pts = [(x, y - up * r), (x + r * 0.8, y), (x + r * 0.3, y), (x + r * 0.3, y + up * r),
               (x - r * 0.3, y + up * r), (x - r * 0.3, y), (x - r * 0.8, y)]
        cv2.polylines(img, [np.array(pts, np.int32)], True, col, 1, cv2.LINE_AA)
        return r, r, True
    # bbu / rru cabinet
    rw, rh_ = r * 1.8, r * 1.1
    cv2.rectangle(img, (int(x - rw), int(y - rh_)), (int(x + rw), int(y + rh_)), bg, -1)
    cv2.rectangle(img, (int(x - rw), int(y - rh_)), (int(x + rw), int(y + rh_)), col, 1)
    return rw, rh_, True


def _route(a, b, rng, mode=None):
    mode = mode or rng.choice(["hv", "vh", "hv", "vh", "straight"])
    if mode == "straight":
        return [a, b]
    if mode == "hv":
        return [a, (b[0], a[1]), b]
    return [a, (a[0], b[1]), b]


def _cable(img, pts, col, lw, dashed):
    pts = [(int(p[0]), int(p[1])) for p in pts]
    if dashed:
        for p, q in zip(pts, pts[1:]):
            L = math.hypot(q[0] - p[0], q[1] - p[1])
            n = int(L // 9)
            for k in range(n):
                t0, t1 = k * 9 / max(L, 1), min(1, (k * 9 + 6) / max(L, 1))
                cv2.line(img, (int(p[0] + (q[0] - p[0]) * t0), int(p[1] + (q[1] - p[1]) * t0)),
                         (int(p[0] + (q[0] - p[0]) * t1), int(p[1] + (q[1] - p[1]) * t1)), col, lw, cv2.LINE_AA)
    else:
        cv2.polylines(img, [np.array(pts, np.int32)], False, col, lw, cv2.LINE_AA)


def wall_materials(cv, rng):
    """RF tools colour every wall by its material (brick dashed cyan, concrete heavy green, wood yellow ...)."""
    cl = (cv.lines > 0).astype(np.uint8)
    if not cl.any():
        return
    t = rng.choice([2, 3, 3, 4, 5])
    band = cv2.dilate(cl, np.ones((t, t), np.uint8)) > 0
    band &= np.isin(cv.mask, [WALL, rh.WINDOW, COLUMN])
    H, W = band.shape
    xs = [0] + sorted(rng.sample(range(1, W - 1), min(W - 2, rng.randint(1, 4)))) + [W]
    ys = [0] + sorted(rng.sample(range(1, H - 1), min(H - 2, rng.randint(1, 4)))) + [H]
    yy, xx = np.mgrid[0:H, 0:W]
    mats = rng.sample(MATERIALS, rng.randint(2, 4))
    for i in range(len(xs) - 1):
        for j in range(len(ys) - 1):
            if rng.random() < 0.15:
                continue
            col, name = rng.choice(mats)
            cell = band[ys[j]:ys[j + 1], xs[i]:xs[i + 1]]
            if name == "Brick":   # dashed
                d = rng.randint(5, 10)
                cell = cell & ((((xx[ys[j]:ys[j + 1], xs[i]:xs[i + 1]] + yy[ys[j]:ys[j + 1], xs[i]:xs[i + 1]]) // d) % 2) == 0)
            sub = cv.img[ys[j]:ys[j + 1], xs[i]:xs[i + 1]]
            sub[cell] = (sub[cell] * 0.2 + np.array(col) * 0.8).astype(np.uint8)
    return [n for _, n in mats]


def legend_box(cv, rng, st, items, title, corner_free):
    """A legend box drawn in an empty corner of the sheet (outside the building, background)."""
    H, W = cv.mask.shape
    fs = max(8, min(W, H) * 0.008)
    row = fs * 1.9
    bw, bh = int(fs * 13), int(row * (len(items) + 1.6))
    for (x, y) in rng.sample([(8, 8), (W - bw - 8, 8), (8, H - bh - 8), (W - bw - 8, H - bh - 8)], 4):
        if x < 0 or y < 0:
            continue
        if corner_free[y:y + bh, x:x + bw].all():
            corner_free[max(0, y - 10):y + bh + 10, max(0, x - 10):x + bw + 10] = False   # the next legend goes elsewhere
            cv2.rectangle(cv.img, (x, y), (x + bw, y + bh), (255, 255, 255), -1)
            cv2.rectangle(cv.img, (x, y), (x + bw, y + bh), (60, 60, 60), 1)
            rh.text(cv, x + 6, y + row * 0.6, title, fs * 1.05, BLACK, anchor="lm", bold=True)
            for k, (draw, name) in enumerate(items):
                cy = y + row * (k + 1.5)
                draw(cv.img, x + 6 + fs * 0.8, cy, fs * 0.7)
                rh.text(cv, x + 6 + fs * 2.4, cy, name, fs, BLACK, anchor="lm")
            return True
    return False


APP_INK = (39, 24, 17)          # #111827 (BGR)
APP_GREY = (81, 65, 55)         # #374151
APP_BLUE = (138, 58, 30)        # #1e3a8a


def _rrect(img, x0, y0, x1, y1, rad, col):
    rad = int(max(0, min(rad, (x1 - x0) / 2, (y1 - y0) / 2)))
    x0, y0, x1, y1 = int(x0), int(y0), int(x1), int(y1)
    cv2.rectangle(img, (x0 + rad, y0), (x1 - rad, y1), col, -1)
    cv2.rectangle(img, (x0, y0 + rad), (x1, y1 - rad), col, -1)
    for cx, cy in ((x0 + rad, y0 + rad), (x1 - rad, y0 + rad), (x0 + rad, y1 - rad), (x1 - rad, y1 - rad)):
        cv2.circle(img, (cx, cy), rad, col, -1, cv2.LINE_AA)


def _small_text(img, x, y, s, r, col):
    scale = max(0.2, r / 14)
    th = max(1, int(round(r / 9)))
    (tw, tht), _ = cv2.getTextSize(s, cv2.FONT_HERSHEY_SIMPLEX, scale, th)
    while tw > 1.6 * r and scale > 0.2:   # the label fits inside the box
        scale *= 0.85
        (tw, tht), _ = cv2.getTextSize(s, cv2.FONT_HERSHEY_SIMPLEX, scale, th)
    cv2.putText(img, s, (int(x - tw / 2), int(y + tht / 2)), cv2.FONT_HERSHEY_SIMPLEX, scale, col, th, cv2.LINE_AA)


def sym_app(img, x, y, r, kind, rng, info=None):
    """The app's own pictograms (src/infra/cellular/editorSymbols.js), so the model learns exactly what the
    design plan / PDF / PNG exports draw: antenna = white circle with an X (wall panel: plus a pointing line),
    riser = dark box with an up arrow, coupler = dark flat box with its dB, combiner = grey box "2x1",
    splitter = dark circle, one input and a fan of outputs, source = blue box "BTS".
    Returns (rw, rh, square) of the footprint."""
    info = info or {}
    w = max(1, int(round(r * 0.16)))
    k = r * 0.62
    if kind == "antenna":
        cv2.circle(img, (int(x), int(y)), int(r), (255, 255, 255), -1, cv2.LINE_AA)
        cv2.circle(img, (int(x), int(y)), int(r), APP_INK, w, cv2.LINE_AA)
        for a, b in (((-k, -k), (k, k)), ((k, -k), (-k, k))):
            cv2.line(img, (int(x + a[0]), int(y + a[1])), (int(x + b[0]), int(y + b[1])), APP_INK, max(1, int(w * 0.9)), cv2.LINE_AA)
        if info.get("az") is not None:
            az = info["az"]
            cv2.line(img, (int(x), int(y)), (int(x + math.cos(az) * r * 1.9), int(y + math.sin(az) * r * 1.9)), APP_INK, w, cv2.LINE_AA)
        return r, r, False
    if kind in ("riser", "combiner", "bbu"):
        fill = {"riser": APP_INK, "combiner": APP_GREY, "bbu": APP_BLUE}[kind]
        _rrect(img, x - r - w, y - r - w, x + r + w, y + r + w, r * 0.3, (255, 255, 255))
        _rrect(img, x - r, y - r, x + r, y + r, r * 0.25, fill)
        if kind == "riser":
            cv2.line(img, (int(x), int(y + k)), (int(x), int(y - k)), (255, 255, 255), w, cv2.LINE_AA)
            cv2.polylines(img, [np.array([(x - k * 0.6, y - k * 0.3), (x, y - k), (x + k * 0.6, y - k * 0.3)], np.int32)],
                          False, (255, 255, 255), w, cv2.LINE_AA)
        else:
            _small_text(img, x, y, "BTS" if kind == "bbu" else rng.choice(["2x1", "3x1", "4x1", "2x2", "CB"]), r * 0.85, (255, 255, 255))
        return r + w, r + w, True
    if kind == "coupler":
        _rrect(img, x - r - w, y - r * 0.7 - w, x + r + w, y + r * 0.7 + w, r * 0.25, (255, 255, 255))
        _rrect(img, x - r, y - r * 0.7, x + r, y + r * 0.7, r * 0.2, APP_INK)
        _small_text(img, x, y, str(rng.choice([3, 5, 6, 7, 10, 15, 20])), r * 0.95, (255, 255, 255))
        return r + w, r * 0.7 + w, True
    # splitter (and via): dark circle, input on the left, one line per output
    ways = rng.choice([2, 2, 3, 4])
    cv2.circle(img, (int(x), int(y)), int(r) + w, (255, 255, 255), -1, cv2.LINE_AA)
    cv2.circle(img, (int(x), int(y)), int(r), APP_INK, -1, cv2.LINE_AA)
    lw = max(1, int(w * 0.9))
    cv2.line(img, (int(x - k), int(y)), (int(x - k * 0.1), int(y)), (255, 255, 255), lw, cv2.LINE_AA)
    for i in range(ways):
        t = (i / (ways - 1)) * 2 - 1
        cv2.line(img, (int(x - k * 0.1), int(y)), (int(x + k), int(y + t * k * 0.8)), (255, 255, 255), lw, cv2.LINE_AA)
    return r + w, r + w, False


def draw_das(cv, plan, rng, st):
    """A DAS / Wi-Fi design over the floor plan, as RF design tools export it: antennas in rooms and corridors,
    cables (blue / green / red, solid or dashed) from a riser through couplers and splitters to every antenna,
    antenna tags (GF-A01 ...), part tags, wall material colours, a cyan shaft call-out, yellow room names and
    pictogram / material legends. Antennas are class 6, passive parts and risers class 16."""
    img = cv.img
    free = _free(cv, 3) & np.isin(cv.mask, [FLOOR, rh.DESK, rh.CHAIR, rh.PLANT, EQUIP])
    bgc = tuple(int(v) for v in st["bg"])
    light = sum(bgc) > 380
    a_col = rng.choice([BLUE, BLUE, DBLUE, RED, (30, 30, 30)]) if light else rng.choice([(255, 200, 80), (80, 80, 255)])
    a_bg = rng.choice([(255, 255, 255), (250, 230, 200)]) if light else bgc
    a_style = rng.choice(["bowtie", "bowtie", "cross", "filled", "panel", "wifi"])
    d_col = BLACK if light else (240, 240, 240)
    c_col = rng.choice([BLUE, BLUE, (40, 150, 40), RED, (0, 140, 255)]) if light else (255, 220, 120)
    c_lw = rng.choice([1, 1, 2])
    dashed = rng.random() < 0.25
    r_a = rng.uniform(5, 12) * min(2.5, max(1.0, cv.ppm / 12))   # a fixed size on paper: bigger on zoomed sheets
    r_d = r_a * rng.uniform(0.8, 1.2)
    fs = max(7, r_a * rng.uniform(0.9, 1.4))
    floor_tag = rng.choice(["GF", "1F", "2F", "B1", "L3", "FF"])
    app = rng.random() < 0.5           # the app's own symbol set (editorSymbols.js) half of the time
    if app:
        r_a = rng.uniform(6, 14) * min(2.0, max(1.0, cv.ppm / 15))
        r_d = r_a * rng.uniform(0.85, 1.1)
        c_col = rng.choice([(60, 60, 60), (120, 120, 120), BLUE, (40, 40, 40)]) if light else c_col   # never purple
        dashed = False
    if rng.random() < 0.55 and light:
        wall_materials(cv, rng)
    # antennas: about one per 60-180 m2, in rooms and corridors
    per = rng.uniform(60, 180)
    ants = []
    rooms = [r for r in plan.rooms if r["kind"] not in ("stairs", "lift", "void", "shaft") and r["poly"].area > 6]
    rng.shuffle(rooms)
    for r in rooms:
        n = int(r["poly"].area / per + rng.random())
        if r["kind"] == "corridor":
            n = max(n, 1 if rng.random() < 0.7 else 0)
        for _ in range(min(n, 6)):
            for _try in range(8):
                p = rh.rand_point(r["poly"], rng)
                x, y = cv.p(p.x, p.y)
                if _ok(free, x, y, r_a) and all(math.hypot(x - a[0], y - a[1]) > r_a * 6 for a in ants):
                    ants.append((x, y))
                    break
        if len(ants) >= rng.randint(18, 60):
            break
    if not ants:
        return 0
    # riser near a shaft / lift / stair core
    core = [r for r in plan.rooms if r["kind"] in ("shaft", "lift", "stairs", "void")]
    riser = None
    for r in (core * 3 if core else []) + rooms[:10]:
        c = r["poly"].buffer(2.5).difference(r["poly"]) if r in core else r["poly"]
        if c.is_empty:
            continue
        for _try in range(10):
            p = rh.rand_point(c, rng)
            x, y = cv.p(p.x, p.y)
            if _ok(free, x, y, r_d) and all(math.hypot(x - a[0], y - a[1]) > r_a * 3 for a in ants):
                riser = (x, y)
                break
        if riser:
            break
    if riser is None:
        riser = ants.pop(0)
    # groups of 2-4 antennas around a splitter
    ants.sort(key=lambda a: math.atan2(a[1] - riser[1], a[0] - riser[0]))
    groups, i = [], 0
    while i < len(ants):
        k = rng.randint(1, 4)
        groups.append(ants[i:i + k])
        i += k
    parts, taken = [], [riser] + ants
    lay_c = np.zeros_like(img)
    for g in groups:
        if len(g) == 1:
            path = _route(riser, g[0], rng)
            _cable(img, path, c_col, c_lw, dashed)
            continue
        mx, my = np.mean([a[0] for a in g]), np.mean([a[1] for a in g])
        sp = None
        for _try in range(25):
            x, y = mx + rng.gauss(0, r_a * 4 * (1 + _try / 5)), my + rng.gauss(0, r_a * 4 * (1 + _try / 5))
            if _ok(free, x, y, r_d) and all(math.hypot(x - t[0], y - t[1]) > r_a * 3 for t in taken):
                sp = (x, y)
                break
        if sp is None:
            for a in g:
                _cable(img, _route(riser, a, rng), c_col, c_lw, dashed)
            continue
        taken.append(sp)
        trunk = _route(riser, sp, rng)
        _cable(img, trunk, c_col, c_lw + (1 if rng.random() < 0.4 else 0), dashed)
        for a in g:
            _cable(img, _route(sp, a, rng), c_col, c_lw, dashed)
        kind = rng.choice(["splitter", "splitter", "combiner"]) if len(g) > 2 else "splitter"
        parts.append((sp, kind))
        # a coupler on the trunk, at its corner or halfway
        if rng.random() < 0.55 and len(trunk) == 3:
            q = trunk[1]
            if _ok(free, q[0], q[1], r_d * 1.3) and all(math.hypot(q[0] - t[0], q[1] - t[1]) > r_a * 3 for t in taken):
                parts.append((q, "coupler"))
                taken.append(q)
    parts.append((riser, "riser"))
    if rng.random() < 0.5:   # a via (cable to the floor above / below) next to the riser
        for _try in range(10):
            x, y = riser[0] + rng.uniform(-6, 6) * r_d, riser[1] + rng.uniform(-6, 6) * r_d
            if _ok(free, x, y, r_d) and all(math.hypot(x - t[0], y - t[1]) > r_a * 2.5 for t in taken):
                _cable(img, [riser, (x, y)], c_col, c_lw, False)
                parts.append(((x, y), "via"))
                taken.append((x, y))
                break
    if rng.random() < 0.35:   # BBU / RRU cabinet in an equipment room
        for _try in range(15):
            r = rng.choice(rooms)
            p = rh.rand_point(r["poly"], rng)
            x, y = cv.p(p.x, p.y)
            if _ok(free, x, y, r_d * 2) and all(math.hypot(x - t[0], y - t[1]) > r_a * 4 for t in taken):
                _cable(img, _route((x, y), riser, rng), c_col, c_lw + 1, False)
                parts.append(((x, y), "bbu"))
                taken.append((x, y))
                break
    # symbols on top of the cables, with their labels
    for k, (x, y) in enumerate(ants):
        if app:
            sym_app(img, x, y, r_a, "antenna", rng, dict(az=rng.uniform(0, 2 * math.pi) if rng.random() < 0.2 else None))
        else:
            sym_antenna(img, x, y, r_a, a_style, a_col, a_bg)
        _label_sym(cv, x, y, r_a + 1, rh.CLASSES["ap"])
        if rng.random() < (0.5 if app else 0.9):
            dx, dy = rng.choice([(1, -1), (1, 1), (-1, -1), (0, -1.6)])
            rh.text(cv, x + dx * r_a * 1.3, y + dy * r_a * 1.3, f"{floor_tag}-A{k + 1:02d}", fs,
                    rng.choice([RED, RED, a_col]) if light else (120, 120, 255), anchor="lm" if dx > 0 else "rm" if dx < 0 else "mm")
    dbs = {"coupler": ["6dB", "7dB", "10dB", "15dB", "20dB"], "splitter": ["2 WAY", "3 WAY", "4 WAY"],
           "combiner": ["COMB"], "riser": ["RISER"], "via": ["VIA"], "bbu": ["BBU", "RRU", "DAS HE"]}
    for k, ((x, y), kind) in enumerate(parts):
        if app:
            rw, rh_, sq = sym_app(img, x, y, r_d, kind, rng)
            _label_sym(cv, x, y, max(rw, rh_) + 1, RF_DEVICE, square=sq, rw=rw + 1, rh_=rh_ + 1)
            if kind == "riser" and rng.random() < 0.7:
                rh.text(cv, x + r_d * 1.6, y + r_d * 1.8, rng.choice(["To Ground Floor ↓", "From 2nd Floor ↓", "From Terrace ↓",
                                                                       "To 1st Floor ↑", "From Basement ↑"]), fs, (200, 110, 30), anchor="lm")
            continue
        rw, rh_, sq = sym_device(img, x, y, r_d, kind, d_col, a_bg if kind in ("coupler", "bbu") else bgc)
        _label_sym(cv, x, y, max(rw, rh_) + 1, RF_DEVICE, square=sq, rw=rw + 1, rh_=rh_ + 1)
        if kind == "bbu":
            rh.text(cv, x, y, rng.choice(dbs["bbu"]), fs * 0.9, d_col)
        elif rng.random() < 0.8:
            rh.text(cv, x + r_d * 1.6, y + r_d * 1.4, f"{rng.choice(dbs[kind])}", fs * 0.85, d_col, anchor="lm")
    # shaft call-out: cyan box, dashed leader to the riser
    if rng.random() < 0.6:
        bx, by = riser[0] + rng.choice([-1, 1]) * rng.uniform(6, 12) * r_d, riser[1] + rng.choice([-1, 1]) * rng.uniform(5, 10) * r_d
        H, W = cv.mask.shape
        if 40 < bx < W - 120 and 20 < by < H - 20:
            _cable(img, [(bx, by), riser], (30, 30, 30), 1, True)
            rh.text(cv, bx, by, rng.choice(["Shaft", "Riser Shaft", "Electrical Shaft", "IBS Shaft"]), fs * 1.1,
                    (30, 30, 30), box_col=(250, 240, 150))
    # yellow-highlighted room names (the tool highlights the names it reads)
    if rng.random() < 0.5 and light:
        names = {r["name"] for r in plan.rooms if r["name"]}
        cv.texts = [t if (t[2] not in names or rng.random() < 0.4) else (*t[:7], (90, 250, 255), t[8]) for t in cv.texts]
    # legends in an empty corner (background: a legend symbol is not a part on the plan)
    if rng.random() < 0.6:
        corner = cv.mask == BG
        items = [(lambda im, x, y, r: sym_antenna(im, x, y, r, a_style, a_col, a_bg), "Antenna"),
                 (lambda im, x, y, r: sym_device(im, x, y, r, "riser", d_col, bgc), "Riser"),
                 (lambda im, x, y, r: sym_device(im, x, y, r, "splitter", d_col, bgc), "Splitter"),
                 (lambda im, x, y, r: sym_device(im, x, y, r, "via", d_col, bgc), "Via"),
                 (lambda im, x, y, r: sym_device(im, x, y, r, "coupler", d_col, a_bg), "Coupler")]
        legend_box(cv, rng, st, items, "Pictograms legend", corner)
        if rng.random() < 0.5:
            mats = [(lambda im, x, y, r, c=c: cv2.line(im, (int(x - r), int(y)), (int(x + r), int(y)), c, 3), n)
                    for c, n in rng.sample(MATERIALS, 4)]
            legend_box(cv, rng, st, mats, "Materials legend", corner)
    return len(ants)


_ORIG_DRAW_SHEET = rh.draw_sheet
_ORIG_SHEET_STYLE = rh.sheet_style
_FORCE = {"mode": None, "das": False}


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
    das = _FORCE["das"] or rng.random() < 0.2
    if st.get("walls") == "hairline" or rng.random() < (0.25 if das else 0.45):
        draw_cad_layers(cv, plan, rng, st)
    else:
        draw_room_areas(cv, plan, rng, st)
    if das:
        v7["das_antennas"] = draw_das(cv, plan, rng, st)
    if rng.random() < 0.08:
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
        # real CAD exports: walls are two hairlines (same pen as furniture, grid and leaders), not dark bands
        st["walls"] = rng.choices(["hairline", "outline_hatch", "poche", "solid", "mixed", "outline", "thin", "cad_colour",
                                   "material"], [55, 9, 9, 6, 6, 6, 3, 5, 1])[0]
        if st["walls"] == "hairline" and mode in ("white", "grey", "sepia"):
            light = rng.random() < 0.35      # some sheets are drawn almost entirely in light grey
            g = rng.randint(110, 160) if light else rng.randint(0, 80)
            st["ink"] = (g, g, g)
            st["wall_col"] = rng.choice([(0, 0, 0), (40, 40, 40), (g, g, g), (g, g, g), (90, 90, 90),
                                         (60, 60, 200), (170, 80, 40), (40, 140, 40)])
            st["wall_fill"] = rng.choices(["none", "grey", "hatch", "dots"], [50, 22, 22, 6])[0]
            st["light_text"] = rng.random() < 0.7
        elif st["walls"] == "hairline":
            st["wall_col"], st["wall_fill"], st["light_text"] = st["ink"], "none", False
        if st["walls"] in ("material", "cad_colour") and mode not in ("white", "grey"):
            st["walls"] = "solid"
        st["fills"] = rng.random() < 0.06
    return st


_ORIG_SITE = rh.draw_site


def _site(cv, plan, rng, st):
    if getattr(plan, "v7", None) is None:
        _ORIG_SITE(cv, plan, rng, st)


_ORIG_GRID = rh.draw_grid_lines
_ORIG_DIMS = rh.draw_dimensions


def _grid_lines(cv, plan, rng, st):
    if getattr(plan, "v7", None) is None:   # v7 buildings draw their own structural grid (draw_grid)
        _ORIG_GRID(cv, plan, rng, st)


def _dims(cv, plan, rng, st):
    if getattr(plan, "v7", None) is None or rng.random() < 0.35:
        _ORIG_DIMS(cv, plan, rng, st)


rh.draw_grid_lines = _grid_lines
rh.draw_dimensions = _dims
rh.draw_site = _site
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


def render_building(rng, np_rng, typ=None, diff=None, mode=None, ppm=None):
    typ = typ or rng.choices(list(TYPE_WEIGHTS), list(TYPE_WEIGHTS.values()))[0]
    diff = diff or rng.choices([3, 4, 5], [25, 40, 35])[0]
    _FORCE["mode"] = mode
    try:
        plan = build(rng, typ, diff)
        plan.ppm_override = ppm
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
        if rng.random() < 0.4:   # issued A1 sheet: the building is a small part of a big, mostly empty page
            ex, ey = int(W * rng.uniform(0.1, 0.4)), int(H * rng.uniform(0.15, 0.5))
            img, mask, lines, gt = _pad(img, mask, lines, gt, m + ex // 2, m + ey // 3, tw + 2 * m + ex // 2,
                                        m + ey - ey // 3, bg)
            cv = _canvas(img)
            fs = max(9, min(img.shape[1] * 0.009, 18))
            y = img.shape[0] - m - ey * 0.45
            rh.text(cv, m + ex // 2 + 10, y, "REMARK", fs * 1.3, (160, 160, 160), anchor="lm")
            for k, ln in enumerate(rng.sample(["1. THE NUMBER OF FURNITURE ITEMS IS SUBJECT TO CONFIRMATION BY THE OWNER.",
                                               "2. ALL LEVELS ARE IN METRES ABOVE DATUM.",
                                               "3. Provide individual occupant-controlled desk fan and task lighting.",
                                               "4. REFER LANDSCAPE DRAWINGS FOR EXTERNAL WORKS."], rng.randint(1, 3))):
                rh.text(cv, m + ex // 2 + 10, y + fs * 1.8 * (k + 1), ln, fs, (165, 165, 165), anchor="lm")
            rh.text(cv, img.shape[1] / 2 - tw / 2, y - fs * 4, f"{CAPTIONS[meta['building']].format(l='01')}  SCALE 1 : 200",
                    fs, (150, 150, 150))
            rh.render_texts(cv, rng)
            img = cv.img
        else:
            img, mask, lines, gt = _pad(img, mask, lines, gt, m, m, tw + 2 * m, m, bg)
        H2, W2 = mask.shape
        cv2.rectangle(img, (m // 2, m // 2), (W2 - m // 2, H2 - m // 2), ink, 2)
        img = title_strip(img, mask, W2 - tw - m, m, tw, H2 - 2 * m, rng, meta["building"], ink)
        meta["sheet"] = "single+title"
    return img, mask, lines, meta, gt


def presentation_sheet(rng, np_rng, out_w=2400, out_h=1600, layout=None):
    """2-5 buildings on one sheet, each in its own frame with caption and title strip (like the samples)."""
    layout = layout or rng.choice(["5", "5", "4", "3", "2"])
    gap = 8
    if layout == "5":
        cells = [(0, 0, 0.5, 0.33), (0.5, 0, 0.5, 0.33), (0, 0.33, 0.5, 0.33), (0.5, 0.33, 0.5, 0.33), (0, 0.66, 1.0, 0.34)]
    elif layout == "4":
        cells = [(0, 0, 0.5, 0.5), (0.5, 0, 0.5, 0.5), (0, 0.5, 0.5, 0.5), (0.5, 0.5, 0.5, 0.5)]
    elif layout == "3":
        cells = [(0, 0, 1.0, 0.33), (0, 0.33, 1.0, 0.33), (0, 0.66, 1.0, 0.34)]
    else:
        cells = [(0, 0, 1.0, 0.5), (0, 0.5, 1.0, 0.5)]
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
        for _try in range(4):   # every building on the sheet must pass the door-path check on its own
            img, mask, lines, meta, gt = render_building(rng, np_rng, typ, mode="white")
            if audit_v6.reachable(gt) >= 0.999:
                break
        tw = int(w * (0.13 if cw > 0.9 else 0.2))
        cap_h = int(min(max(22, h * 0.09), 46))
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
                        min(max(9, cap_h * 0.38), 17), ink, rng)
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


def zoom_tile(rng, np_rng, typ=None):
    """A piece of a big CAD sheet at the resolution the importer reads PDFs (200 dpi, 1:100-1:200: 20-50 px per
    metre): walls as two fine strokes several pixels apart, single-stroke furniture, small text and dimension
    numbers, grid lines, leaders. The importer reads such drawings in 1,536 px tiles, so the model must too."""
    typ = typ or rng.choices(list(TYPE_WEIGHTS), list(TYPE_WEIGHTS.values()))[0]
    ppm = rng.uniform(18, 45)
    img, mask, lines, meta, gt = render_building(rng, np_rng, typ, ppm=ppm)
    H, W = mask.shape
    tw, th_ = min(W, rng.randint(1536, 2400)), min(H, rng.randint(1100, 2000))
    inside = np.argwhere(mask != BG)
    for _ in range(20):   # a window centred somewhere in the building, with walls and doors in it
        cy, cx = inside[rng.randrange(len(inside))] if len(inside) else (H // 2, W // 2)
        x0 = int(min(max(cx - tw // 2, 0), W - tw))
        y0 = int(min(max(cy - th_ // 2, 0), H - th_))
        sub = mask[y0:y0 + th_, x0:x0 + tw]
        if (sub == rh.WALL).mean() > 0.01 and (sub == rh.DOOR).any():
            break
    img, mask, lines = img[y0:y0 + th_, x0:x0 + tw].copy(), mask[y0:y0 + th_, x0:x0 + tw].copy(), lines[y0:y0 + th_, x0:x0 + tw].copy()
    meta["kind"] = "complex_v7_zoom"
    meta["crop"] = [x0, y0, tw, th_]
    return img, mask, lines, meta, gt_affine(gt, 1.0, -x0, -y0)


def render(rng, np_rng, theme=None):
    """(image, mask, centre-lines, meta, vector truth) for one v7 complex drawing:
    20 % presentation sheets, 20 % zoomed PDF tiles, 25 % DAS / antenna designs, 35 % single complex sheets
    (a further ~12 % of the others carry a DAS layer too)."""
    r = rng.random()
    if theme in ("sheet", "sheet5") or (theme is None and r < 0.20):
        return presentation_sheet(rng, np_rng, layout="5" if theme == "sheet5" else None)
    if theme == "zoom" or (theme is None and r < 0.40):
        return zoom_tile(rng, np_rng)
    if theme in ("das", "das_zoom") or (theme is None and r < 0.65):
        _FORCE["das"] = True
        try:
            if theme == "das_zoom":
                out = zoom_tile(rng, np_rng)
            else:
                out = single_sheet(rng, np_rng, None)
        finally:
            _FORCE["das"] = False
        out[3]["das"] = True
        return out
    return single_sheet(rng, np_rng, theme)
