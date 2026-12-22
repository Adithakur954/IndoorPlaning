"""The printed lengths are the real ones (advanced import, pictures only).

A sketch is often not drawn to scale: "16 M" may be drawn as long as 11 m of the rest. The shape comes from the drawing,
the lengths from the numbers printed on it: every printed size whose arrow runs from wall to wall sets the distance
between those two walls. Between walls without a printed size the scale of the whole drawing stays. The picture is
stretched in the same way, band by band, so it still lies under the plan. Straight walls stay straight and every joint
stays joined, because all points move by one rule per axis.

A part without a printed size takes what is left. Only sizes that cannot be true together (nothing would be left between
them, or a part would grow beyond reason) are not forced: they are reported, and the user says once which to follow.
"""
from __future__ import annotations

import cv2
import numpy as np

from . import printed_scale, printed_sizes

LEAST, MOST = 0.15, 3.0      # a part smaller or larger than this against the drawing means a size read or drawn wrong
LEAST_M = 0.5                # and no part between two walls is narrower than this
MUCH = 0.35                  # a part without a printed size that changes more than this is told to the user
SAME = 0.015                 # closer than this is already right


def key(size: dict, line: dict) -> str:
    """Name of a printed size that stays the same from one reading of the drawing to the next."""
    return f"{size['metres']:g}{'h' if line['horizontal'] else 'v'}{round(line['a'][0] / 40)}.{round(line['a'][1] / 40)}"


def _wall_lines(walls, axis: int, ppm: float) -> list[float]:
    """Where walls stand across this axis (0: x of upright walls, 1: y of level ones)."""
    at = []
    for w in walls:
        across, along = abs(w.a[axis] - w.b[axis]), abs(w.a[1 - axis] - w.b[1 - axis])
        if along >= 1.5 * ppm and across <= 0.03 * along:
            at.append(((w.a[axis] + w.b[axis]) / 2, along))
    out: list[list] = []
    for v, ln in sorted(at):
        if out and v - out[-1][0] / out[-1][1] <= 0.35 * ppm:
            out[-1][0] += v * ln
            out[-1][1] += ln
        else:
            out.append([v * ln, ln])
    return [a / b for a, b in out]


def _solve(wanted: list[tuple[float, float, float]], ppm: float):
    """Cuts (px) and their distances (m) that give every wanted (from, to, metres) with the least change; None if they
    cannot all be true within reason."""
    cuts = sorted({c for a, b, _ in wanted for c in (a, b)})
    base = np.diff(cuts) / ppm
    A = np.array([[1.0 if a <= p and q <= b else 0.0 for p, q in zip(cuts, cuts[1:])] for a, b, _ in wanted])
    m = np.array([w[2] for w in wanted])
    AW = A * base
    d = base + AW.T @ (np.linalg.pinv(AW @ A.T) @ (m - A @ base))
    if np.abs(A @ d - m).max() > 0.02 or (d < np.minimum(np.maximum(LEAST * base, LEAST_M), base)).any() or (d > MOST * base).any():
        return None
    return cuts, d


