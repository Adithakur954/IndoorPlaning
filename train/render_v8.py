"""Run 8 drawings: every mistake found when real client sheets were imported with run 6 / run 7.

Nothing here copies a real drawing (those stay test-only); it draws the same KINDS of line-work, with random
buildings, sizes, pens, colours, dash lengths and scales, and labels them correctly:

  * podium  parking / office sheets: dashed beam pairs and grid lines (all dash lengths), parking bays with tall
            triangles, vehicle ramps with chevrons, site boundary walls with posts, louvre block facades, stairs,
            dimension chains and leaders through the plan
  * zoom    the same at the resolution the importer reads big sheets (18-130 px per metre; run 7 stopped at 45)
  * rf      faint drawing on a pale sheet with walls redrawn in thick colours (green, red dashed, yellow, cyan
            dashed), a thin black outer line, call-out boxes with leaders
  * sketch  simple hand-made plans: thin walls, large names, block arrows, dotted "Open To SKY" crosses, stairs
            without outline, printed lengths outside, title box and logos, empty page

Label rules: walls are walls in every pen (dashed colours, blocks, one thin line); beams, bays, ramps, arrows,
dimension / grid lines, text and logos never change the label below them; the site boundary is background.
Hooks into render_hard act only while `V8` is set, so older renderers and datasets are unchanged.
"""
import math

import cv2
import numpy as np
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import substring, unary_union

from PIL import Image, ImageDraw

import render_complex as rc
import render_hard as rh

BG, WALL, DOOR, WINDOW, FLOOR, COLUMN, STAIRS, VOID = (rh.BG, rh.WALL, rh.DOOR, rh.WINDOW, rh.FLOOR, rh.COLUMN,
                                                       rh.STAIRS, rh.VOID)
V8 = None        # settings of the drawing being made (None: hooks do nothing)

RED, GREEN, BLUE, YELLOW, CYAN, MAGENTA = (40, 40, 225), (40, 190, 40), (200, 70, 40), (0, 225, 240), (220, 200, 0), (200, 60, 220)
CAD = [RED, GREEN, BLUE, YELLOW, CYAN, MAGENTA, (60, 60, 160), (0, 120, 220)]


# ------------------------------------------------------------------ line tools
def _dash(rng, ppm):
    """A dash pattern in pixels: from fine dots to the metre-long dashes of plotted beams."""
    k = rng.random()
    if k < 0.55:      # beam / hidden line
        on = max(3.0, rng.uniform(0.25, 1.3) * ppm)
        return (on, max(2.0, on * rng.uniform(0.15, 0.7)))
    if k < 0.8:       # dash-dot
        on = max(5.0, rng.uniform(0.5, 2.0) * ppm)
        g = max(2.0, on * rng.uniform(0.1, 0.25))
        return (on, g, max(1.0, on * 0.12), g)
    on = max(1.0, rng.uniform(0.06, 0.2) * ppm)     # dotted
    return (on, max(2.0, on * rng.uniform(1.0, 2.0)))


def line(lay, pts, dash=None, lw=1, closed=False):
    pts = [tuple(map(float, p)) for p in pts]
    if closed:
        pts.append(pts[0])
    if dash is None:
        cv2.polylines(lay, [rh._ipts(pts)], False, 255, lw, cv2.LINE_AA, 4)
        return
    k, left = 0, float(dash[0])
    segs = []
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        L = math.hypot(bx - ax, by - ay)
        if L < 1e-6:
            continue
        ux, uy, t = (bx - ax) / L, (by - ay) / L, 0.0
        while t < L - 1e-6 and len(segs) < 60000:
            e = min(L, t + left)
            if k % 2 == 0:
                segs.append(rh._ipts([(ax + ux * t, ay + uy * t), (ax + ux * e, ay + uy * e)]))
            left -= e - t
            t = e
            if left <= 1e-6:
                k += 1
                left = float(dash[k % len(dash)])
    if segs:
        cv2.polylines(lay, segs, False, 255, lw, cv2.LINE_AA, 4)


def geom_lines(cv, lay, geom, dash=None, lw=1):
    for p in rh.parts(geom):
        for r in [p.exterior, *p.interiors]:
            line(lay, cv.g(r).coords, dash, lw)
    for l in rh.lines_of(geom):
        line(lay, cv.g(l).coords, dash, lw)


def put(cv, lay, col, allow=None):
    on = lay > 0
    if allow is not None:
        on &= allow
    if on.any():
        a = (lay[on].astype(np.float32) / 255.0)[:, None]
        cv.img[on] = (cv.img[on] * (1 - a) + np.array(col, np.float32) * a).astype(np.uint8)


def layer(cv):
    return np.zeros(cv.mask.shape, np.uint8)


def pen(rng, st, faint=0.5):
    """Colour of a non-wall line: the wall pen itself, grey, or a CAD layer colour."""
    if st["mode"] not in ("white", "grey", "sepia"):
        return rng.choice([st["ink"], st["faint"], st["faint"]])
    k = rng.random()
    if k < faint:
        return (rng.randint(110, 200),) * 3
    return st["ink"] if k < 0.8 else rng.choice(CAD)


def width(rng, ppm):
    return 1 if ppm < 14 or rng.random() < 0.65 else rng.choice([1, 2, 2, 3])


# ------------------------------------------------------------------ line-work that is not a wall
def beams(cv, plan, rng, st):
    """Beams above: dashed pairs along the grid and between it, ending at crossing beams or running through."""
    xs, ys, s = plan.grid
    fp = plan.footprint.buffer(-plan.t_ext * 0.5)
    if fp.is_empty:
        return
    x0, y0, x1, y1 = fp.bounds
    bw = rng.uniform(0.2, 0.8)
    xs, ys = [x for x in xs if rng.random() < 0.85], [y for y in ys if rng.random() < 0.85]
    if rng.random() < 0.5:        # secondary beams between the grid lines
        xs += [x + s * rng.choice([0.5, 0.33]) for x in xs if rng.random() < 0.7]
    if rng.random() < 0.3:
        ys += [y + s * 0.5 for y in ys if rng.random() < 0.7]
    dash = _dash(rng, cv.ppm) if rng.random() < 0.95 else None    # a few are plotted solid
    lay, lw = layer(cv), width(rng, cv.ppm)
    if rng.random() < 0.6:        # outlines of the beam grid: each slab panel becomes a dashed rectangle
        strips = [box(x - bw / 2, y0 - 1, x + bw / 2, y1 + 1) for x in xs] + \
                 [box(x0 - 1, y - bw / 2, x1 + 1, y + bw / 2) for y in ys]
        if strips:
            geom_lines(cv, lay, fp.difference(unary_union(strips)), dash, lw)
    else:
        for x in xs:
            for o in ((-bw / 2, bw / 2) if rng.random() < 0.8 else (0,)):
                geom_lines(cv, lay, LineString([(x + o, y0), (x + o, y1)]).intersection(fp), dash, lw)
        for y in ys:
            for o in ((-bw / 2, bw / 2) if rng.random() < 0.8 else (0,)):
                geom_lines(cv, lay, LineString([(x0, y + o), (x1, y + o)]).intersection(fp), dash, lw)
    put(cv, lay, pen(rng, st, 0.6), ~np.isin(cv.mask, (WALL, COLUMN)))


