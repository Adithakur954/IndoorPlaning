"""Builds dataset v8 (run 8): the mistakes run 6 / run 7 made on real client sheets, drawn correctly and in many
styles by render_v8.py. The older datasets are not touched; the training mix is in mix_v8.json (30 % v8 +
70 % the run 7 mix).

    python -I train/make_dataset_v8.py --count 24 --out train/samples_v8 --workers 8 --preview
    python -I train/make_dataset_v8.py --count 10000 --out train/dataset_v8 --workers 22      # resumable

Same layout and splits as make_dataset_v6.py (images, masks, lines, geom, meta per split).
"""
import argparse
import math
import os
import sys
import time

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import damage_v6  # noqa: E402
import make_dataset_v6 as v6  # noqa: E402
import render_hard  # noqa: E402
import render_v8  # noqa: E402


def _scale_gt_xy(gt, fx, fy):
    def sc(pts):
        return [[round(x * fx, 1), round(y * fy, 1)] for x, y in pts]
    return dict(rooms=[{**r, "polygon": sc(r["polygon"])} for r in gt["rooms"]],
                doors=[{**d, "line": sc(d["line"])} for d in gt["doors"]],
                windows=[{**w, "line": sc(w["line"])} for w in gt["windows"]],
                wall_lines=[sc(l) for l in gt["wall_lines"]])


def stretch(img, mask, lines, fy):
    """The picture resized without keeping its proportions (as a client's screenshot often is)."""
    h, w = mask.shape
    nh = max(8, int(round(h * fy)))
    img = cv2.resize(img, (w, nh), interpolation=cv2.INTER_AREA if fy < 1 else cv2.INTER_LINEAR)
    mask = cv2.resize(mask, (w, nh), interpolation=cv2.INTER_NEAREST)
    lines = cv2.resize(lines, (w, nh), interpolation=cv2.INTER_NEAREST)
    lines[mask != 1] = 0
    return img, mask, lines


def scale_gt(gt, f):
    return {**gt, **v6.scale_gt(gt, f)}


def _make(seed, small_ratio, theme):
    import random

    rng = random.Random(seed)
    np_rng = np.random.default_rng(seed)
    img, mask, lines, meta, gt = render_v8.render(rng, np_rng, theme=theme)
    # small pictures: screenshots of big buildings, walls 1.3-5 px
    if rng.random() < {"v8_zoom": 0.12, "v8_rf": 0.7}.get(meta["kind"].replace("parking_", ""), small_ratio):
        wall = max(float(meta["wall_px"]), 1.0)
        f = min(0.85, max(math.exp(rng.uniform(math.log(1.3), math.log(5.0))) / wall, 520.0 / max(mask.shape)))
        if f < 0.97:
            img, mask, lines = damage_v6.shrink(img, mask, lines, f)
            meta.update(shrink=round(f, 3), wall_px=round(meta["wall_px"] * f, 2), px_per_m=round(meta["px_per_m"] * f, 3))
            gt = scale_gt(gt, f)
    if rng.random() < 0.3:
        fy = rng.uniform(0.85, 1.15)
        img, mask, lines = stretch(img, mask, lines, fy)
        meta["stretch_y"] = round(fy, 3)
        gt = {**gt, **_scale_gt_xy(gt, 1.0, fy)}
    # exports and screenshots are clean; the rest is scanned, blurred or badly compressed
    strength = rng.uniform(0.0, 0.35) if rng.random() < 0.7 else rng.uniform(0.5, 1.0)
    clean = img, mask, lines
    for _ in range(12):     # not the "photocopy" step: it wipes out thin lines whose labels would stay
        img, (mask, lines), ops = damage_v6.damage(clean[0].copy(), [clean[1].copy(), clean[2].copy()], rng, np_rng, strength=strength)
        if "photocopy" not in ops:
            break
    if max(mask.shape) > render_hard.MAX_SIDE:
        f = render_hard.MAX_SIDE / max(mask.shape)
        img, mask, lines = damage_v6.shrink(img, mask, lines, f)
        meta.update(capped=True, wall_px=round(meta["wall_px"] * f, 2), px_per_m=round(meta["px_per_m"] * f, 3))
        gt = scale_gt(gt, f)
    lines[mask != 1] = 0
    meta["damage"] = ops
    return img, mask, lines, meta, gt, rng


_check = v6.check


def check(mask, lines, gt):
    """The older checks; a sketch may have rooms without a drawn door."""
    why = _check(mask, lines, gt)
    return None if why == "a room has no door path" and gt.get("open_plan") else why


v6.check = check
# make_dataset_v6's worker builds each image with this module's _make (also in the worker processes, which
# import this file as their main module)
v6._make = _make
v6.KNOWN = v6.KNOWN_V7     # run 7 masks also hold 16 rf_device and 17 equipment


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=24)
    ap.add_argument("--out", default=os.path.join(HERE, "samples_v8"))
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 4) - 2))
    ap.add_argument("--seed", type=int, default=8_000_000)
    ap.add_argument("--small-ratio", type=float, default=0.5)
    ap.add_argument("--theme", default=None)
    ap.add_argument("--preview", action="store_true")
    a = ap.parse_args()
    jobs = [(a.out, n, a.seed + n * 1009, a.small_ratio, a.theme) for n in range(a.count)]
    t0 = time.time()
    done = failed = 0
    from multiprocessing import Pool

    with Pool(a.workers) as pool:
        for name, sec, err in pool.imap_unordered(v6._job, jobs, chunksize=2):
            if err:
                failed += 1
                print(f"{name}: {err.splitlines()[-1] if err else ''}", flush=True)
            else:
                done += 1
            if (done + failed) % 50 == 0:
                print(f"{done + failed}/{len(jobs)} ({time.time() - t0:.0f}s)", flush=True)
    print(f"done {done}, dropped {failed}, {time.time() - t0:.0f}s", flush=True)
    if a.preview:
        v6.preview(a.out, n=a.count)


if __name__ == "__main__":
    main()
