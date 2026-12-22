"""The scale from ALL the sizes printed on a drawing together (used by the advanced import; printed_scale.py is
unchanged for the current one).

Every printed size gets the lines it may belong to: the arrow or dimension line that runs through it or beside it, with
the length of that line alone (two arrows in one row are two lines). One size can sit beside a wall or a frame, and a
sketch can carry a size that is simply wrong, so no single size is trusted: the scale is the one most of the printed
metres agree on, and the sizes that do not fit are reported.
"""
from __future__ import annotations

import re

import numpy as np

from . import printed_scale
from .ocr import parse_dimension

AGREE = 0.06              # a hand-placed arrow is a few percent off
MOST_TEXTS = 80


def sizes(texts: list[dict]) -> list[dict]:
    """The printed sizes. The line often runs into the text and is read as a dash: "-52 M"."""
    out = []
    for t in texts:
        if t.get("box") is None:
            continue
        read = parse_dimension(re.sub(r"^[^0-9]+|[\s\-–—<>|=.:]+$", "", t.get("text", "")) if re.match(r"^[\s\-–—<>|=.:~_]*\d", t.get("text", "")) else "")
        if read and read[1] != "assumed m" and 1.0 <= read[0] <= 1000:
            out.append({"text": t["text"].strip(" -–—<>|=.:~_"), "metres": float(read[0]), "sure": not read[1].startswith("assumed"),
                        "box": np.asarray(t["box"], float)})
    return sorted(out, key=lambda s: -s["metres"])[:MOST_TEXTS]


def _run(on: np.ndarray, at: int, step: int, gap: int = 2) -> int:
    """How far the line goes on from `at` in one direction, over breaks of up to `gap` pixels."""
    part = on[at::step] if step > 0 else on[at::-1]
    off = np.flatnonzero(~part)
    if not off.size:
        return len(part) - 1
    # the first break longer than `gap`
    ends = off[gap:][off[gap:] - off[:-gap] == gap] if off.size > gap else off[:0]
    return int(ends[0] - gap - 1) if ends.size else (int(off[0] - 1) if len(part) - off[0] <= gap else len(part) - 1)


