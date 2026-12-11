"""Run 7 room programs: what each room of a real CAD drawing holds, laid out the way architects lay it out.

The user's sample drawings (and FloorPlanCAD's real CAD sheets, whose 35 classes include toilets, sinks, parking
spots and row chairs) are dense because every room carries a coherent, repeated arrangement: benches of desks with
a chair at each desk, a meeting table ringed by chairs, toilet cubicles with WC pans, partitions and door swings,
a vanity counter with basins, parking bays with their markings, chillers drawn dashed, rows of racks, beds with
bedside cabinets and curtain tracks, shelves in rows, rows of seats. render_hard's own furnishing scatters items;
here each room gets a program fitted to its own axis (rooms may be rotated or curved), drawn with 1 px pens.

Items are (kind, geometry in metres, info) like render_hard's, kinds prefixed "p_", drawn by draw_item below.
Labels: desks and tables 7, chairs and seats 8, fixtures and equipment (WC, basin, urinal, counter, cubicle
partition, sink, hob, rack, shelf, bed, plant, chiller) 17; bay lines, car outlines, arrows and curtain tracks stay
floor (they are markings and loose things, not structure).
"""
from __future__ import annotations

import math

import numpy as np
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box

import render_hard as rh

DESK, CHAIR, EQUIP = rh.DESK, rh.CHAIR, rh.EQUIPMENT
LABEL = {"p_desk": DESK, "p_table": DESK, "p_chair": CHAIR, "p_seat": CHAIR,
         "p_wc": EQUIP, "p_basin": EQUIP, "p_urinal": EQUIP, "p_counter": EQUIP, "p_partition": EQUIP,
         "p_sink": EQUIP, "p_hob": EQUIP, "p_rack": EQUIP, "p_shelf": EQUIP, "p_bed": EQUIP, "p_equip": EQUIP,
         "p_equip_dash": EQUIP, "p_bench": EQUIP, "p_cabinet": EQUIP}

KEYWORDS = [
    ("toilet", ("TOILET", "WC", "BATH", "SHOWER")),
    ("parking", ("PARK", "PODIUM", "DRIVE")),
    ("server", ("SERVER", "IT /", "SCADA", "DATA")),
    ("plant", ("PROCESS", "PACKAGING", "DISPATCH", "RECEIVING", "WORKSHOP", "BAGGAGE", "LOADING", "AHU", "CHILLER", "PUMP", "COMPRESSOR", "PLANT", "ELEC", "UPS", "GENERATOR", "WATER", "MIXING",
               "CIP", "HVAC")),
    ("ward", ("WARD", "ICU", "HDU", "NICU", "RECOVERY", "ISOLATION", "PRE-OP", "BEDROOM")),
    ("lab", ("LAB",)),
    ("meeting", ("MEETING", "CONF", "BOARD", "HUDDLE", "SEMINAR", "CRISIS")),
    ("canteen", ("PANTRY", "CANTEEN", "FOOD", "F&B", "RESTAURANT", "CAFE", "DINING")),
    ("kitchen", ("KITCHEN",)),
    ("classroom", ("TRAINING", "CLASS", "LIBRARY")),
    ("seating", ("WAITING", "LOUNGE", "DEPARTURE", "GATES", "ARRIVAL", "CONCOURSE", "LOBBY", "RECEPTION", "SECURITY",
                 "IMMIGRATION", "CUSTOMS")),
    ("auditorium", ("AUDITORIUM", "CINEMA")),
    ("shelves", ("RETAIL", "SUPERMARKET", "STORE", "PHARMACY", "ANCHOR", "SHOP", "SPARE", "TOOLS", "WAREHOUSE",
                 "GOODS", "MATERIAL", "KIOSK")),
    ("office", ("OFFICE", "OPEN", "ADMIN", "FACULTY", "HR", "CABIN", "INCUBATION", "INNOVATION", "COLLAB",
                "OPERATION", "CONTROL", "OPS", "STUDY", "NURSE", "REGISTRATION", "CONSULT")),
]
TYPE_DEFAULT = {"c_office": ["office", "office", "meeting", "canteen"], "c_hospital": ["ward", "ward", "office", "lab"],
                "c_campus": ["lab", "office", "classroom", "meeting"], "c_mall": ["shelves", "canteen", "seating"],
                "c_terminal": ["seating", "shelves", "canteen", "office"], "c_plant": ["plant", "shelves", "office"],
                "c_residential": ["ward", "canteen", "kitchen"], "c_parking": ["parking"]}


