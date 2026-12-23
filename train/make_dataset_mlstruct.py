"""Builds dataset_mlstruct from the real MLSTRUCT-FP plans (raw/mlstruct_fp), for continuing run 8 on real drawings.

The 100 plans in real_test_mlstruct.json are the real TEST: they are never written here.

MLSTRUCT-FP marks only the main walls (and each floor's outline, the "slab"). What the mask says:

  1 wall        the marked main walls (a wall drawn as a hollow band is wall across the whole band)
  4 floor       inside the floor outline, on white paper away from any drawn line
  0 background  outside the floor outline (title blocks, notes and dimensions are background, as in every dataset)
  255 ignore    everything that is drawn but not marked (partitions, doors, windows, furniture, text inside the
                floor), the gaps in the main walls (door and window openings), and a band along the floor outline

Each plan gives the two pictures the importer's two-zoom reading sees (worker/floorplan/zoom.py):
  whole   the whole sheet shrunk to 2,400 px on the long side (the zoomed-out reading)
  detail  two pieces of 2,048 px from the sheet at 8,000 px on the long side (the full-detail reading)

    train/.venv/Scripts/python.exe train/make_dataset_mlstruct.py --workers 6
Same layout as the other datasets (images, masks, meta per split); centre-lines come from the wall mask when loaded.
Source: MLSTRUCT-FP, Pizarro et al. ("can be used for any purpose"; see LICENSES.md).
"""
import argparse
import json
import os
import random
import time
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw", "mlstruct_fp")
OUT = os.path.join(HERE, "dataset_mlstruct")
TEST = os.path.join(HERE, "real_test_mlstruct.json")
CLASSES = ["background", "wall", "door", "window", "floor", "column", "ap", "desk", "chair", "table", "sofa", "plant",
           "pod", "storage", "stairs", "void", "rf_device", "equipment"]
SEED, VAL, WHOLE, DETAIL, PIECE = 20261222, 60, 2400, 8000, 2048


def _poly(xs, ys, s):
    return np.round(np.stack([np.array(xs) * s, -np.array(ys) * s], 1)).astype(np.int32)


def _disk(r):
    r = max(1, int(round(r)))
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


NOT_WALL = 254   # "anything but wall or column": train_seg.py scores it as a partial label


def _line(length, deg):
    """A straight structuring element `length` px long at any angle (degrees)."""
    n = max(3, int(round(length)))
    k = np.zeros((n, n), np.uint8)
    c, r = (n - 1) / 2, (n - 1) / 2
    dx, dy = r * np.cos(np.radians(deg)), r * np.sin(np.radians(deg))
    cv2.line(k, (int(round(c - dx)), int(round(c - dy))), (int(round(c + dx)), int(round(c + dy))), 1, 1)
    return k


SMALL_M2 = 1.5                  # white areas closed in by lines smaller than this are not surely floor
ANGLES = range(0, 180, 15)      # walls at any angle (a 15 degree step leaves no direction more than 7.5 degrees off)
WORK_PPM = 60.0                 # the shape tests run at 60 px per metre (lines 1.7 cm, partitions 6+ px): fast


def _maybe_wall(gray, colour, ppm):
    """Where an unmarked wall may be, at the picture's size: double lines or a band at least 7 cm wide running
    0.7 m or more, a single straight line running on unbroken for 2 m or more, solid dark fills (columns)."""
    h, w = gray.shape
    k = min(1.0, WORK_PPM / ppm)
    size = (max(1, round(w * k)), max(1, round(h * k)))
    g = cv2.resize(gray, size, interpolation=cv2.INTER_AREA)
    col = cv2.resize(colour.astype(np.uint8) * 255, size, interpolation=cv2.INTER_AREA) > 40
    q = ppm * k
    raw = ((g < 245) | col).astype(np.uint8)
    band = cv2.morphologyEx(raw, cv2.MORPH_CLOSE, _disk(0.1 * q))
    band = cv2.morphologyEx(band, cv2.MORPH_OPEN, _disk(0.035 * q))
    thin = cv2.dilate(raw, _disk(1))
    out = cv2.morphologyEx((g < 140).astype(np.uint8), cv2.MORPH_OPEN, _disk(0.04 * q))
    for deg in ANGLES:
        out |= cv2.morphologyEx(band, cv2.MORPH_OPEN, _line(0.7 * q, deg))
        out |= cv2.morphologyEx(thin, cv2.MORPH_OPEN, _line(2.0 * q, deg))
    out = cv2.dilate(out, _disk(0.06 * q))
    return cv2.resize(out, (w, h), interpolation=cv2.INTER_NEAREST)