def plan(colour, texts, walls, ppm: float, choice: dict | None = None) -> dict | None:
    """{"x": map, "y": map, "sizes": [...]} or None when nothing is to be changed. A map is (from px, to px) arrays.
    choice: {"use": [keys], "skip": [keys]} from the user."""
    choice = choice or {}
    use, skip = set(choice.get("use") or []), set(choice.get("skip") or [])
    chain = printed_scale.estimate(colour, texts).get("chain")
    if chain and chain["votes"] >= 5:                        # a long row of sizes that agree: the drawing is to scale
        return None
    items = [s for s in ({**s, "lines": printed_sizes.lines_of(colour, s)} for s in printed_sizes.sizes(texts))
             if s["lines"] and s["sure"] and s["metres"] >= 3]
    best = printed_sizes._best(items)
    if best is None:
        return None
    scale, group = best
    if abs(scale / ppm - 1) > 0.08:                          # the user gave another length: the printed ones do not count
        return None
    fits = dict(group)
    stands = [_wall_lines(walls, axis, ppm) for axis in (0, 1)]
    found, loose = [], []
    for i, s in enumerate(items):
        lines = [fits[i]] if i in fits else sorted((q for q in s["lines"] if q["score"] >= 2.0), key=lambda q: -q["score"])
        for q in lines:
            axis = 0 if q["horizontal"] else 1
            near = min(1.6, 0.12 * s["metres"]) * ppm
            ends = []
            for p in (q["a"][axis], q["b"][axis]):
                c = min(stands[axis], key=lambda v: abs(v - p), default=None)
                ends.append(c if c is not None and abs(c - p) <= near else None)
            if None in ends or ends[1] - ends[0] < 0.5 * q["length"]:
                continue
            k = key(s, q)
            drawn = (ends[1] - ends[0]) / ppm
            found.append({"key": k, "text": s["text"], "metres": s["metres"], "axis": axis, "a": ends[0], "b": ends[1],
                          "drawnM": round(drawn, 2), "agrees": i in fits, "order": (k not in use, i not in fits, abs(np.log(s["metres"] / drawn)))})
            break
        else:
            if i not in fits:
                q = max(s["lines"], key=lambda q: q["score"])
                loose.append({"key": key(s, q), "text": s["text"], "metres": s["metres"], "drawnM": round(q["length"] / ppm, 2),
                              "state": "loose", "horizontal": q["horizontal"]})
    maps, any_change, rest = [], False, []
    for axis in (0, 1):
        taken, last = [], None
        for s in sorted((s for s in found if s["axis"] == axis), key=lambda s: s["order"]):
            if s["key"] in skip:
                s["state"] = "skipped"
                continue
            now = _solve(taken + [(s["a"], s["b"], s["metres"])], ppm)
            s["state"] = "used" if now else "conflict"
            if now:
                taken.append((s["a"], s["b"], s["metres"]))
                last = now
        if last is None:
            maps.append(None)
            continue
        cuts, d = last
        to = cuts[0] + np.concatenate([[0.0], np.cumsum(d)]) * ppm
        any_change |= bool((np.abs(d / (np.diff(cuts) / ppm) - 1) > SAME).any())
        maps.append((np.array(cuts), to))
        for a, b, m in zip(cuts, cuts[1:], d):
            drawn = (b - a) / ppm
            if abs(m / drawn - 1) > MUCH and not any(t[0] == a and t[1] == b for t in taken):
                rest.append({"horizontal": axis == 0, "metres": round(float(m), 2), "drawnM": round(drawn, 2)})
    if not found:
        return None
    sizes = [{k: s[k] for k in ("key", "text", "metres", "drawnM", "state")} | {"horizontal": s["axis"] == 0} for s in found] + loose
    return {"x": maps[0], "y": maps[1], "sizes": sizes, "rest": rest, "changed": any_change}


def _move(v, m):
    if m is None:
        return v
    a, b = m
    v = np.asarray(v, float)
    return np.where(v < a[0], v + b[0] - a[0], np.where(v > a[-1], v + b[-1] - a[-1], np.interp(v, a, b)))


class Stretch:
    """Moves points and pictures by a plan()."""

    def __init__(self, fit: dict, width: int, height: int):
        self.mx, self.my = fit["x"], fit["y"]
        self.size = (int(round(float(_move(width, self.mx)))), int(round(float(_move(height, self.my)))))

    def point(self, p) -> tuple[float, float]:
        return float(_move(p[0], self.mx)), float(_move(p[1], self.my))

    def picture(self, img: np.ndarray, *, labels: bool = False) -> np.ndarray:
        back = lambda m: None if m is None else (m[1], m[0])
        x = _move(np.arange(self.size[0]), back(self.mx)).astype(np.float32)
        y = _move(np.arange(self.size[1]), back(self.my)).astype(np.float32)
        gx, gy = np.meshgrid(x, y)
        return cv2.remap(img, gx, gy, cv2.INTER_NEAREST if labels else cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