# ------------------------------------------------------------------ room frame
class Frame:
    """The room in its own axis (longest side of its minimum rectangle along x)."""

    def __init__(self, poly, margin):
        mrr = poly.minimum_rotated_rectangle
        cs = list(mrr.exterior.coords)
        e = max(((cs[i], cs[i + 1]) for i in range(4)), key=lambda e: math.dist(*e))
        self.ang = math.degrees(math.atan2(e[1][1] - e[0][1], e[1][0] - e[0][0]))
        self.c = poly.centroid
        self.local = affinity.rotate(poly, -self.ang, origin=self.c)
        self.inner = self.local.buffer(-margin, join_style=2)
        self.items = []

    def bounds(self):
        return self.inner.bounds if not self.inner.is_empty else (0, 0, 0, 0)

    def fits(self, g):
        return not self.inner.is_empty and self.inner.contains(g)

    def add(self, kind, g, info=None, check=True):
        if check and not self.fits(g):
            return False
        self.items.append((kind, g, dict(info or {})))
        return True

    def world(self):
        out = []
        for kind, g, info in self.items:
            gw = affinity.rotate(g, self.ang, origin=self.c)
            if "dir" in info:
                info["dir"] = (info["dir"] + self.ang) % 360
            out.append((kind, gw, info))
        return out


def _chairs_along(f, x0, x1, y, side, pitch, cs, kind="p_chair"):
    """Chairs of size cs at pitch along y, on `side` (+1 below / -1 above)."""
    n = max(1, int((x1 - x0) / pitch))
    off = (x1 - x0 - n * pitch) / 2
    for i in range(n):
        cx = x0 + off + (i + 0.5) * pitch
        cy = y + side * (cs / 2 + 0.08)
        f.add(kind, box(cx - cs / 2, cy - cs / 2, cx + cs / 2, cy + cs / 2), dict(dir=90 if side > 0 else 270))


# ------------------------------------------------------------------ programs (local frame: x along the room)
def prog_office(f, rng):
    x0, y0, x1, y1 = f.bounds()
    dw, dd = rng.uniform(1.2, 1.6), rng.uniform(0.6, 0.8)
    cs = rng.uniform(0.45, 0.6)
    per = rng.randint(2, 5)
    aisle = rng.uniform(1.2, 1.8)
    cl_w, cl_h = per * dw, 2 * dd
    step_x, step_y = cl_w + aisle, cl_h + 2 * (cs + 0.25) + aisle
    divider = rng.random() < 0.5
    y = y0 + cs + 0.3
    while y + cl_h + cs + 0.3 <= y1:
        x = x0 + rng.uniform(0, 0.5)
        while x + cl_w <= x1:
            for row in range(2):
                yy = y + row * dd
                for k in range(per):
                    d = box(x + k * dw, yy, x + (k + 1) * dw, yy + dd)
                    if f.add("p_desk", d):
                        side = -1 if row == 0 else 1
                        cy = yy + (0 if row == 0 else dd) + side * (cs / 2 + 0.1)
                        cx = x + (k + 0.5) * dw
                        f.add("p_chair", box(cx - cs / 2, cy - cs / 2, cx + cs / 2, cy + cs / 2), dict(dir=270 if row == 0 else 90))
            if divider:
                f.add("p_partition", LineString([(x, y + dd), (x + cl_w, y + dd)]), check=False) if f.fits(box(x, y, x + cl_w, y + 2 * dd)) else None
            x += step_x
        y += step_y


def prog_meeting(f, rng):
    x0, y0, x1, y1 = f.bounds()
    W, H = x1 - x0, y1 - y0
    cs = rng.uniform(0.45, 0.55)
    tw, th = W - 2 * (cs + 0.5), min(H - 2 * (cs + 0.5), rng.uniform(1.0, 1.8))
    if tw < 1.2 or th < 0.8:
        return
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    style = rng.choice(["rect", "rect", "round", "oval", "u", "ring"])
    pitch = rng.uniform(0.65, 0.8)
    if style == "u" and H > 5:
        t = 0.6
        ty0, ty1 = y0 + cs + 0.4, y1 - cs - 0.4
        tx0, tx1 = x0 + cs + 0.4, x1 - 0.8
        parts = [box(tx0, ty0, tx1, ty0 + t), box(tx0, ty1 - t, tx1, ty1), box(tx0, ty0, tx0 + t, ty1)]
        for p in parts:
            f.add("p_table", p)
        _chairs_along(f, tx0 + t, tx1, ty0 + t, 1, pitch, cs)
        _chairs_along(f, tx0 + t, tx1, ty1 - t, -1, pitch, cs)
        _chairs_along(f, tx0, tx1, ty0, -1, pitch, cs)
        _chairs_along(f, tx0, tx1, ty1, 1, pitch, cs)
        return
    if style == "ring" and H > 5 and W > 6:
        outer = box(cx - tw / 2, y0 + cs + 0.4, cx + tw / 2, y1 - cs - 0.4)
        ring = outer.difference(outer.buffer(-0.7, join_style=2))
        f.add("p_table", ring)
        b = outer.bounds
        _chairs_along(f, b[0], b[2], b[1], -1, pitch, cs)
        _chairs_along(f, b[0], b[2], b[3], 1, pitch, cs)
        return
    t = box(cx - tw / 2, cy - th / 2, cx + tw / 2, cy + th / 2)
    if style == "round":
        t = Point(cx, cy).buffer(min(tw, th * 2) / 2, 32)
        t = affinity.scale(t, 1.0, th / max(t.bounds[3] - t.bounds[1], 1e-3))
    elif style == "oval":
        t = t.buffer(-th / 2.2).buffer(th / 2.2, 24)
    f.add("p_table", t)
    b = t.bounds
    _chairs_along(f, b[0] + 0.2, b[2] - 0.2, b[1], -1, pitch, cs)
    _chairs_along(f, b[0] + 0.2, b[2] - 0.2, b[3], 1, pitch, cs)
    if rng.random() < 0.7:
        for x, d in ((b[0], 180), (b[2], 0)):
            sx = x + (cs / 2 + 0.1) * (1 if d == 0 else -1)
            f.add("p_chair", box(sx - cs / 2, cy - cs / 2, sx + cs / 2, cy + cs / 2), dict(dir=d))
    if rng.random() < 0.5:   # credenza / screen on the end wall
        f.add("p_cabinet", box(x1 - 0.45, cy - 1.0, x1, cy + 1.0))