def labels(img, rects, slabs, ppm):
    """Mask at the picture's own size (see the module text).

    (all at any angle)
    1   the marked main walls
    4   floor: inside the floor outline, white paper in an area of 1.5 m2 or more (smaller closed-in white areas,
        such as the inside of furniture, door swings, shafts and voids, are unknown)
    0   background: outside the floor outline
    254 NOT WALL: drawn lines inside the floor that cannot be a wall: single thin lines (furniture, fixtures, text,
        stair treads, dashed lines, short and curved lines, door swings). Any class but wall / column is right.
    255 IGNORE (unknown): what may be an unmarked wall: double lines or a solid band at least 7 cm wide running
        0.7 m or more (partitions), a single straight line running on unbroken for 2 m or more (a wall drawn as one
        line, or a dimension / grid line: not told apart, so not judged), solid dark fills (columns), openings in the marked walls and 0.9 m around them
        (doors, windows), the 1 px soft edge of the marked walls and a band along the floor outline."""
    h, w = img.shape[:2]
    wall, floor = np.zeros((h, w), np.uint8), np.zeros((h, w), np.uint8)
    for xs, ys in rects:
        cv2.fillPoly(wall, [_poly(xs, ys, ppm)], 1)
    for xs, ys in slabs:
        cv2.fillPoly(floor, [_poly(xs, ys, ppm)], 1)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    ch = cv2.split(img)
    colour = cv2.subtract(cv2.max(cv2.max(ch[0], ch[1]), ch[2]), cv2.min(cv2.min(ch[0], ch[1]), ch[2])) > 40
    ink = cv2.dilate(((gray < 235) | colour).astype(np.uint8), _disk(0.04 * ppm))   # the line and its soft edge
    maybe = _maybe_wall(gray, colour, ppm)
    # the wide rules (openings, 0.9 m around them, 0.3 m along the outline) at the small working size: same result,
    # many times faster than with metre-wide shapes on a 9,000 px sheet
    k = min(1.0, WORK_PPM / ppm)
    size, q = (max(1, round(w * k)), max(1, round(h * k))), ppm * k
    wall_s = (cv2.resize(wall.astype(np.float32), size, interpolation=cv2.INTER_AREA) > 0).astype(np.uint8)
    floor_s = (cv2.resize(floor.astype(np.float32), size, interpolation=cv2.INTER_AREA) >= .5).astype(np.uint8)
    gaps = np.zeros_like(wall_s)
    for kk in (np.ones((1, int(1.6 * q)), np.uint8), np.ones((int(1.6 * q), 1), np.uint8)):
        gaps |= cv2.morphologyEx(wall_s, cv2.MORPH_CLOSE, kk) & (1 - wall_s)   # openings between two wall ends in line
    near_gap = cv2.dilate(gaps, _disk(0.9 * q))
    grown = cv2.dilate(floor_s, _disk(0.3 * q))
    edge = grown & (1 - cv2.erode(floor_s, _disk(0.3 * q)))
    up = lambda m: cv2.resize(m, (w, h), interpolation=cv2.INTER_NEAREST)
    gaps, near_gap, grown, edge = up(cv2.dilate(gaps, _disk(1))), up(near_gap), up(grown), up(edge)
    ring = cv2.dilate(wall, _disk(1)) & (1 - wall)              # 1 px soft edge only: a too-thick wall is wrong
    mask = np.where(floor > 0, 4, 0).astype(np.uint8)
    drawn = (ink > 0) & (grown > 0)
    mask[drawn] = NOT_WALL
    mask[drawn & ((maybe > 0) | (near_gap > 0))] = 255
    mask[(edge > 0) | (gaps > 0) | (ring > 0)] = 255
    mask[wall > 0] = 1
    # white paper closed in by lines on a small area is not surely floor: the inside of a desk, bed or cupboard, a door
    # swing, a shaft or void, a small store. The generated data calls those desk / door / void ..., so here: unknown
    n, cc, st, _ = cv2.connectedComponentsWithStats((mask == 4).astype(np.uint8), connectivity=4)
    small = np.zeros(n, bool)
    small[1:] = st[1:, cv2.CC_STAT_AREA] < SMALL_M2 * ppm * ppm
    mask[small[cc]] = 255
    return mask


def _shrink(img, mask, k):
    """Label-aware: a thin wall or line keeps its label when shrunk (its share of the new pixel decides), in the order
    wall > unknown > not-wall > floor / background, so no unknown pixel becomes a negative."""
    size = (max(1, round(img.shape[1] * k)), max(1, round(img.shape[0] * k)))
    if k >= 1:
        return img, mask
    out = np.where(cv2.resize((mask == 4).astype(np.float32), size, interpolation=cv2.INTER_AREA) >= .5, 4, 0).astype(np.uint8)
    for c, t in ((NOT_WALL, .15), (255, .15), (1, .35)):
        out[cv2.resize((mask == c).astype(np.float32), size, interpolation=cv2.INTER_AREA) >= t] = c
    return cv2.resize(img, size, interpolation=cv2.INTER_AREA), out


