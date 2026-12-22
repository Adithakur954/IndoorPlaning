"""Room names from the printed text (advanced import): lines of one name are joined, and a name belongs to the smallest
room around it."""
from __future__ import annotations

import re

import numpy as np


def _lines(texts: list[dict]) -> list[dict]:
    out = []
    for t in texts:
        if t.get("kind") != "label" or t.get("box") is None or not _is_name(str(t["text"])):
            continue
        b = np.asarray(t["box"], float)
        x0, y0, x1, y1 = b[:, 0].min(), b[:, 1].min(), b[:, 0].max(), b[:, 1].max()
        upright = (y1 - y0) > 1.5 * (x1 - x0)
        out.append({"text": str(t["text"]).strip(" -–—.,:|"), "x0": x0, "y0": y0, "x1": x1, "y1": y1, "upright": upright,
                    "letter": min(x1 - x0, y1 - y0)})
    return out


def _is_name(text: str) -> bool:
    """Not a level ("FFL +346.60"), a size or a mark: a name has more letters than digits and signs."""
    letters = sum(c.isalpha() for c in text)
    return letters >= 2 and not re.search(r"\d{2,}[.,]\s?\S*\d", text) and letters > sum(c.isdigit() for c in text)


def names(texts: list[dict]) -> list[dict]:
    """[{text, x, y, letter}]: every name once, its lines joined from the top (or, upright text, from the left)."""
    lines = _lines(texts)
    order = sorted(range(len(lines)), key=lambda i: (lines[i]["x0"], lines[i]["y0"]) if lines[i]["upright"] else (lines[i]["y0"], lines[i]["x0"]))
    groups: list[list[dict]] = []
    for i in order:
        t = lines[i]
        s, e, lo, hi = ("x0", "x1", "y0", "y1") if t["upright"] else ("y0", "y1", "x0", "x1")
        for g in groups:
            p = g[-1]
            if t["text"].lower() == p["text"].lower() or p["upright"] != t["upright"] or max(p["letter"], t["letter"]) > 1.5 * min(p["letter"], t["letter"]):
                continue
            gap = t[s] - p[e]
            middle = abs((p[lo] + p[hi]) / 2 - (t[lo] + t[hi]) / 2)
            if -0.4 * t["letter"] <= gap <= 0.9 * t["letter"] and middle <= 0.35 * max(p[hi] - p[lo], t[hi] - t[lo]) and len(g) < 4:
                g.append(t)
                break
        else:
            groups.append([t])
    return [{"text": " ".join(t["text"] for t in g), "letter": max(t["letter"] for t in g),
             "x": float(np.mean([(t["x0"] + t["x1"]) / 2 for t in g])), "y": float(np.mean([(t["y0"] + t["y1"]) / 2 for t in g]))} for g in groups]


def name_rooms(rooms: list, texts: list[dict]) -> None:
    from shapely.geometry import Point, Polygon

    polys = [Polygon(r.polygon) for r in rooms]
    inside: list[list[dict]] = [[] for _ in rooms]
    for n in names(texts):
        around = [i for i, p in enumerate(polys) if p.contains(Point(n["x"], n["y"]))]
        if around:
            inside[min(around, key=lambda i: polys[i].area)].append(n)
    for r, found in zip(rooms, inside):
        # many texts are notes and seat counts, not a name
        if 0 < len(found) <= 3:
            label = max(found, key=lambda n: n["letter"] * min(len(n["text"]), 25))["text"][:60]
            words = label.split()
            r.label = words[0] if len(set(words)) == 1 else label        # "Cabin Cabin Cabin" is three marks in a row