def prog_canteen(f, rng):
    x0, y0, x1, y1 = f.bounds()
    round_t = rng.random() < 0.4
    ts = rng.uniform(0.75, 1.0) if not round_t else rng.uniform(0.8, 1.2)
    cs = rng.uniform(0.4, 0.5)
    pitch = ts + 2 * cs + rng.uniform(0.6, 1.2)
    for y in np.arange(y0 + pitch / 2, y1 - pitch / 2 + 1e-6, pitch):
        for x in np.arange(x0 + pitch / 2, x1 - pitch / 2 + 1e-6, pitch):
            if round_t:
                t = Point(x, y).buffer(ts / 2, 24)
                if not f.add("p_table", t):
                    continue
                n = rng.choice([4, 5, 6])
                for k in range(n):
                    a = 2 * math.pi * k / n
                    px, py = x + math.cos(a) * (ts / 2 + cs / 2 + 0.05), y + math.sin(a) * (ts / 2 + cs / 2 + 0.05)
                    f.add("p_chair", Point(px, py).buffer(cs / 2, 12), dict(dir=math.degrees(a)))
            else:
                t = box(x - ts / 2, y - ts / 2, x + ts / 2, y + ts / 2)
                if not f.add("p_table", t):
                    continue
                for dx, dy, d in ((0, -1, 270), (0, 1, 90), (-1, 0, 180), (1, 0, 0)):
                    px, py = x + dx * (ts / 2 + cs / 2 + 0.05), y + dy * (ts / 2 + cs / 2 + 0.05)
                    f.add("p_chair", box(px - cs / 2, py - cs / 2, px + cs / 2, py + cs / 2), dict(dir=d))
    if rng.random() < 0.6:
        prog_kitchen(f, rng, counter_only=True)


def prog_kitchen(f, rng, counter_only=False):
    x0, y0, x1, y1 = f.local.buffer(-0.02).bounds
    d = rng.uniform(0.55, 0.65)
    L = min(x1 - x0 - 0.2, rng.uniform(2.5, 8))
    c = box(x0 + 0.1, y1 - d - 0.05, x0 + 0.1 + L, y1 - 0.05)
    if not f.local.contains(c):
        return
    f.add("p_counter", c, check=False)
    sx = x0 + 0.1 + L * rng.uniform(0.2, 0.4)
    f.add("p_sink", box(sx, y1 - d + 0.05, sx + 0.8, y1 - 0.12), check=False)
    if not counter_only:
        hx = x0 + 0.1 + L * rng.uniform(0.55, 0.75)
        f.add("p_hob", box(hx, y1 - d + 0.05, hx + 0.6, y1 - 0.1), check=False)
        if f.inner.area > 8 and rng.random() < 0.6:   # island
            cx, cy = (f.inner.bounds[0] + f.inner.bounds[2]) / 2, (f.inner.bounds[1] + f.inner.bounds[3]) / 2
            f.add("p_counter", box(cx - 1.0, cy - 0.45, cx + 1.0, cy + 0.45))