def bays(cv, plan, rng, st):
    """Parking bays as real podium sheets draw them: boxes with tall triangles (or cars, crosses, numbers),
    in groups between the columns, one or two rows deep."""
    zone = getattr(plan, "v8_bays", None)
    if not zone:
        return
    xs, _ys, _s = plan.grid
    lay, G = layer(cv), cv.g
    style = rng.choice(["tri", "tri", "tri", "box", "number", "x", "car"])
    if V8.get("cars"):        # parking drawings: most bays hold a detailed car, the rest are marked the usual ways
        style = rng.choice(["detail"] * 8 + ["tri", "box", "number", "x", "car"])
        full = rng.uniform(.6, 1.0)
    else:
        full = 0.0                             # no random draw here: other kinds stay exactly as before
    plan.v8_cars = []                          # footprints of the vehicles drawn, so none is drawn over another
    n = 0
    for poly in zone:
        fr = poly.buffer(-(plan.t_int / 2 + rng.uniform(0.02, 0.6)))
        if fr.is_empty:
            continue
        x0, y0, x1, y1 = fr.bounds
        bw, bd = rng.uniform(2.3, 2.7), rng.uniform(4.8, 5.4)
        y = y0 + rng.choice([0.0, 0.0, rng.uniform(0, 3)])
        while y + bd < y1:
            for r in range(rng.choice([1, 2, 2])):
                yy = y + r * bd
                cols = sorted([x0] + [x + 0.45 for x in xs if x0 < x < x1])
                for a, b in zip(cols, cols[1:] + [x1]):
                    for i in range(int((b - a - 0.5) // bw)):
                        cell = box(a + i * bw, yy, a + (i + 1) * bw, yy + bd)
                        if rng.random() < 0.05 or not fr.contains(cell):
                            continue
                        n += 1
                        line(lay, G(cell.exterior).coords)
                        cx, m = a + (i + 0.5) * bw, 0.2
                        if style == "tri":
                            tip, base = (yy + m, yy + bd - m) if r % 2 == 0 else (yy + bd - m, yy + m)
                            line(lay, [cv.p(cx, tip), cv.p(cx - bw * 0.39, base), cv.p(cx + bw * 0.39, base)], closed=True)
                        elif style == "x":
                            line(lay, [cv.p(cell.bounds[0], yy), cv.p(cell.bounds[2], yy + bd)])
                            line(lay, [cv.p(cell.bounds[0], yy + bd), cv.p(cell.bounds[2], yy)])
                        elif style == "number":
                            q = cv.p(cx, yy + bd / 2)
                            rh.text(cv, q[0], q[1], f"P-{n:02d}", max(7, 0.6 * cv.ppm), st["ink"])
                        elif style == "car":
                            line(lay, G(box(cx - 0.85, yy + 0.4, cx + 0.85, yy + bd - 0.4).buffer(-0.4).buffer(0.4)).exterior.coords)
                        elif style == "detail" and rng.random() < full:
                            plan.v8_cars.append(draw_vehicle(
                                cv, lay, (cx + rng.uniform(-.12, .12), yy + bd / 2 + rng.uniform(-.25, .25)),
                                90 + (0 if (r % 2 == 0) == (rng.random() < .85) else 180) + rng.uniform(-4, 4),
                                rng, rng.choice(["car", "car", "car", "suv", "suv", "van"])))
            y += 2 * bd + rng.uniform(5.5, 7.5)
    col = st["ink"] if rng.random() < 0.6 else pen(rng, st)
    put(cv, lay, col, ~np.isin(cv.mask, (WALL, COLUMN, DOOR)))


# ------------------------------------------------------------------ vehicles (parking drawings): never wall
def _vehicle_lines(rng, model):
    """Top view of one vehicle in metres, x along its length (front +x), y across: a list of (points, closed)."""
    out = []
    if model == "bike":
        L, W = rng.uniform(1.9, 2.2), rng.uniform(.6, .8)
        out.append(([(-L / 2, 0), (-L / 2 + .25, -W / 3), (L / 2 - .3, -W / 3), (L / 2, 0), (L / 2 - .3, W / 3),
                     (-L / 2 + .25, W / 3)], True))
        out.append(([(L / 2 - .45, -W / 2 - .1), (L / 2 - .45, W / 2 + .1)], False))       # handlebar
        out.append(([(-.35, -W / 4), (.25, -W / 4), (.25, W / 4), (-.35, W / 4)], True))  # seat
        return out, L, W
    L, W = {"car": (rng.uniform(4.1, 4.9), rng.uniform(1.7, 1.85)), "suv": (rng.uniform(4.5, 5.1), rng.uniform(1.85, 2.0)),
            "van": (rng.uniform(4.9, 5.6), rng.uniform(1.9, 2.05)), "truck": (rng.uniform(6.0, 8.5), rng.uniform(2.2, 2.5))}[model]
    if model == "truck":                                       # cab and load box
        cab = rng.uniform(1.6, 2.1)
        out.append(([(L / 2 - cab, -W / 2), (L / 2 - .25, -W / 2), (L / 2, -W / 2 + .3), (L / 2, W / 2 - .3), (L / 2 - .25, W / 2),
                     (L / 2 - cab, W / 2)], True))
        out.append(([(-L / 2, -W / 2), (L / 2 - cab - .1, -W / 2), (L / 2 - cab - .1, W / 2), (-L / 2, W / 2)], True))
        out.append(([(L / 2 - .7, -W / 2 + .2), (L / 2 - .7, W / 2 - .2)], False))
        return out, L, W
    # body: rounded front and back, a little narrower at the ends
    n, pts = 8, []
    fr, bk = rng.uniform(.35, .7), rng.uniform(.25, .55)
    for i in range(n + 1):                                     # front, right to left
        a = -math.pi / 2 + math.pi * i / n
        pts.append((L / 2 - fr + fr * math.cos(a), W / 2 * math.sin(a) * (1 if abs(a) > 1.2 else .97)))
    for i in range(n + 1):                                     # back, left to right
        a = math.pi / 2 + math.pi * i / n
        pts.append((-L / 2 + bk + bk * math.cos(a), W / 2 * math.sin(a)))
    out.append((pts, True))
    detail = rng.choice([1, 2, 2, 3, 3])
    ws, rs = rng.uniform(.12, .25) * L, rng.uniform(-.28, -.12) * L    # windscreen and rear window positions
    if model == "van":
        ws, rs = L / 2 - rng.uniform(.9, 1.2), -L / 2 + .25
    out.append(([(ws, -W / 2 + .18), (ws + .35, -W / 2 + .3), (ws + .35, W / 2 - .3), (ws, W / 2 - .18)], True))
    if detail >= 2:
        out.append(([(rs, -W / 2 + .2), (rs - .25, -W / 2 + .32), (rs - .25, W / 2 - .32), (rs, W / 2 - .2)], True))
        out.append(([(rs, -W / 2 + .2), (ws, -W / 2 + .18)], False))           # roof edges
        out.append(([(rs, W / 2 - .2), (ws, W / 2 - .18)], False))
    if detail >= 3:
        for s in (-1, 1):                                                       # mirrors and wheels
            out.append(([(ws + .1, s * W / 2), (ws + .02, s * (W / 2 + .18)), (ws + .28, s * (W / 2 + .14))], True))
            for x in (L / 2 - fr - .35, -L / 2 + bk + .35):
                out.append(([(x - .32, s * (W / 2 - .02)), (x + .32, s * (W / 2 - .02)), (x + .32, s * (W / 2 - .2)),
                             (x - .32, s * (W / 2 - .2))], True))
    return out, L, W


def _car_foot(at, deg, L, W):
    c, s_ = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    return Polygon([(at[0] + x * c - y * s_, at[1] + x * s_ + y * c) for x, y in
                    ((-L / 2, -W / 2), (L / 2, -W / 2), (L / 2, W / 2), (-L / 2, W / 2))])


def draw_vehicle(cv, lay, at, deg, rng, model="car", lw=None, parts=None):
    """One vehicle drawn on `lay` (metres in, pixels out), centred at `at`, front towards `deg`; returns its footprint."""
    parts, L, W = parts or _vehicle_lines(rng, model)
    c, s_ = math.cos(math.radians(deg)), math.sin(math.radians(deg))
    lw = lw or (1 if cv.ppm < 30 or rng.random() < .6 else rng.choice([1, 2, 2, 3]))
    for pts, closed in parts:
        line(lay, [cv.p(at[0] + x * c - y * s_, at[1] + x * s_ + y * c) for x, y in pts], lw=lw, closed=closed)
    return _car_foot(at, deg, L, W)


def _place(cv, lay, plan, area, at, deg, rng, model):
    """A vehicle only where it is free: inside the parking area and over no other vehicle."""
    parts = _vehicle_lines(rng, model)
    foot = _car_foot(at, deg, parts[1], parts[2])
    if not area.contains(foot) or any(foot.buffer(.15).intersects(f) for f in plan.v8_cars):
        return False
    plan.v8_cars.append(draw_vehicle(cv, lay, at, deg, rng, parts=parts))
    return True


def vehicles(cv, plan, rng, st):
    """Parking drawings: cars in angled rows and loose cars, vans, trucks and bikes in the aisles (any angle),
    some close to walls. Drawn over floor only: they never change a label (a vehicle is floor)."""
    zone = getattr(plan, "v8_bays", None)
    if not zone:
        return
    lay, area = layer(cv), unary_union(zone).buffer(-.3)
    plan.v8_cars = getattr(plan, "v8_cars", [])
    x0, y0, x1, y1 = area.bounds
    for _ in range(rng.randint(1, 10)):                        # loose vehicles in the aisles, any angle
        for _try in range(30):
            if _place(cv, lay, plan, area, (rng.uniform(x0, x1), rng.uniform(y0, y1)), rng.uniform(0, 360), rng,
                      rng.choice(["car", "car", "suv", "van", "truck", "bike"])):
                break
    if rng.random() < .5:                                      # an angled row (45 or 60 degrees) along one edge
        poly = rng.choice(zone)
        x0, y0, x1, y1 = poly.bounds
        ang, step = rng.choice([45, 60, 135, 120]), rng.uniform(2.6, 3.4)
        y = rng.choice([y0 + 3.0, y1 - 3.0])
        x = x0 + 2.5
        while x < x1 - 2.5:
            if rng.random() < .9:
                _place(cv, lay, plan, area, (x, y), ang, rng, rng.choice(["car", "car", "suv"]))
            x += step
    if rng.random() < .4:                                      # a row of bikes along a wall
        poly = rng.choice(zone)
        x0, y0, x1, y1 = poly.bounds
        y, x = rng.choice([y0 + 1.3, y1 - 1.3]), x0 + 1.0
        while x < min(x1 - 1.0, x0 + rng.uniform(6, 20)):
            _place(cv, lay, plan, area, (x, y), 90 + rng.uniform(-8, 8), rng, "bike")
            x += rng.uniform(.8, 1.1)
    col = st["ink"] if rng.random() < .5 else pen(rng, st, faint=.3)
    put(cv, lay, col, ~np.isin(cv.mask, (WALL, COLUMN, DOOR, WINDOW)))


def arrow_open(lay, a, b, h, lw=1):
    L = math.hypot(b[0] - a[0], b[1] - a[1]) or 1.0
    ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
    line(lay, [a, b], None, lw)
    line(lay, [(b[0] - ux * h - uy * h * .5, b[1] - uy * h + ux * h * .5), b,
               (b[0] - ux * h + uy * h * .5, b[1] - uy * h - ux * h * .5)], None, lw)


def _ramp_along(cv, lay, mid, w, rng, dash, chevron, curb):
    """A vehicle ramp along the line `mid` (metres), w wide: edges, slope lines / chevrons, centre line, arrow."""
    L = mid.length
    step, skew = rng.uniform(0.8, 2.6), rng.uniform(0.3, 2.2) * rng.choice([-1, 1]) if chevron else 0.0

    def at(s, off):
        s = min(max(s, 0.0), L)
        p, q = mid.interpolate(max(0, s - 0.05)), mid.interpolate(min(L, s + 0.05))
        dx, dy = q.x - p.x, q.y - p.y
        m = math.hypot(dx, dy) or 1.0
        c = mid.interpolate(s)
        return cv.p(c.x - dy / m * off, c.y + dx / m * off)
    ss = np.linspace(0, L, max(3, int(L / 0.8)))
    for off in [w / 2, -w / 2] + ([w / 2 + curb, -w / 2 - curb] if curb else []):
        line(lay, [at(s, off) for s in ss])
    if rng.random() < 0.6:
        line(lay, [at(s, 0) for s in ss], dash)
    for s in np.arange(step, L, step):
        line(lay, [at(s + skew, w / 2), at(s, 0), at(s + skew, -w / 2)], dash)
    if rng.random() < 0.7:
        s = rng.uniform(0.2, 0.7) * L
        arrow_open(lay, at(s, 0), at(s + min(5, L * .25), 0), max(4, 0.8 * cv.ppm))
    if rng.random() < 0.6:
        q = at(L * rng.uniform(0.3, 0.7), w * rng.uniform(-.3, .3))
        rh.text(cv, q[0], q[1], rng.choice(["RAMP UP", "RAMP DN", "RAMP DN 1:8", "UP", "DN", "DRIVEWAY", "SLOPE 1:10"]),
                max(7, 0.8 * cv.ppm), rng.choice([(40, 180, 40), (60, 60, 60), (40, 40, 200)]))


def ramps(cv, plan, rng, st):
    """Vehicle ramps beside the building (following its outline) and, straight or round, on big floors."""
    fp = plan.footprint
    dash = _dash(rng, cv.ppm) if rng.random() < 0.6 else None
    lay = layer(cv)
    w, d = rng.uniform(3.5, 7.0), rng.uniform(0.3, 2.0)
    ring = Polygon(fp.exterior).buffer(d + w / 2, 24).exterior
    both = LineString(list(ring.coords) + list(ring.coords)[1:])
    for _ in range(rng.randint(1, 2)):
        a = rng.uniform(0, 1) * ring.length
        L = min(rng.uniform(15, 70), ring.length * 0.45)
        _ramp_along(cv, lay, substring(both, a, a + L), w, rng, dash, rng.random() < 0.7, rng.choice([0, 0.2, 0.3]))
    out = cv.mask == BG
    if rng.random() < 0.35:      # dotted paving beside it
        band = rh.region(cv.mask.shape, cv.g(Polygon(fp.exterior).buffer(d + w + rng.uniform(2, 6))))
        rh.pattern(cv.img, band & out, "dots", max(4, rng.uniform(.2, .5) * cv.ppm), (150, 150, 150), 1)
    put(cv, lay, pen(rng, st), out)
    lay[:] = 0
    halls = [r for r in plan.rooms if r["kind"] in ("hall", "room", "open") and r["poly"].area > 260]
    if halls and rng.random() < 0.6:
        c = rh.rand_point(rng.choice(halls)["poly"], rng, inset=4)
        if rng.random() < 0.45:   # round ramp
            R = rng.uniform(5, 9)
            a0, a1 = rng.uniform(0, 6.28), rng.uniform(1.5, 5.8)
            mid = LineString([(c.x + R * math.cos(a0 + a1 * t), c.y + R * math.sin(a0 + a1 * t)) for t in np.linspace(0, 1, 50)])
        else:
            L, vert = rng.uniform(10, 24), rng.random() < .5
            mid = LineString([(c.x, c.y), (c.x, c.y + L) if vert else (c.x + L, c.y)])
        _ramp_along(cv, lay, mid, rng.uniform(3, 6), rng, dash, rng.random() < 0.6, 0)
        put(cv, lay, pen(rng, st, .3), cv.mask == FLOOR)


def site_wall(cv, plan, rng, st):
    """Plot boundary: a long thin hatched or double-lined wall with small posts, away from the building."""
    fp = plan.footprint
    hull = fp.convex_hull.simplify(max(3.0, math.sqrt(fp.area) * 0.12))
    if hull.geom_type != "Polygon":
        return
    ring = hull.buffer(rng.uniform(3.0, 11.0), join_style=2, mitre_limit=3).exterior
    pts = [(x + rng.uniform(-1.5, 1.5), y + rng.uniform(-1.5, 1.5)) for x, y in list(ring.coords)[:-1]]
    both = LineString(pts + pts + pts[:1])
    P = both.length / 2
    a = rng.uniform(0, P)
    run = substring(both, a, min(both.length, a + P * rng.uniform(0.3, 0.98)))
    t = max(rng.uniform(0.15, 0.4), 2.0 / cv.ppm)
    out = cv.mask == BG
    band = cv.g(run.buffer(t / 2, cap_style=2, join_style=2))
    col = pen(rng, st, 0.3)
    reg = rh.region(cv.mask.shape, band) & out
    k = rng.random()
    if k < 0.45:
        rh.pattern(cv.img, reg, rng.choice(["diag", "anti"]), max(3, rng.uniform(.06, .2) * cv.ppm), col, 1)
    elif k < 0.55:
        cv.img[reg] = (200, 200, 200)
    lay = layer(cv)
    rh.stroke(lay, band, 255, 1)
    put(cv, lay, col, out)
    if rng.random() < 0.75:      # posts
        lay[:] = 0
        step, s = rng.uniform(2.5, 6), rng.uniform(1.0, 1.7) * t
        for q in np.arange(step / 2, run.length, step):
            c, e = run.interpolate(q), run.interpolate(min(run.length, q + .1))
            sq = affinity.rotate(box(c.x - s / 2, c.y - s / 2, c.x + s / 2, c.y + s / 2),
                                 math.degrees(math.atan2(e.y - c.y, e.x - c.x)))
            rh.stroke(lay, cv.g(sq), 255, 1)
        put(cv, lay, rng.choice([col, BLUE, st["ink"]]), out)


def crosses(cv, plan, rng, st):
    """Shafts, cut-outs and spaces open to the sky: crossed by dashed, dotted, thin or thick diagonals."""
    solid = rng.random() < 0.2
    big = V8["kind"] == "sketch"
    for r in plan.rooms:
        if r["kind"] != "void" or (rng.random() < 0.2 and not big):
            continue
        pr = cv.g(r["poly"])
        reg = rh.region(cv.mask.shape, pr) & (cv.mask == VOID)
        cv.img[reg] = (235, 232, 230) if st["mode"] == "white" and rng.random() < 0.2 else st["bg"]
        lay = layer(cv)
        b = pr.bounds
        dash = None if solid else _dash(rng, cv.ppm)
        lw = max(1, int(rng.uniform(.15, .45) * cv.ppm)) if big else width(rng, cv.ppm)
        if big and dash:
            dash = (max(1.0, lw * rng.uniform(.6, 3)), lw * rng.uniform(1.3, 3) + 1)
        i = rng.uniform(0, 0.08) * (b[2] - b[0])
        line(lay, [(b[0] + i, b[1] + i), (b[2] - i, b[3] - i)], dash, lw)
        if rng.random() < 0.85:
            line(lay, [(b[0] + i, b[3] - i), (b[2] - i, b[1] + i)], dash, lw)
        put(cv, lay, pen(rng, st, .4), reg)
        if rng.random() < 0.7 and not big:
            q = r["poly"].centroid
            x, y = cv.p(q.x, q.y)
            rh.text(cv, x, y, rng.choice(["Open To SKY", "OTS", "HVAC CUTOUT", "ELV CUTOUT", "ELE SHAFT", "SHAFT", "VOID", "DUCT"]),
                    min(max(7, 0.5 * cv.ppm), 60), rng.choice([st["ink"], (40, 200, 40)]))
    # tall lobbies: a big light dashed cross over ordinary floor
    halls = [r for r in plan.rooms if r["kind"] in ("hall", "room", "open", "corridor") and r["poly"].area > 60]
    if halls and rng.random() < 0.25 and not big:
        r = rng.choice(halls)
        lay, b, d = layer(cv), cv.g(r["poly"]).bounds, _dash(rng, cv.ppm)
        line(lay, [(b[0], b[1]), (b[2], b[3])], d)
        line(lay, [(b[0], b[3]), (b[2], b[1])], d)
        put(cv, lay, pen(rng, st, .8), rh.region(cv.mask.shape, cv.g(r["poly"])) & (cv.mask == FLOOR))
        q = cv.p(r["poly"].centroid.x, r["poly"].centroid.y)
        rh.text(cv, q[0], q[1], rng.choice(["TRIPLE HEIGHT LOBBY", "DOUBLE HEIGHT", "ENTRANCE LOBBY"]),
                max(7, .8 * cv.ppm), (40, 190, 40))


def block_arrow(img, x, y, L, w, ang, col):
    p = [(-L / 2, -w / 2), (L * .1, -w / 2), (L * .1, -w), (L / 2, 0), (L * .1, w), (L * .1, w / 2), (-L / 2, w / 2)]
    c, s = math.cos(ang), math.sin(ang)
    cv2.fillPoly(img, [rh._ipts([(x + a * c - b * s, y + a * s + b * c) for a, b in p])], col, cv2.LINE_AA, 4)


def arrows(cv, plan, rng, st):
    """Way arrows: filled block arrows or line arrows at doors, on walls and in the middle of rooms."""
    col = rng.choice([(210, 150, 60), BLUE, RED, GREEN, (90, 90, 90), (190, 130, 90)])
    L = max(7.0, rng.uniform(1.0, 3.2) * cv.ppm)
    style = rng.choice(["block", "block", "line", "tri"])
    for _ in range(rng.randint(2, 14)):
        ang = rng.choice([0, .5, 1, 1.5]) * math.pi
        if plan.doors and rng.random() < 0.6:
            d = rng.choice(plan.doors)["line"]
            c, a, b = d.centroid, d.coords[0], d.coords[-1]
            ang = math.atan2(b[1] - a[1], b[0] - a[0]) + rng.choice([.5, -.5]) * math.pi
        else:
            c = rh.rand_point(plan.footprint, rng)
        x, y = cv.p(c.x, c.y)
        if style == "block":
            block_arrow(cv.img, x, y, L, L * rng.uniform(.22, .4), ang, col)
        elif style == "tri":
            block_arrow(cv.img, x, y, L * .6, L * .3, ang, col)
        else:
            lay = layer(cv)
            u = (math.cos(ang) * L / 2, math.sin(ang) * L / 2)
            arrow_open(lay, (x - u[0], y - u[1]), (x + u[0], y + u[1]), L * .25, max(1, int(L * .06)))
            put(cv, lay, col)


def dim_line(cv, a, b, txt, col, size, style, rng):
    """One printed length: a line with ticks or arrow heads and its number."""
    L = math.hypot(b[0] - a[0], b[1] - a[1])
    if L < 6:
        return
    ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
    im, h = cv.img, max(3.0, size * .45)
    lw = 1 if style == "tick" else max(1, int(size * .12))
    cv2.line(im, (int(a[0]), int(a[1])), (int(b[0]), int(b[1])), col, lw, cv2.LINE_AA)
    for (x, y), s in ((a, 1), (b, -1)):
        if style == "tick":
            cv2.line(im, (int(x - h), int(y + h)), (int(x + h), int(y - h)), col, max(1, int(size * .1)), cv2.LINE_AA)
        else:
            cv2.fillPoly(im, [rh._ipts([(x, y), (x + s * ux * 2 * h - uy * h * .8, y + s * uy * 2 * h + ux * h * .8),
                                       (x + s * ux * 2 * h + uy * h * .8, y + s * uy * 2 * h - ux * h * .8)])], col, cv2.LINE_AA, 4)
    ang = (-math.degrees(math.atan2(uy, ux)) + 90) % 180 - 90
    gap = style != "tick" and rng.random() < .6
    off = 0 if gap else size * .75
    flat = style != "tick" and rng.random() < .7
    rh.text(cv, (a[0] + b[0]) / 2 + uy * off, (a[1] + b[1]) / 2 - ux * off, txt, size, col, angle=0 if flat else ang,
            box_col=(255, 255, 255) if gap or flat else None)


def dims(cv, plan, rng, st):
    """Dimension chains inside and beside the building, also along slanted facades."""
    fp, col = plan.footprint, rng.choice([RED, RED, st["ink"], GREEN, (130, 130, 130)])
    size = min(max(7.0, rng.uniform(.3, .6) * cv.ppm), 40)
    x0, y0, x1, y1 = fp.bounds
    for _ in range(rng.randint(1, 4)):
        hor = rng.random() < .5
        s, hi = (x0, x1) if hor else (y0, y1)
        at = rng.uniform(y0 - 3, y1 + 3) if hor else rng.uniform(x0 - 3, x1 + 3)
        while s < hi - 1:
            e = min(hi, s + rng.uniform(1.2, 9))
            if rng.random() < .85:
                a, b = (cv.p(s, at), cv.p(e, at)) if hor else (cv.p(at, s), cv.p(at, e))
                dim_line(cv, a, b, f"{(e - s) * 1000:.0f}", col, size, "tick", rng)
            s = e
    c = list(Polygon(fp.exterior).buffer(rng.uniform(1.5, 5), join_style=2).exterior.coords)
    for a, b in zip(c, c[1:]):
        L = math.hypot(b[0] - a[0], b[1] - a[1])
        if L > 4 and rng.random() < .3:
            dim_line(cv, cv.p(*a), cv.p(*b), f"{L * 1000:.0f}", col, size, "tick", rng)


def gridlines(cv, plan, rng, st):
    """Grid centre-lines through everything, some at an angle, dash-dot or solid."""
    xs, ys, _ = plan.grid
    lay = layer(cv)
    H, W = cv.mask.shape
    dash = _dash(rng, cv.ppm) if rng.random() < .8 else None
    for x in xs:
        line(lay, [(cv.p(x, 0)[0], 0), (cv.p(x, 0)[0], H)], dash)
    for y in ys:
        line(lay, [(0, cv.p(0, y)[1]), (W, cv.p(0, y)[1])], dash)
    if rng.random() < .4:
        t = math.tan(math.radians(rng.uniform(-25, 25)))
        for _ in range(rng.randint(1, 4)):
            y = rng.uniform(0, H)
            line(lay, [(0, y), (W, y + W * t)], dash)
    put(cv, lay, pen(rng, st, .75), cv.mask != WALL)


# ------------------------------------------------------------------ walls
def _wall_lines(plan):
    """Every wall centre-line in pieces between junctions (metres)."""
    return rh.lines_of(unary_union([plan.footprint.exterior] + [LineString(h.coords) for h in plan.footprint.interiors]
                                   + [r["poly"].exterior for r in plan.rooms]))


def rf_walls(cv, wc, rng, st, plan):
    """Walls redrawn by hand in an RF tool: thick green / red dashed / yellow / cyan dashed over a faint
    drawing; the outer line often one thin black stroke. The label is the wall band, also in the dash gaps."""
    img, ppm = cv.img, cv.ppm
    shape = img.shape[:2]
    img[rh.region(shape, wc)] = st["bg"]
    lw = max(2, int(round(plan.t_int * ppm)))
    near = rh.region(shape, wc.buffer(max(1.0, lw * .6), join_style=2))
    mats = [(GREEN, None), (GREEN, None), (RED, "d"), (YELLOW, None), (CYAN, "d"), ((20, 20, 20), "thin"), (BLUE, None),
            ((0, 140, 255), "d")]
    main = rng.choice([(GREEN, None), (GREEN, None), (RED, None), (BLUE, None), (CYAN, None), (YELLOW, None)])
    ext_thin = rng.random() < .55
    on, off = rng.uniform(1.8, 4) * lw, rng.uniform(.7, 1.4) * lw
    ext = plan.footprint.exterior.buffer(.05)
    lays = {}
    for l in _wall_lines(plan):
        if ext_thin and ext.contains(l.interpolate(.5, normalized=True)) and rng.random() < .93:
            key = ((15, 15, 15), "thin")
        else:
            key = main if rng.random() < .7 else rng.choice(mats)
        lay = lays.setdefault(key, layer(cv))
        w = lw if key[1] != "thin" else 1 if lw < 5 else 2
        for q in rh.lines_of(cv.g(l)):
            line(lay, q.coords, (on, off) if key[1] == "d" else None, w)
    for (col, _how), lay in lays.items():
        put(cv, lay, col, near)


def louvres(cv, wc, plan, rng, st):
    """Stretches of the outer wall drawn as separate small hatched blocks between two thin lines."""
    ring, t = plan.footprint.exterior, plan.t_ext
    if t * cv.ppm < 3:
        return
    shape = cv.img.shape[:2]
    both = LineString(list(ring.coords) + list(ring.coords)[1:])
    out, colr = layer(cv), rng.choice([st["ink"], (60, 60, 170), (90, 90, 90), (40, 70, 150)])
    pitch, fill = rng.uniform(.35, 1.0), rng.uniform(.4, .8)
    for _ in range(rng.randint(1, 4)):
        a = rng.uniform(0, ring.length)
        seg = substring(both, a, a + min(rng.uniform(6, 45), ring.length * .4))
        band = cv.g(seg.buffer(t / 2, cap_style=2, join_style=2)).intersection(wc)
        cv.img[rh.region(shape, band)] = st["bg"]
        blocks = [substring(seg, s, s + pitch * fill * rng.uniform(.85, 1.1)).buffer(t * rng.uniform(.36, .46), cap_style=2)
                  for s in np.arange(0, seg.length - pitch * fill, pitch)]
        B = cv.g(unary_union(blocks)).intersection(wc)
        breg = rh.region(shape, B)
        if rng.random() < .7:
            rh.pattern(cv.img, breg, "diag", max(3, .07 * cv.ppm), (130, 130, 130), 1)
        elif rng.random() < .5:
            cv.img[breg] = (170, 170, 170)
        rh.stroke(out, B, 255, 1)
        if rng.random() < .6:    # its faces, or one line through it, go on as a thin line
            rh.stroke(out, band.boundary if rng.random() < .5 else cv.g(seg), 255, 1)
    put(cv, out, colr, rh.region(shape, wc.buffer(1)))


def colour_walls(cv, wc, plan, rng, st):
    """Walls of some rooms in another CAD layer colour."""
    lay = layer(cv)
    for r in plan.rooms:
        if rng.random() < .3:
            rh.stroke(lay, wc.intersection(cv.g(r["poly"].buffer(plan.t_int))), 255, 1)
    put(cv, lay, rng.choice(CAD), rh.region(cv.img.shape[:2], wc.buffer(1)))


# ------------------------------------------------------------------ hooks into render_hard / render_complex
_walls0, _style0, _sheet0, _item0 = rh.draw_walls, rh.sheet_style, rh.draw_sheet, rh.draw_item
_labels0, _open0, _dstyle0, _fp0 = rh.draw_labels, rh.place_openings, rh.door_style, rc.make_footprint
_dims0, _arrows0, _grid0, _site0 = rh.draw_dimensions, rh.draw_arrows, rh.draw_grid_lines, rh.draw_site


def _walls(cv, wc, fp, rng, st, lw, plan):
    if V8 is None:
        return _walls0(cv, wc, fp, rng, st, lw, plan)
    if st["walls"] == "rf_colour":
        return rf_walls(cv, wc, rng, st, plan)
    _walls0(cv, wc, fp, rng, st, lw, plan)
    if V8["kind"] in ("podium", "zoom"):
        if st["walls"] in ("hairline", "outline", "outline_hatch", "poche") and rng.random() < .4:
            colour_walls(cv, wc, plan, rng, st)
        if rng.random() < .45:
            louvres(cv, wc, plan, rng, st)


def _style(rng, theme, diff):
    st = _style0(rng, theme, diff)
    if V8 is None:
        return st
    if V8["kind"] == "rf":
        bg = rng.choice([(253, 244, 236), (253, 244, 236), (255, 255, 255), (244, 250, 246), (240, 240, 240), (225, 240, 250)])
        g = rng.randint(165, 225)
        st.update(mode="white", bg=bg, ink=(g, g, g), faint=(g, g, g), walls="rf_colour", wall_col=(20, 20, 20),
                  fills=False, light_text=True)
    elif V8["kind"] == "sketch":
        c = rng.choice([(20, 20, 20), (90, 90, 90), (150, 130, 110), (140, 120, 95), (120, 90, 40), (60, 60, 60)])
        st.update(mode="white", bg=(255, 255, 255), ink=c, faint=(190, 190, 190),
                  walls=rng.choice(["thin", "thin", "solid", "outline"]), fills=rng.random() < .2, lw=rng.choice([1, 1, 2]))
    elif st["walls"] == "hairline" and rng.random() < .35:
        st["walls"] = rng.choice(["outline_hatch", "poche", "outline", "solid"])
    return st


def _column(cv, g, rng, st):
    gp = cv.g(g)
    s = V8.setdefault("col", rng.choice(["grey", "green", "hatch", "ink"]))
    rh.fill_geom(cv.img, gp, {"grey": (185, 185, 185), "green": (190, 190, 190), "hatch": st["bg"], "ink": st["ink"]}[s])
    if s == "hatch":
        rh.pattern(cv.img, rh.region(cv.mask.shape, gp), "diag", 4, st["ink"], 1)
    rh.stroke(cv.img, gp, {"grey": BLUE, "green": GREEN}.get(s, st["ink"]), 1 if s != "green" else max(1, int(.12 * cv.ppm)))


def _stairs(cv, lab, g, info, rng, st):
    """Stairs in every pen and tread size, with or without outline, landing, cut line, UP / DN."""
    gp = cv.g(g)
    rh.fill_geom(lab, gp, STAIRS)
    x0, y0, x1, y1 = gp.bounds
    sketch, step = V8["kind"] == "sketch", max(2.2, rng.uniform(.25, .34) * cv.ppm)
    lay, lw = layer(cv), 1
    if sketch:
        step = max(2.6, rng.uniform(.3, .8) * cv.ppm)
        lw = max(1, int(step * rng.uniform(.15, .45)))
    L = (y1 - y0) if info["vertical"] else (x1 - x0)

    def T(s, t):
        return (x0 + (x1 - x0) * t, y0 + s) if info["vertical"] else (x0 + s, y0 + (y1 - y0) * t)
    land, well = rng.choice([0, 0, min(L * .25, 1.2 * cv.ppm)]), rng.choice([0, .04, .08])
    for t0, t1, cut in ((0, .5 - well, 1), (.5 + well, 1, rng.uniform(.5, 1) if sketch else 1)):
        for s in np.arange(land + step, L * cut, step):
            line(lay, [T(s, t0), T(s, t1)], None, lw)
    if not sketch:
        line(lay, [T(land, .5 - well), T(L, .5 - well)])
        line(lay, [T(land, .5 + well), T(L, .5 + well)])
        if rng.random() < .7:
            line(lay, [T(0, 0), T(L, 0), T(L, 1), T(0, 1)], closed=True)
        if rng.random() < .6:
            m = L * rng.uniform(.3, .7)
            line(lay, [T(m, 0), T(m + step, .2), T(m - step, .28), T(m + step, .48)])
        if rng.random() < .6:
            arrow_open(lay, T(land + step, .25), T(L - step, .25), max(3, .3 * cv.ppm))
    put(cv, lay, V8.setdefault("stair", rng.choice([st["ink"], st["ink"], RED, GREEN, (150, 150, 150)])))
    if rng.random() < .6:
        for s, t in (("UP", .25), ("DN", .75)):
            q = T(L * .85, t)
            rh.text(cv, q[0], q[1], s, max(6.5, min(.35 * cv.ppm, 40)), rng.choice([GREEN, st["ink"]]))


def _item(cv, lab, kind, g, info, rng, st, lw):
    if V8 is None:
        return _item0(cv, lab, kind, g, info, rng, st, lw)
    if kind == "column" and rng.random() < .75:
        return _column(cv, g, rng, st)
    if kind == "stairs":
        return _stairs(cv, lab, g, info, rng, st)
    if kind == "lift":
        b, lay = cv.g(g).bounds, layer(cv)
        rh.stroke(lay, cv.g(g), 255, 1)
        d = V8.setdefault("lift", _dash(rng, cv.ppm) if rng.random() < .6 else None)
        if V8["kind"] != "sketch":
            line(lay, [(b[0], b[1]), (b[2], b[3])], d)
            line(lay, [(b[0], b[3]), (b[2], b[1])], d)
        return put(cv, lay, st["ink"])
    return _item0(cv, lab, kind, g, info, rng, st, lw)


def _labels(cv, plan, rng, st, theme):
    if V8 is None or V8["kind"] != "sketch":
        return _labels0(cv, plan, rng, st, theme)
    base, col = rng.uniform(.9, 2.2), rng.choice([st["ink"], (150, 130, 110), (90, 90, 90), (40, 40, 40)])
    for r in plan.rooms:
        if not r["name"] or rng.random() < .08:
            continue
        b, c = r["poly"].bounds, r["poly"].representative_point()
        w, h, words = b[2] - b[0], b[3] - b[1], r["name"].split()
        rows = [r["name"]]
        if len(words) > 1 and rng.random() < .5:
            rows = [" ".join(words[:len(words) // 2]), " ".join(words[len(words) // 2:])]
        n, turn = max(map(len, rows)), h > 2.2 * w
        size = min(base, (h if turn else w) / (n * .55), (w if turn else h) * .45) * cv.ppm
        x, y = cv.p(c.x, c.y)
        for k, t in enumerate(rows):
            o = (k - (len(rows) - 1) / 2) * size * 1.15
            rh.text(cv, x + (o if turn else 0), y + (0 if turn else o), t, max(size, 7), col, angle=90 if turn else 0,
                    box_col=(0, 255, 255) if rng.random() < .04 else None)


def _openings(plan, rng, diff, th):
    _open0(plan, rng, diff, th)
    if V8 is not None and V8["kind"] == "sketch":     # hand sketches leave out many doors: the wall runs on
        plan.doors = [d for d in plan.doors if rng.random() < V8["doors"]] or plan.doors[:1]
        if rng.random() < .8:
            plan.windows = []


def _door_style(rng, th, ka, kb, diff):
    if V8 is not None and V8["kind"] == "sketch" and rng.random() < V8["gaps"]:
        return "gap"
    return _dstyle0(rng, th, ka, kb, diff)


def _podium_outline(rng):
    """Podium slab: slanted long side, one round end, square core end."""
    W, D = rng.uniform(55, 95), rng.uniform(24, 48)
    a, c = rng.uniform(0, .35) * D, rng.uniform(0, .18) * W
    p = Polygon([(c, 0), (W, a), (W, D), (0, D)]) if rng.random() < .5 else \
        Polygon([(c, 0), (W * .7, a), (W * .7, a + D * .1), (W, a + D * .1), (W, D), (0, D)])
    r = rng.uniform(.08, .3) * D
    cut = W * rng.uniform(.25, .7)
    fp = p.buffer(-r).buffer(r, 24).intersection(box(-1, -1, cut, D + 1)).union(p.intersection(box(cut, -1, W + 1, D + 1)))
    fp = max(rh.parts(fp.buffer(.05).buffer(-.05)), key=lambda q: q.area)
    return affinity.scale(fp, rng.choice([-1, 1]), rng.choice([-1, 1]))


def _footprint(rng, typ):
    if V8 is None:
        return _fp0(rng, typ)
    fp = _podium_outline(rng) if typ == "c_parking" and rng.random() < .55 else _fp0(rng, typ)
    f = V8.get("scale", 1.0)
    fp = affinity.scale(fp, f, f, origin=(0, 0))
    x0, y0, _, _ = fp.bounds
    return affinity.translate(fp, -x0, -y0)


def _sheet(cv, plan, rng, st, diff):
    if V8 is None:
        return _sheet0(cv, plan, rng, st, diff)
    k = V8["kind"]
    if k == "sketch":
        crosses(cv, plan, rng, st)
        if rng.random() < .85:
            arrows(cv, plan, rng, st)
        if rng.random() < .4:     # a dotted zone box
            r = rng.choice(plan.rooms)["poly"].bounds
            lay = layer(cv)
            line(lay, [cv.p(*q) for q in ((r[0] - 2, r[1] + 1), (r[2] - 1, r[1] + 1), (r[2] - 1, r[3] - 1), (r[0] - 2, r[3] - 1))],
                 (3, 4), max(1, int(.15 * cv.ppm)), closed=True)
            put(cv, lay, rng.choice([CYAN, (200, 170, 60), RED]))
        return
    if rng.random() < .35:
        _sheet0(cv, plan, rng, st, diff)
    elif rng.random() < .75:
        rc.draw_grid(cv, plan, rng, st)
    for share, draw in ((.35, gridlines), (1, crosses), (.55, ramps), (.55, site_wall), (.75, beams), (1, bays), (.6, dims),
                        (.3, arrows)):
        if rng.random() < share:
            draw(cv, plan, rng, st)
    if V8.get("cars"):
        vehicles(cv, plan, rng, st)
    if k == "rf" and rng.random() < .3:
        plan.v7["das_antennas"] = rc.draw_das(cv, plan, rng, st)


def _not_on_sketch(orig, share=0.0):
    """The layer is left out of sketches (or kept in `share` of them)."""
    def f(*a):
        if V8 is None or V8["kind"] != "sketch" or next(x for x in a if hasattr(x, "random")).random() < share:
            return orig(*a)
    return f


def _texts(cv, rng):
    """render_hard cuts the lower part off turned text; here it is whole."""
    if V8 is not None:
        turned = [t for t in cv.texts if t[5]]
        cv.texts = [t for t in cv.texts if not t[5]]
        if turned:
            pil = Image.fromarray(cv.img[:, :, ::-1].copy())
            for (x, y, s, size, col, angle, _a, box_col, fontp) in turned:
                f = rh.font(fontp or rng.choice(rh.rp.FONTS), size)
                b = f.getbbox(s)
                tmp = Image.new("RGBA", (int(b[2] - b[0]) + 6, int(b[3] - b[1]) + 6),
                                (255, 255, 255, 0) if box_col is None else tuple(int(c) for c in box_col[::-1]) + (255,))
                ImageDraw.Draw(tmp).text((3 - b[0], 3 - b[1]), s, fill=(int(col[2]), int(col[1]), int(col[0]), 255), font=f)
                tmp = tmp.rotate(angle, expand=True, resample=Image.BICUBIC)
                pil.paste(tmp, (int(x - tmp.width / 2), int(y - tmp.height / 2)), tmp)
            cv.img = np.asarray(pil)[:, :, ::-1].copy()
    _texts0(cv, rng)


def _layout(fp, rng, typ, diff):
    """Parking floor: one or two big open halls and a core of stairs, lifts and plant rooms at one end or in a
    corner (run 7's version always ran a corridor of small rooms through the middle)."""
    if V8 is None or typ != "c_parking" or rng.random() < .25:
        return _layout0(fp, rng, typ, diff)
    x0, y0, x1, y1 = fp.bounds
    W, D = x1 - x0, y1 - y0
    w, d = W * rng.uniform(.15, .38), D * (1.1 if rng.random() < .5 else rng.uniform(.35, .75))
    cx, cy = rng.choice([x0 - 1, x1 + 1 - w]), rng.choice([y0 - 1, y1 + 1 - d])
    core = box(cx, cy, cx + w, cy + d)
    out = []
    for p in rh.parts(rc._clean(fp.intersection(core))):
        if p.area > 8:
            out += [(q, k) for q, k in rh.bsp(p, rng, (8, 70), .35)]
    for p in rh.parts(rc._clean(fp.difference(core))):
        if p.area > 700 and rng.random() < .35:
            out += [(q, "hall") for q, _k in rh.bsp(p, rng, (450, 1500), 0)]
        elif p.area > 5:
            out.append((p, "hall"))
    return out if len(out) > 3 else _layout0(fp, rng, typ, diff)


rh.draw_walls, rh.sheet_style, rh.draw_sheet, rh.draw_item = _walls, _style, _sheet, _item
rh.draw_labels, rh.place_openings, rh.door_style, rc.make_footprint = _labels, _openings, _door_style, _footprint
_texts0, _layout0 = rh.render_texts, rc.layout_plant
rh.render_texts, rc.layout_plant = _texts, _layout
rh.draw_clutter = _not_on_sketch(rh.draw_clutter, .15)
rh.draw_zones = _not_on_sketch(rh.draw_zones, .15)
rh.add_partials = _not_on_sketch(rh.add_partials, .3)
rh.draw_dimensions, rh.draw_arrows, rh.draw_grid_lines, rh.draw_site = map(_not_on_sketch, (_dims0, _arrows0, _grid0, _site0))


# ------------------------------------------------------------------ buildings
SKETCH = ["Theater (Seating area)", "Back Stage", "Makeup-Room", "VIP Room", "Admin Office", "Restaurant", "Bank", "Cabin",
          "Exhibition Hall", "Hall-1", "Hall-2", "Lobby", "L. Toilet", "G. Toilet", "Toilet", "Store", "Office", "Shop 12",
          "Mini Theater Building", "Reception", "Pantry", "Meeting Room", "Server Room", "Kitchen", "Gym", "Class Room", "Parking"]


def _plan_complex(rng, typ, diff):
    plan = rc.build(rng, typ, diff)
    if rng.random() < .5:      # real columns are often oblong
        f = rng.uniform(1.3, 2.4)
        plan.items = [(k, affinity.scale(g, 1.0, f) if k == "column" else g, i) for k, g, i in plan.items]
    if typ == "c_parking" or rng.random() < .1:
        zone = [r["poly"] for r in plan.rooms if r["kind"] in ("hall", "room", "open") and r["poly"].area > 150 and rng.random() < .8]
        if zone:
            z = unary_union(zone)
            plan.items = [i for i in plan.items if i[0] in ("column", "stairs", "lift", "spiral") or not i[1].intersects(z)]
            plan.v8_bays = zone if rng.random() < .7 or (V8 or {}).get("cars") else zone[:1]     # the rest: only columns and beams
    return plan


def _plan_sketch(rng, diff):
    plan = rh.build_plan(rng, "schematic", diff)
    big = sorted([r for r in plan.rooms if r["kind"] == "room"], key=lambda r: -r["poly"].area)
    for r in plan.rooms:
        if r["kind"] in ("room", "auditorium"):
            r["name"] = rng.choice(SKETCH)
    if len(big) > 3 and rng.random() < .55:
        r = rng.choice(big[:4])
        r.update(kind="void", name=rng.choice(["Open To SKY", "Open To SKY", "OTS", "Atrium"]))
        plan.items = [i for i in plan.items if not i[1].intersects(r["poly"].buffer(-.3))]
    return plan


def _draw(rng, np_rng, theme, plan, diff, ppm=None):
    plan.ppm_override = ppm
    out = rh.draw_plan(plan, rng, np_rng, theme, diff)
    out[3]["building"] = theme
    return out


# ------------------------------------------------------------------ page around the drawing
def logo(img, x, y, s, rng):
    c1, c2 = rng.choice(CAD + [(90, 130, 60)]), rng.choice([(120, 160, 60), (60, 60, 60), RED, BLUE])
    k = rng.random()
    if k < .35:
        cv2.rectangle(img, (int(x), int(y)), (int(x + s), int(y + s)), c1, -1)
        cv2.fillPoly(img, [np.int32([(x + rng.uniform(.1, .9) * s, y + rng.uniform(.1, .9) * s) for _ in range(6)])], (255, 255, 255), cv2.LINE_AA)
    elif k < .7:
        cv2.ellipse(img, (int(x + s / 2), int(y + s / 2)), (int(s / 2), int(s / 2.6)), 0, 30, 300, c1, max(2, int(s * .16)), cv2.LINE_AA)
        cv2.ellipse(img, (int(x + s / 2), int(y + s / 2)), (int(s / 4), int(s / 4)), 0, 180, 420, c2, max(2, int(s * .12)), cv2.LINE_AA)
    else:
        for i in range(3):
            block_arrow(img, x + s * (.3 + .25 * i), y + s / 2, s * .6, s * .2, -.8, c1 if i % 2 else c2)
    cv = rc._canvas(img)
    rh.text(cv, x + s * 1.2, y + s * .4, rng.choice(["TOWERS", "CELLNET", "INFRA", "ARCADE", "METRO", "STUDIO 9", "URBAN"]),
            s * .5, c2, anchor="lm", bold=True)
    rh.text(cv, x + s * 1.2, y + s * .85, rng.choice(["ENGINEERS", "PROJECTS", "ARCHITECTS", "NETWORKS"]), s * .25, c2, anchor="lm")
    rh.render_texts(cv, rng)
    return cv.img


def callouts(img, mask, rng):
    """Label boxes (BTS / SHAFT LOCATION ...) with a leader to a spot in the building."""
    H, W = mask.shape
    inside = np.argwhere(mask == FLOOR)
    if not len(inside):
        return img
    cv = rc._canvas(img)
    cv.mask = mask
    hard, ink = (WALL, DOOR, WINDOW, COLUMN), (0, 0, 0)
    for _ in range(rng.randint(1, 5)):
        ty, tx = map(int, inside[rng.randrange(len(inside))])
        size = max(8.0, min(rng.uniform(.012, .022) * W, 34))
        s = rng.choice(["BTS Location", "SHAFT LOCATION", "ENTRY", "RISER", "ODU", "IDF ROOM", "EXIT", "DAS ROOM", "NEW PARTITION", "LMR"])
        bw, bh = size * (len(s) * .62 + 1.2), size * 1.7
        for _t in range(30):
            x, y = rng.uniform(2, max(3, W - bw - 2)), rng.uniform(2, max(3, H - bh - 2))
            if not np.isin(mask[int(y):int(y + bh), int(x):int(x + bw)], hard).any():
                break
        else:
            continue
        col = rng.choice([(0, 0, 255), (0, 255, 255), (0, 255, 0), (255, 255, 255), (0, 165, 255), (255, 200, 120)])
        a, b = (x + bw / 2, y + (bh if ty > y else 0)), (tx, ty)
        lay = np.zeros(mask.shape, np.uint8)
        line(lay, [a, b] if rng.random() < .5 else [a, (a[0], b[1]), b], rng.choice([None, (size * .4, size * .25)]),
             max(1, int(size * .12)))
        put(cv, lay, ink if rng.random() < .7 else col)
        for (px, py), (qx, qy) in ((b, a),) + (((a, b),) if rng.random() < .4 else ()):
            block_arrow(cv.img, px, py, size * .6, size * .28, math.atan2(py - qy, px - qx), ink)
        cv2.rectangle(cv.img, (int(x), int(y)), (int(x + bw), int(y + bh)), col, -1)
        cv2.rectangle(cv.img, (int(x), int(y)), (int(x + bw), int(y + bh)), ink, 1)
        rh.text(cv, x + bw / 2, y + bh / 2, s, size, ink, bold=True)
        r = int(size * .7)       # the marked item itself: a small coloured box with a round symbol
        spot = np.s_[max(0, ty - r):ty + r + 1, max(0, tx - r):tx + r + 1]
        if rng.random() < .5 and r > 5 and not np.isin(mask[spot], hard).any():
            cv2.rectangle(cv.img, (tx - r, ty - r), (tx + r, ty + r), col, -1)
            cv2.rectangle(cv.img, (tx - r, ty - r), (tx + r, ty + r), ink, 1)
            cv2.circle(cv.img, (tx, ty), max(2, r // 2), ink, -1, cv2.LINE_AA)
            mask[spot] = rh.RF_DEVICE
    rh.render_texts(cv, rng)
    return cv.img


def outside_sizes(cv, mask, ppm, rng):
    """The few printed lengths of a simple plan, outside the building: "30 M", "52 M" with arrows."""
    ys, xs = np.nonzero(mask)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    col, size = rng.choice([RED, RED, (60, 60, 60), BLUE, (90, 90, 230)]), max(8, rng.uniform(.016, .03) * mask.shape[1])
    style, unit = rng.choice(["arrow", "arrow", "tick"]), rng.choice([" M", "M", " m", " Mtr", "'-0\""])
    for hor in (True, False):
        if rng.random() < .12:
            continue
        lo, hi = (x0, x1) if hor else (y0, y1)
        cuts = sorted([lo, hi] + [rng.uniform(lo, hi) for _ in range(rng.randint(0, 2))])
        at = (y0 - size * 1.6 if rng.random() < .75 else y1 + size * 1.6) if hor else (x1 + size * 2 if rng.random() < .5 else x0 - size * 2)
        for a, b in zip(cuts, cuts[1:]):
            if b - a > 5 * size:
                p, q = ((a + 4, at), (b - 4, at)) if hor else ((at, a + 4), (at, b - 4))
                dim_line(cv, p, q, f"{(b - a) / ppm * (3.28 if unit[0] == chr(39) else 1):.0f}{unit}", col, size, style, rng)


def page(img, mask, lines, meta, gt, rng, kind):
    """Empty margins, frame, title box, logos, title block, call-outs, printed lengths: all background."""
    H, W = mask.shape
    bg = tuple(int(v) for v in img[1, 1]) if kind != "rf" else (255, 255, 255)
    most = .1 if rng.random() < .6 else .35
    pads = [int(rng.uniform(.02, most) * max(W, H)) for _ in range(4)]
    if kind == "sketch":
        pads[1] = max(pads[1], int(rng.uniform(.08, .14) * max(W, H)))
    img, mask, lines, gt = rc._pad(img, mask, lines, gt, *pads, bg)
    H, W = mask.shape
    ink = (225, 225, 225) if sum(bg) < 380 else rng.choice([(20, 20, 20), (120, 120, 120), (60, 60, 60)])
    cv = rc._canvas(img)
    if kind == "sketch" or rng.random() < .15:
        outside_sizes(cv, mask, meta["px_per_m"], rng)
    top = int(np.nonzero(mask.any(1))[0][0])
    if rng.random() < .7:
        m = max(2, int(rng.uniform(.004, .015) * W))
        cv2.rectangle(cv.img, (m, m), (W - m, H - m), ink, rng.choice([1, 2, 3]))
        if rng.random() < .3:
            cv2.rectangle(cv.img, (2 * m, 2 * m), (W - 2 * m, H - 2 * m), ink, 1)
    s = min(top * .3, .035 * W)
    if s > 9 and rng.random() < (.9 if kind == "sketch" else .4):
        t = rng.choice(["Ground Floor", "1st Floor", "2nd Floor", "BASEMENT-1", "TERRACE PLAN", "PODIUM-2", "FLOOR PLAN"])
        cx, bw, y = W * rng.uniform(.4, .6), s * rng.uniform(6, 20), top * .3
        if rng.random() < .7:
            cv2.rectangle(cv.img, (int(cx - bw / 2), int(y - s * .8)), (int(cx + bw / 2), int(y + s * .8)), rng.choice([RED, ink]), 1)
        rh.text(cv, cx, y, t, s, rng.choice([RED, ink]), bold=True)
    rh.render_texts(cv, rng)
    img = cv.img
    if s > 9:
        for x in (W * .02, W * rng.uniform(.8, .9)):
            if rng.random() < (.7 if kind == "sketch" else .3):
                img = logo(img, x, top * .1, s * 1.4, rng)
    if rng.random() < (.65 if kind == "rf" else .3):
        img = callouts(img, mask, rng)
    if kind == "podium" and rng.random() < .35:
        tw = int(W * rng.uniform(.15, .22))
        img, mask, lines, gt = rc._pad(img, mask, lines, gt, 0, 0, tw + 12, 0, bg)
        img = rc.title_strip(img, mask, W + 4, 6, tw, H - 12, rng, meta["building"], ink)
    return img, mask, lines, meta, gt


def crop(img, mask, lines, meta, gt, rng):
    """The window the importer sends to the model (1,536 px tile), somewhere in the building."""
    H, W = mask.shape
    tw, th = min(W, rng.randint(1400, 1900)), min(H, rng.randint(1100, 1600))
    inside = np.argwhere(mask[::8, ::8] != BG) * 8
    for _ in range(40):
        cy, cx = inside[rng.randrange(len(inside))]
        x0, y0 = int(min(max(cx - tw // 2, 0), W - tw)), int(min(max(cy - th // 2, 0), H - th))
        sub = mask[y0:y0 + th, x0:x0 + tw]
        if (sub == WALL).mean() > .006 and (sub == DOOR).any():
            break
    s = np.s_[y0:y0 + th, x0:x0 + tw]
    meta["crop"] = [x0, y0, tw, th]
    return img[s].copy(), mask[s].copy(), lines[s].copy(), meta, rc.gt_affine(gt, 1.0, -x0, -y0)


# ------------------------------------------------------------------ one picture
KINDS = {"podium": 26, "zoom": 32, "rf": 18, "sketch": 24}
EXTRA = ("parking",)   # chosen only by name (dataset v8c): podium or zoom sheets of car parks full of drawn vehicles
TYPES8 = {"c_parking": 46, "c_office": 17, "c_mall": 12, "c_hospital": 10, "c_campus": 6, "c_residential": 9}


def render(rng, np_rng, theme=None):
    """(image, mask, centre-lines, meta, vector truth) of one run 8 drawing."""
    global V8
    kind = theme if theme in KINDS or theme in EXTRA else rng.choices(list(KINDS), list(KINDS.values()))[0]
    diff = rng.choices([3, 4, 5], [40, 40, 20])[0]
    name = kind
    if kind == "parking":
        kind = rng.choice(["podium", "zoom"])
        name = "parking_" + kind
    V8 = dict(kind=kind, cars=name.startswith("parking"))
    try:
        if kind == "sketch":
            V8.update(doors=rng.choice([1.0, .7, .4, .15]), gaps=rng.uniform(.4, 1))
            out = page(*_draw(rng, np_rng, "schematic", _plan_sketch(rng, diff), diff), rng, kind)
            out[4]["open_plan"] = V8["doors"] < 1     # rooms without a drawn door are right here
        elif kind == "rf":
            V8["scale"] = rng.uniform(.5, 1)
            typ = rng.choices(["c_office", "c_parking", "c_hospital", "c_mall"], [45, 30, 15, 10])[0]
            plan = _plan_complex(rng, typ, diff)
            plan.t_int = plan.t_ext = rng.uniform(.12, .5)
            out = page(*_draw(rng, np_rng, typ, plan, diff), rng, kind)
        else:
            typ = "c_parking" if V8["cars"] else rng.choices(list(TYPES8), list(TYPES8.values()))[0]
            V8["scale"] = rng.uniform(.65, 1.1) if kind == "podium" else rng.uniform(.4, .85)
            plan = _plan_complex(rng, typ, diff)
            if kind == "podium":
                out = page(*_draw(rng, np_rng, typ, plan, diff), rng, kind)
            else:
                b = plan.footprint.bounds
                ppm = math.exp(rng.uniform(math.log(18), math.log(130)))
                ppm = max(18.0, min(ppm, math.sqrt(34e6 / ((b[2] - b[0]) * (b[3] - b[1]) * 1.6))))
                out = crop(*_draw(rng, np_rng, typ, plan, diff, ppm), rng)
    finally:
        V8 = None
    out[3]["kind"] = "v8_" + name
    return out