def lines_of(colour: np.ndarray, size: dict) -> list[dict]:
    """The straight lines this size may be printed on, both ways: [{horizontal, a, b, length, marks}]."""
    box = size["box"]
    x0, y0, x1, y1 = box[:, 0].min(), box[:, 1].min(), box[:, 0].max(), box[:, 1].max()
    letter = min(x1 - x0, y1 - y0)
    out = []
    for horizontal in (True, False):
        img = colour if horizontal else colour.transpose(1, 0, 2)
        lo, hi, top, bottom = (x0, x1, y0, y1) if horizontal else (y0, y1, x0, x1)
        H, W = img.shape[:2]
        mid = (lo + hi) / 2
        reach = 1.5 * letter
        best: dict[int, dict] = {}
        for pos in range(max(3, int(top - reach)), min(H - 3, int(bottom + reach) + 1)):
            row = img[pos].astype(np.int16)
            inside = top - 1 <= pos <= bottom + 1
            if inside:      # the line is broken by the text (and the marker behind it): it starts again on either side
                near = max(3, int(0.9 * letter))
                left, right = (_edge(row, int(lo) - 1, -1, near), _edge(row, int(hi) + 1, 1, near))
                if left is None or right is None or np.abs(row[left] - row[right]).max() > 60:
                    continue
            else:
                left = right = int(min(W - 1, max(0, mid)))
                if row[left].min() > 215:
                    continue
            on = (np.abs(img[pos - 1:pos + 2].astype(np.int16) - row[left]).max(axis=2) < 60).any(axis=0)
            a, b = left - _run(on, left, -1), right + _run(on, right, 1)
            length = b - a
            if length < 1.5 * letter or a <= 3 or b >= W - 4 or length < (hi - lo) * 1.1:
                continue
            if not inside and abs((a + b) / 2 - mid) > 0.3 * length:
                continue
            # a dimension line is thin and ends in an arrow head or a tick: ink beside the line there, none along it
            side = np.abs(img[[pos - 4 if pos >= 4 else 0, min(H - 1, pos + 4)]].astype(np.int16) - row[left]).max(axis=2) < 60
            body = side[:, a + length // 6:b - length // 6]
            if body.size and body.mean(axis=1).min() > 0.3:
                continue                                        # a wall or a filled band
            e = max(8, int(0.6 * letter))
            marks = int(side[:, a:a + e].any()) + int(side[:, max(0, b - e):b + 1].any())
            busy = float(body.mean()) if body.size else 0.0     # a wall has other lines joining it all along
            score = marks + (1.0 if inside else 0.0) - 6 * busy - 0.3 * max(0.0, max(top - pos, pos - bottom)) / letter
            key = int(round(np.log(length) / 0.03))           # lines of about the same length are one line
            if key not in best or score > best[key]["score"]:
                p, q = (a, pos), (b, pos)
                best[key] = {"horizontal": horizontal, "a": p if horizontal else p[::-1], "b": q if horizontal else q[::-1],
                             "length": float(length), "score": score, "pxPerM": length / size["metres"]}
        out += sorted(best.values(), key=lambda m: -m["score"])[:4]
    return out


def _edge(row: np.ndarray, start: int, step: int, near: int) -> int | None:
    """First ink pixel going away from the text; a marker colour behind the text (light, saturated) is no ink."""
    for i in range(near):
        x = start + step * i
        if not 0 <= x < len(row):
            return None
        b, g, r = (int(v) for v in row[x])
        if 0.114 * b + 0.587 * g + 0.299 * r < 170 and not (g > 150 and r > 150):
            return x
    return None


def _group(items: list[dict], scale: float, agree: float = AGREE) -> list[tuple[int, dict]]:
    """For every size the line that fits `scale` best, when one fits."""
    out = []
    for i, s in enumerate(items):
        fit = [m for m in s["lines"] if abs(m["pxPerM"] / scale - 1) <= agree]
        if fit:
            out.append((i, max(fit, key=lambda m: (m["score"], -abs(m["pxPerM"] / scale - 1)))))
    return out


def _best(items: list[dict], agree: float = AGREE) -> tuple[float, list[tuple[int, dict]]] | None:
    top = None
    for s in items:
        for m in s["lines"]:
            g = _group(items, m["pxPerM"], agree)
            scale = sum(q["length"] for _, q in g) / sum(items[i]["metres"] for i, _ in g)
            g = _group(items, scale, agree)
            if not g:
                continue
            # printed metres that agree, a clear arrow counting more than a plain line; long sizes measure best
            worth = sum(items[i]["metres"] ** 0.5 * (1 + 0.5 * max(-1.0, q["score"])) for i, q in g)
            if top is None or worth > top[0]:
                top = (worth, scale, g)
    return None if top is None else (top[1], top[2])


def estimate(colour: np.ndarray, texts: list[dict]) -> dict:
    """Same form as printed_scale.estimate, with `agrees` on every size in `found` and `odd`: the sizes that do not fit."""
    old = printed_scale.estimate(colour, texts)
    items = [{**s, "lines": lines_of(colour, s)} for s in sizes(texts)]
    chain = old.get("chain")
    if chain and chain["votes"] >= 5:                       # a long row of bays is the surest reading there is
        scale, group = chain["pxPerM"], _group(items, chain["pxPerM"])
        out = {k: v for k, v in old.items() if k != "found"}
        # the row itself is what the scale came from; a single size measured on some other line says nothing against it
        row = _row(texts, chain)
        out["found"] = ([row] if row else []) + [f for f in _found(items, group) if f["agrees"]]
        out["odd"] = []
        return out
    items = [s for s in items if s["lines"]]
    best = _best(items)
    if best is None:
        return {**old, "found": [{**f, "agrees": True} for f in old.get("found", [])], "odd": []}
    scale, group = best
    if len(group) == 1 and len(items) > 1:
        # no two sizes agree: at least take a line whose scale is near that of another size, not a stray one
        _, loose = _best(items, 0.2)
        if len(loose) > 1:
            i, q = max(loose, key=lambda g: g[1]["score"])
            scale, group = q["pxPerM"], [(i, q)]
    counted = {i for i, _ in group}
    if len(group) < 3 and not all(items[i]["sure"] for i in counted):
        return {"pxPerM": None, "confidence": 0.0, "votes": 0, "found": _found(items, group), "odd": []}
    x, y, stretched = scale, scale, False
    # a stretched picture: everything across agrees, everything up-down agrees, on two different scales
    axis = [[{**s, "lines": [m for m in s["lines"] if m["horizontal"] == h]} for s in items] for h in (True, False)]
    axis = [[s for s in a if s["lines"]] for a in axis]
    if len(counted) < len(items) and all(len(a) >= 1 for a in axis):
        two = [_best(a) for a in axis]
        members = [{id(a[i]["box"]) for i, _ in t[1]} for a, t in zip(axis, two)]
        ratio = two[0][0] / two[1][0]
        if len(members[0] | members[1]) == len(items) and min(len(m) for m in members) >= 2 and AGREE < abs(ratio - 1) <= 0.3:
            x, y, stretched = two[0][0], two[1][0], True
            group = [(i, max((m for m in s["lines"] if abs(m["pxPerM"] / (x if m["horizontal"] else y) - 1) <= AGREE),
                             key=lambda m: m["score"])) for i, s in enumerate(items)]
            counted = set(range(len(items)))
    odd = [s["text"] for i, s in enumerate(items) if i not in counted and s["sure"] and s["metres"] >= 3]
    share = sum(items[i]["metres"] for i in counted) / max(sum(s["metres"] for s in items if s["sure"] or items is None), 1e-6)
    n = len(group)
    confidence = 0.95 if n >= 3 and share >= 0.8 else 0.85 if n >= 3 else 0.8 if n == 2 and not odd else 0.6
    out = {"pxPerM": None if stretched else scale, "xPxPerM": x, "yPxPerM": y, "confidence": confidence, "votes": n,
           "stretched": stretched, "aspect": x / y, "found": _found(items, group), "odd": odd,
           "source": "printed sizes that agree: " + ", ".join(items[i]["text"] for i, _ in group[:6])}
    if stretched:
        out["candidate"] = x
    if chain:
        out["chain"] = chain
    return out


def _row(texts: list[dict], chain: dict) -> dict | None:
    """The row of printed sizes behind `chain` as one long line, from the middle of its first size to the middle of its
    last: the longest unbroken run whose neighbours are as far apart as their numbers say."""
    across, along = ("y", "x") if chain["horizontal"] else ("x", "y")
    dims = [t for t in texts if t.get("text") in chain["texts"] and t.get("metres") and "x" in t and "y" in t]
    best = None
    for first in dims:
        row = sorted((t for t in dims if abs(t[across] - first[across]) <= 6 and t[along] >= first[along]), key=lambda t: t[along])
        metres, last, n = 0.0, first, 1
        for t in row[1:]:
            half = (float(last["metres"]) + float(t["metres"])) / 2
            if abs((t[along] - last[along]) / half / chain["pxPerM"] - 1) > 0.04:
                break
            metres, last, n = metres + half, t, n + 1
        if n >= 3 and (best is None or metres > best[0]):
            best = (metres, first, last, n)
    if best is None:
        return None
    metres, a, b, n = best
    length = float(b[along] - a[along])
    return {"text": f"{n} sizes in a row ({a['text']}...)", "metres": round(metres, 3), "linePx": length, "pxPerM": length / metres,
            "horizontal": bool(chain["horizontal"]), "a": (int(a["x"]), int(a["y"])), "b": (int(b["x"]), int(b["y"])), "agrees": True}


def _found(items: list[dict], group) -> list[dict]:
    fits = dict(group)
    out = []
    for i, s in enumerate(items):
        m = fits.get(i) or (max(s["lines"], key=lambda q: q["score"]) if s["lines"] else None)
        if m:
            out.append({"text": s["text"], "metres": s["metres"], "linePx": m["length"], "pxPerM": m["pxPerM"],
                        "horizontal": m["horizontal"], "a": tuple(int(v) for v in m["a"]), "b": tuple(int(v) for v in m["b"]),
                        "agrees": i in fits})
    return out