def prog_toilet(f, rng):
    """Cubicles along one long wall (partition, WC, door swing), vanity with basins opposite, urinals."""
    x0, y0, x1, y1 = f.local.buffer(-0.02).bounds
    cw, cd = rng.uniform(0.85, 1.05), rng.uniform(1.4, 1.7)
    if y1 - y0 < cd + 1.4 or x1 - x0 < cw * 2:
        cd = min(cd, (y1 - y0) * 0.55)
    n = int((x1 - x0 - 0.1) // cw)
    for i in range(n):
        a = x0 + 0.05 + i * cw
        cell = box(a, y0, a + cw, y0 + cd)
        if not f.local.contains(cell.buffer(-0.02)):
            continue
        f.add("p_partition", LineString([(a + cw, y0), (a + cw, y0 + cd)]), check=False)
        f.add("p_partition", LineString([(a + 0.05, y0 + cd), (a + 0.15, y0 + cd)]), check=False)
        f.add("p_partition", LineString([(a + cw - 0.12, y0 + cd), (a + cw, y0 + cd)]), check=False)
        f.add("p_wc", box(a + cw / 2 - 0.2, y0 + 0.05, a + cw / 2 + 0.2, y0 + 0.75), dict(dir=90), check=False)
        f.add("p_swing", LineString([(a + 0.15, y0 + cd), (a + cw - 0.12, y0 + cd)]), dict(inward=True), check=False)
    if y1 - y0 > cd + 1.5:
        d = rng.uniform(0.5, 0.6)
        vl = min(x1 - x0 - 0.4, rng.uniform(1.8, 4.5))
        v = box(x0 + 0.2, y1 - d - 0.02, x0 + 0.2 + vl, y1 - 0.02)
        if f.local.contains(v):
            f.add("p_counter", v, check=False)
            for k in range(max(1, int(vl // 0.75))):
                bx = x0 + 0.2 + 0.375 + k * 0.75
                f.add("p_basin", box(bx - 0.22, y1 - d + 0.08, bx + 0.22, y1 - 0.1), check=False)
        if rng.random() < 0.6:
            for k in range(rng.randint(2, 5)):
                ux = x0 + 0.2 + vl + 0.4 + k * 0.7
                u = box(ux, y1 - 0.4, ux + 0.4, y1 - 0.02)
                if f.local.contains(u):
                    f.add("p_urinal", u, dict(dir=270), check=False)


def prog_parking(f, rng):
    """Bays 2.4-2.6 x 5 m on both sides of 6 m aisles, marked by lines, triangles, car outlines or numbers."""
    x0, y0, x1, y1 = f.bounds()
    bw, bd, aisle = rng.uniform(2.4, 2.6), 5.0, rng.uniform(6.0, 7.0)
    mark = rng.choice(["tri", "tri", "car", "number", "none"])
    rows = []
    y = y0
    while y + bd <= y1:
        rows.append((y, 1))
        if y + 2 * bd + aisle <= y1 + 1e-6 or y + bd + aisle + bd <= y1:
            rows.append((y + bd + aisle, -1))
        if y + 2 * bd <= y1 and rng.random() < 0.5 and y + 3 * bd + aisle <= y1:   # back-to-back double row
            pass
        y += 2 * bd + aisle + 0.2
    k = 0
    for ry, side in rows:
        n = int((x1 - x0) // bw)
        for i in range(n + 1):
            x = x0 + i * bw
            f.add("p_bay", LineString([(x, ry), (x, ry + bd)]), check=False) if f.local.contains(LineString([(x, ry), (x, ry + bd)])) else None
        back = LineString([(x0, ry if side > 0 else ry + bd), (x0 + n * bw, ry if side > 0 else ry + bd)])
        if f.local.contains(back):
            f.add("p_bay", back, check=False)
        for i in range(n):
            x = x0 + i * bw
            k += 1
            if mark == "tri":
                tip = (x + bw / 2, ry + 0.3) if side > 0 else (x + bw / 2, ry + bd - 0.3)
                base = ry + bd - 0.3 if side > 0 else ry + 0.3
                f.add("p_tri", Polygon([tip, (x + 0.4, base), (x + bw - 0.4, base)]))
            elif mark == "car" and rng.random() < 0.7:
                car = box(x + 0.35, ry + 0.4, x + bw - 0.35, ry + bd - 0.4).buffer(-0.25).buffer(0.25, 8)
                f.add("p_car", car, dict(dir=90 if side > 0 else 270))
            elif mark == "number":
                f.add("p_text", Point(x + bw / 2, ry + bd / 2), dict(s=f"{k:03d}"))
        if ry + bd + aisle / 2 < y1:
            ay = ry + bd + aisle / 2 if side > 0 else ry - aisle / 2
            if y0 < ay < y1:
                for ax in np.arange(x0 + 4, x1 - 4, rng.uniform(12, 20)):
                    f.add("p_arrow", LineString([(ax, ay), (ax + 3, ay)] if rng.random() < 0.5 else [(ax + 3, ay), (ax, ay)]))


def prog_plant(f, rng):
    """Chillers / AHUs / pumps / tanks / panels, some drawn dashed (equipment above or by others)."""
    x0, y0, x1, y1 = f.bounds()
    dashed = rng.random() < 0.5
    tries = int(max(3, f.inner.area / 12))
    for _ in range(tries):
        kind = rng.choice(["chiller", "pump", "tank", "panel", "ahu"])
        if kind == "chiller":
            w, h = rng.uniform(3, 6.5), rng.uniform(1.2, 2.4)
        elif kind == "ahu":
            w, h = rng.uniform(2.5, 5), rng.uniform(1.0, 1.8)
        elif kind == "pump":
            w, h = rng.uniform(0.8, 1.4), rng.uniform(0.5, 0.8)
        elif kind == "tank":
            w = h = rng.uniform(1.2, 3.0)
        else:
            w, h = rng.uniform(1.6, 4.8), 0.6
        x, y = rng.uniform(x0, max(x0, x1 - w)), rng.uniform(y0, max(y0, y1 - h))
        g = Point(x + w / 2, y + h / 2).buffer(w / 2, 32) if kind == "tank" else box(x, y, x + w, y + h)
        if any(g.buffer(0.6).intersects(it[1]) for it in f.items):
            continue
        f.add("p_equip_dash" if (dashed and rng.random() < 0.7) else "p_equip", g, dict(sub=kind))


def prog_server(f, rng):
    x0, y0, x1, y1 = f.bounds()
    rd, rw = rng.uniform(1.0, 1.2), 0.6
    aisle = rng.uniform(1.0, 1.4)
    y = y0 + 0.3
    while y + rd <= y1:
        n = int((x1 - x0 - 0.6) // rw)
        if n >= 2:
            f.add("p_rack", box(x0 + 0.3, y, x0 + 0.3 + n * rw, y + rd), dict(n=n))
        y += rd + aisle


def prog_ward(f, rng):
    """Beds head to the long wall, bedside cabinets, curtain tracks (dashed)."""
    x0, y0, x1, y1 = f.local.buffer(-0.1).bounds
    bw, bl = rng.uniform(0.9, 1.0), rng.uniform(2.0, 2.2)
    pitch = rng.uniform(2.4, 3.2)
    curt = rng.random() < 0.7
    for side in ((1, -1) if y1 - y0 > 2 * bl + 1.8 else (1,)):
        yb = y0 + 0.05 if side == 1 else y1 - 0.05 - bl
        for x in np.arange(x0 + 0.6, x1 - bw - 0.3, pitch):
            b = box(x, yb, x + bw, yb + bl)
            if not f.local.contains(b):
                continue
            f.add("p_bed", b, dict(dir=90 if side == 1 else 270), check=False)
            cab = box(x + bw + 0.1, yb + (0.05 if side == 1 else bl - 0.5), x + bw + 0.55, yb + (0.5 if side == 1 else bl - 0.05))
            if f.local.contains(cab):
                f.add("p_cabinet", cab, check=False)
            if curt:
                c0, c1 = x - 0.5, x + pitch - 0.5
                ye = yb + bl + 0.4 if side == 1 else yb - 0.4
                yw = yb if side == 1 else yb + bl
                f.add("p_curtain", LineString([(c0, yw), (c0, ye), (min(c1, x1), ye)]), check=False)


def prog_lab(f, rng):
    x0, y0, x1, y1 = f.bounds()
    bd = rng.uniform(1.2, 1.6)   # island bench, both sides used
    pitch = bd + 2 * 1.2
    for y in np.arange(y0 + 1.0, y1 - bd, pitch):
        b = box(x0 + 0.5, y, x1 - 1.5, y + bd)
        if f.add("p_bench", b):
            for x in np.arange(x0 + 0.9, x1 - 1.8, rng.uniform(1.1, 1.5)):
                for yy in (y - 0.35, y + bd + 0.35):
                    f.add("p_seat", Point(x, yy).buffer(0.2, 12))
            if rng.random() < 0.6:
                for x in np.arange(x0 + 1.0, x1 - 2.0, 2.4):
                    f.add("p_sink", box(x, y + bd / 2 - 0.25, x + 0.5, y + bd / 2 + 0.25))
    xs0, ys0, xs1, ys1 = f.local.buffer(-0.05).bounds
    hood = box(xs0 + 0.5, ys1 - 0.8, min(xs1 - 0.5, xs0 + 0.5 + rng.uniform(3, 7)), ys1 - 0.02)
    if f.local.contains(hood):
        f.add("p_equip", hood, dict(sub="hood"), check=False)


def prog_classroom(f, rng):
    x0, y0, x1, y1 = f.bounds()
    dw, dd = rng.uniform(1.2, 1.5), rng.uniform(0.5, 0.6)
    cs = 0.45
    f.add("p_desk", box(x1 - 1.0, (y0 + y1) / 2 - 0.8, x1 - 0.3, (y0 + y1) / 2 + 0.8))
    for x in np.arange(x0 + 0.3, x1 - 2.5, dd + cs + rng.uniform(0.5, 0.8)):
        for y in np.arange(y0 + 0.2, y1 - dw, dw + rng.uniform(0.15, 0.8)):
            if f.add("p_desk", box(x + cs + 0.1, y, x + cs + 0.1 + dd, y + dw)):
                for k in (0.25, 0.75):
                    f.add("p_chair", box(x, y + dw * k - cs / 2, x + cs, y + dw * k + cs / 2), dict(dir=180))


def prog_seating(f, rng):
    """Rows of linked seats (waiting areas, gates, lounges), some back-to-back, kiosks / desks."""
    x0, y0, x1, y1 = f.bounds()
    sw = rng.uniform(0.5, 0.6)
    rows_gap = rng.uniform(1.6, 2.4)
    n_per = rng.randint(4, 10)
    for y in np.arange(y0 + 0.5, y1 - sw, rows_gap):
        for x in np.arange(x0 + 0.5, x1 - n_per * sw, n_per * sw + rng.uniform(1.2, 2.5)):
            for k in range(n_per):
                f.add("p_seat", box(x + k * sw + 0.03, y, x + (k + 1) * sw - 0.03, y + sw))
                if rng.random() < 0.5:
                    f.add("p_seat", box(x + k * sw + 0.03, y + sw + 0.05, x + (k + 1) * sw - 0.03, y + 2 * sw + 0.05))
    if rng.random() < 0.5:
        cx, cy = (x0 + x1) / 2, y0 + 0.4
        f.add("p_counter", box(cx - 2, cy, cx + 2, cy + 0.7))


def prog_auditorium(f, rng):
    x0, y0, x1, y1 = f.bounds()
    stage = box(x0, y0, x0 + min(5, (x1 - x0) * 0.2), y1)
    f.add("p_equip", stage.buffer(-0.2, join_style=2), dict(sub="stage"))
    cx, cy = x0, (y0 + y1) / 2
    sw = 0.52
    for r in np.arange((x1 - x0) * 0.3, x1 - x0 - 0.5, rng.uniform(0.9, 1.05)):
        n = int(2 * r * 0.9 / sw)
        for k in range(n):
            a = (k / max(n - 1, 1) - 0.5) * 1.6
            px, py = cx + r * math.cos(a), cy + r * math.sin(a) * 1.2
            f.add("p_seat", Point(px, py).buffer(sw / 2 - 0.04, 8))


def prog_shelves(f, rng):
    x0, y0, x1, y1 = f.bounds()
    d = rng.uniform(0.6, 1.2)
    aisle = rng.uniform(1.5, 2.6)
    vertical = rng.random() < 0.4
    if not vertical:
        for y in np.arange(y0 + 0.5, y1 - d, d + aisle):
            f.add("p_shelf", box(x0 + 1.0, y, x1 - 1.0, y + d), dict(n=max(2, int((x1 - x0 - 2) / 1.2))))
    else:
        for x in np.arange(x0 + 0.5, x1 - d, d + aisle):
            f.add("p_shelf", box(x, y0 + 1.0, x + d, y1 - 1.0), dict(n=max(2, int((y1 - y0 - 2) / 1.2)), vertical=True))


PROGRAMS = {"office": prog_office, "meeting": prog_meeting, "canteen": prog_canteen, "kitchen": prog_kitchen,
            "toilet": prog_toilet, "parking": prog_parking, "plant": prog_plant, "server": prog_server,
            "ward": prog_ward, "lab": prog_lab, "classroom": prog_classroom, "seating": prog_seating,
            "auditorium": prog_auditorium, "shelves": prog_shelves}


def program_of(room, typ, rng):
    name = (room.get("name") or "").upper()
    if room.get("program"):
        return room["program"]
    if room["kind"] == "toilet":
        return "toilet"
    if room["kind"] == "auditorium":
        return "auditorium"
    if room["kind"] == "open":
        return "office"
    for prog, keys in KEYWORDS:
        if any(k in name for k in keys):
            return prog
    return rng.choice(TYPE_DEFAULT.get(typ, ["office"]))


def furnish_programs(rooms, typ, rng, diff, share=0.85):
    """(items, rooms left for render_hard's own furnishing)."""
    items, rest = [], []
    for r in rooms:
        if r["kind"] in ("stair", "spiral", "lift", "void", "corridor", "atrium") or r["poly"].area < 5 or \
                (rng.random() > share and not r.get("program")):
            rest.append(r)
            continue
        prog = program_of(r, typ, rng)
        if prog == "parking" and r["poly"].area < 60:
            prog = "plant"
        if prog in ("toilet", "kitchen") and r["poly"].area > 60:
            prog = "canteen" if prog == "kitchen" else "toilet"
        margin = {"toilet": 0.0, "kitchen": 0.0, "parking": 0.3, "ward": 0.1}.get(prog, rng.uniform(0.5, 0.9))
        f = Frame(r["poly"], margin)
        if f.inner.is_empty:
            rest.append(r)
            continue
        try:
            PROGRAMS[prog](f, rng)
        except Exception:
            f.items = []
        if not f.items:
            rest.append(r)
            continue
        r["program"] = prog
        items += f.world()
    return items, rest


# ------------------------------------------------------------------ drawing
def _px(cv, pts):
    return [cv.p(x, y) for x, y in pts]


def _pl(cv, pts, col, closed=False, dash=None):
    rh.polyline(cv.img, _px(cv, pts), col, 1, closed=closed, dash=dash)


def _ring(cv, g, col, dash=None):
    for p in rh.parts(g):
        _pl(cv, list(p.exterior.coords), col, closed=True, dash=dash)
        for h in p.interiors:
            _pl(cv, list(h.coords), col, closed=True, dash=dash)


def _ellipse(cx, cy, a, b, ang, n=28, t0=0.0, t1=2 * math.pi):
    ca, sa = math.cos(math.radians(ang)), math.sin(math.radians(ang))
    out = []
    for t in np.linspace(t0, t1, n):
        x, y = a * math.cos(t), b * math.sin(t)
        out.append((cx + x * ca - y * sa, cy + x * sa + y * ca))
    return out


def _local(g, info):
    """Centre, half sizes along / across the item's direction."""
    d = info.get("dir", 0.0)
    c = g.centroid
    r = affinity.rotate(g, -d, origin=c)
    b = r.bounds
    return c.x, c.y, (b[2] - b[0]) / 2, (b[3] - b[1]) / 2, d


def _to(cx, cy, d, u, v):
    ca, sa = math.cos(math.radians(d)), math.sin(math.radians(d))
    return (cx + u * ca - v * sa, cy + u * sa + v * ca)


def draw_item(cv, lab, kind, g, info, rng, st):
    """Draws one program item (1 px pens) and writes its label into `lab` (merged onto floor only)."""
    if st.get("p_col") is None:
        light = st["mode"] in ("white", "grey", "sepia")
        st["p_col"] = rng.choice([st["ink"], st["ink"], (110, 110, 110), (140, 140, 140), (80, 80, 80)]) if light else st["ink"]
        st["p_fix"] = rng.choice([st["p_col"], st["ink"], (160, 90, 40), (60, 60, 160)]) if light else st["ink"]
        st["p_mark"] = rng.choice([st["p_col"], (150, 150, 150), (60, 60, 60)]) if light else st["faint"]
    col, fix, mark = st["p_col"], st["p_fix"], st["p_mark"]
    cls = LABEL.get(kind)
    if cls:
        gg = g if g.geom_type in ("Polygon", "MultiPolygon") else g.buffer(max(0.04, 0.7 / cv.ppm), cap_style=2)
        rh.fill_geom(lab, cv.g(gg), cls)
    if kind in ("p_desk", "p_table", "p_counter", "p_cabinet", "p_bench"):
        _ring(cv, g, col if kind in ("p_desk", "p_table") else fix)
        if kind == "p_cabinet":
            b = g.bounds
            _pl(cv, [(b[0], b[1]), (b[2], b[3])], fix)
    elif kind in ("p_chair", "p_seat"):
        if g.geom_type == "Polygon" and len(g.exterior.coords) == 5:
            cx, cy, a, b, d = _local(g, info)
            _pl(cv, [_to(cx, cy, d, -a * 0.8, -b * 0.8), _to(cx, cy, d, a * 0.8, -b * 0.8), _to(cx, cy, d, a * 0.8, b * 0.8),
                     _to(cx, cy, d, -a * 0.8, b * 0.8)], col, closed=True)
            if kind == "p_chair" and cv.ppm * a > 3:   # back rest on the far side
                _pl(cv, [_to(cx, cy, d, -a, b * 0.95), _to(cx, cy, d, a, b * 0.95)], col)
        else:
            _ring(cv, g, col)
    elif kind == "p_partition":
        _pl(cv, list(g.coords), fix)
    elif kind == "p_swing":
        (ax, ay), (bx, by) = g.coords[0], g.coords[-1]
        w = math.hypot(bx - ax, by - ay)
        a0 = math.atan2(by - ay, bx - ax)
        pts = [(ax + w * math.cos(a0 - t), ay + w * math.sin(a0 - t)) for t in np.linspace(0, math.pi / 2, 10)]
        _pl(cv, pts, mark)
        _pl(cv, [(ax, ay), pts[-1]], mark)
    elif kind == "p_wc":
        cx, cy, a, b, d = _local(g, info)   # a along dir (pan points along dir), b across
        _pl(cv, [_to(cx, cy, d, -a, -b), _to(cx, cy, d, -a + a * 0.5, -b), _to(cx, cy, d, -a + a * 0.5, b), _to(cx, cy, d, -a, b)], fix, closed=True)
        e = _ellipse(0, 0, a * 0.7, b * 0.85, 0)
        _pl(cv, [_to(cx, cy, d, a * 0.25 + u, v) for u, v in e], fix, closed=True)
    elif kind in ("p_basin", "p_urinal"):
        cx, cy, a, b, d = _local(g, info)
        _pl(cv, [_to(cx, cy, d, u, v) for u, v in _ellipse(0, 0, a * 0.9, b * 0.9, 0)], fix, closed=True)
        if kind == "p_urinal":
            _ring(cv, g, fix)
    elif kind == "p_sink":
        _ring(cv, g, fix)
        _ring(cv, g.buffer(-0.06, join_style=2), fix)
    elif kind == "p_hob":
        _ring(cv, g, fix)
        b = g.bounds
        r = min(b[2] - b[0], b[3] - b[1]) * 0.2
        for u in (0.28, 0.72):
            for v in (0.28, 0.72):
                cx, cy = b[0] + (b[2] - b[0]) * u, b[1] + (b[3] - b[1]) * v
                _pl(cv, _ellipse(cx, cy, r, r, 0, 16), fix, closed=True)
    elif kind in ("p_rack", "p_shelf"):
        _ring(cv, g, fix)
        b = g.bounds
        n = info.get("n", 4)
        vert = info.get("vertical", False) or (b[3] - b[1]) > (b[2] - b[0])
        for k in range(1, n):
            if vert:
                y = b[1] + (b[3] - b[1]) * k / n
                _pl(cv, [(b[0], y), (b[2], y)], fix)
            else:
                x = b[0] + (b[2] - b[0]) * k / n
                _pl(cv, [(x, b[1]), (x, b[3])], fix)
        if kind == "p_shelf" and rng.random() < 0.5:   # spine of a gondola
            if vert:
                _pl(cv, [((b[0] + b[2]) / 2, b[1]), ((b[0] + b[2]) / 2, b[3])], fix)
            else:
                _pl(cv, [(b[0], (b[1] + b[3]) / 2), (b[2], (b[1] + b[3]) / 2)], fix)
    elif kind == "p_bed":
        cx, cy, a, b, d = _local(g, info)   # head at -b side
        _ring(cv, g, fix)
        _pl(cv, [_to(cx, cy, d, -a, -b + 0.55), _to(cx, cy, d, a, -b + 0.55)], fix)
        _pl(cv, [_to(cx, cy, d, -a * 0.7, -b + 0.12), _to(cx, cy, d, a * 0.7, -b + 0.12), _to(cx, cy, d, a * 0.7, -b + 0.45),
                 _to(cx, cy, d, -a * 0.7, -b + 0.45)], fix, closed=True)
    elif kind in ("p_equip", "p_equip_dash"):
        dash = (6, 4) if kind == "p_equip_dash" else None
        _ring(cv, g, fix, dash)
        sub = info.get("sub")
        b = g.bounds
        if sub in ("chiller", "ahu"):
            n = max(1, int((b[2] - b[0]) / max(b[3] - b[1], 0.5)))
            r = min(b[3] - b[1], (b[2] - b[0]) / n) * 0.35
            for k in range(n):
                cx = b[0] + (b[2] - b[0]) * (k + 0.5) / n
                _pl(cv, _ellipse(cx, (b[1] + b[3]) / 2, r, r, 0, 20), fix, closed=True, dash=dash)
        elif sub == "pump":
            _pl(cv, _ellipse((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, (b[3] - b[1]) * 0.35, (b[3] - b[1]) * 0.35, 0, 14), fix, closed=True)
        elif sub == "tank":
            c = g.centroid
            r = (b[2] - b[0]) * 0.32
            _pl(cv, _ellipse(c.x, c.y, r, r, 0, 24), fix, closed=True, dash=dash)
        elif sub == "panel":
            for k in range(1, max(2, int((b[2] - b[0]) / 0.8))):
                x = b[0] + k * 0.8
                _pl(cv, [(x, b[1]), (x, b[3])], fix)
    elif kind == "p_bay":
        _pl(cv, list(g.coords), mark)
    elif kind == "p_tri":
        _ring(cv, g, mark)
    elif kind == "p_car":
        cx, cy, a, b, d = _local(g, info)
        _ring(cv, g, mark)
        for v in (-b * 0.35, b * 0.3):
            _pl(cv, [_to(cx, cy, d, -a * 0.8, v), _to(cx, cy, d, a * 0.8, v)], mark)
    elif kind == "p_arrow":
        (ax, ay), (bx, by) = g.coords[0], g.coords[-1]
        L = math.hypot(bx - ax, by - ay)
        ux, uy = (bx - ax) / L, (by - ay) / L
        _pl(cv, [(ax, ay), (bx, by)], mark)
        _pl(cv, [(bx - ux * 0.8 - uy * 0.4, by - uy * 0.8 + ux * 0.4), (bx, by), (bx - ux * 0.8 + uy * 0.4, by - uy * 0.8 - ux * 0.4)], mark)
    elif kind == "p_curtain":
        _pl(cv, list(g.coords), mark, dash=(5, 4))
    elif kind == "p_text":
        x, y = cv.p(g.x, g.y)
        rh.text(cv, x, y, info["s"], max(6.5, 0.45 * cv.ppm), mark)