def _save(split, name, img, mask, meta):
    for sub in ("images", "masks", "meta"):
        os.makedirs(os.path.join(OUT, split, sub), exist_ok=True)
    cv2.imwrite(os.path.join(OUT, split, "images", name + ".png"), img)
    cv2.imwrite(os.path.join(OUT, split, "masks", name + ".png"), mask)
    counts = np.bincount(mask.ravel(), minlength=256)
    meta.update(name=name, split=split, size=[img.shape[1], img.shape[0]],
                class_pixels={**{c: int(counts[i]) for i, c in enumerate(CLASSES)}, "not_wall": int(counts[NOT_WALL]),
                              "ignore": int(counts[255])})
    json.dump(meta, open(os.path.join(OUT, split, "meta", name + ".json"), "w"))


def build(job):
    i, image, rects, slabs, scale, split = job
    rgba = cv2.imread(os.path.join(RAW, image), cv2.IMREAD_UNCHANGED)
    if rgba.ndim == 3 and rgba.shape[2] == 4:          # transparent paper -> white paper: 255 - (255 - c) * alpha
        alpha = rgba[:, :, 3]
        img = np.ascontiguousarray(rgba[:, :, :3])
        img[alpha == 0] = 255
        part = (alpha > 0) & (alpha < 255)             # only the soft line edges need the blend
        a = alpha[part].astype(np.float32)[:, None] / 255
        img[part] = (255 - (255 - img[part].astype(np.float32)) * a + 0.5).astype(np.uint8)
    else:
        img = rgba if rgba.ndim == 3 else cv2.cvtColor(rgba, cv2.COLOR_GRAY2BGR)
    k = min(1.0, DETAIL / max(img.shape[:2]))          # everything is made at the 8,000 px reading (the detail size)
    if k < 1:
        img = cv2.resize(img, (round(img.shape[1] * k), round(img.shape[0] * k)), interpolation=cv2.INTER_AREA)
        scale = scale * k
    mask = labels(img, rects, slabs, scale)
    base = {"kind": "", "source": "MLSTRUCT-FP", "image": image}
    longest, out = max(img.shape[:2]), []
    k = min(1.0, WHOLE / longest)
    w_img, w_mask = _shrink(img, mask, k)
    _save(split, f"ml{i:04d}_whole", w_img, w_mask, {**base, "kind": "mlstruct_whole", "px_per_m": round(scale * k, 3)})
    out.append(int((w_mask == 1).sum()))
    if split == "train":
        k = min(1.0, DETAIL / longest)
        d_img, d_mask = _shrink(img, mask, k)
        h, w = d_mask.shape
        rng = random.Random(SEED + i)
        wall = (d_mask == 1).astype(np.uint8)
        for j in range(2):                     # of 12 random pieces keep the one with the most wall, twice
            best, best_n = (0, 0), -1
            for _ in range(12):
                y, x = rng.randint(0, max(0, h - PIECE)), rng.randint(0, max(0, w - PIECE))
                n = int(wall[y:y + PIECE, x:x + PIECE].sum())
                if n > best_n:
                    best, best_n = (y, x), n
            y, x = best
            _save(split, f"ml{i:04d}_detail{j}", d_img[y:y + PIECE, x:x + PIECE], d_mask[y:y + PIECE, x:x + PIECE],
                  {**base, "kind": "mlstruct_detail", "px_per_m": round(scale * k, 3), "crop": [x, y, PIECE, PIECE]})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--limit", type=int, default=0)
    a = ap.parse_args()
    d = json.load(open(os.path.join(RAW, "fp.json")))
    test = {it["name"] + ".png" for it in json.load(open(TEST))["images"]}
    rects, slabs, images = {}, {}, {}
    for r in d["rect"].values():
        rects.setdefault(r["floorID"], []).append((r["x"], r["y"]))
    for s in d["slab"].values():
        slabs.setdefault(s["floorID"], []).append((s["x"], s["y"]))
    for fid, f in d["floor"].items():
        images.setdefault(f["image"], []).append((int(fid), f["scale"]))
    names = sorted(n for n in images if n not in test)
    val = set(random.Random(SEED).sample(names, VAL))
    jobs = [(i, n, [r for fid, _ in images[n] for r in rects.get(fid, [])], [s for fid, _ in images[n] for s in slabs.get(fid, [])],
             images[n][0][1], "val" if n in val else "train") for i, n in enumerate(names)]
    jobs = jobs[:a.limit or None]
    assert not test & {j[1] for j in jobs}, "a test plan would be used for training"
    t = time.time()
    with ProcessPoolExecutor(a.workers) as ex:
        for done, _ in enumerate(ex.map(build, jobs), 1):
            print(f"\r{done}/{len(jobs)}  {time.time() - t:.0f} s", end="", flush=True)
    print(f"\n{len(jobs)} plans ({sum(j[5] == 'train' for j in jobs)} train, {sum(j[5] == 'val' for j in jobs)} val), "
          f"the {len(test)} test plans left out")


if __name__ == "__main__":
    main()
