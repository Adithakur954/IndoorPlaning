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


def labels(img, rects, slabs, ppm):
    """Mask at the picture's own size (see the module text)."""
    h, w = img.shape[:2]
    wall, floor = np.zeros((h, w), np.uint8), np.zeros((h, w), np.uint8)
    for xs, ys in rects:
        cv2.fillPoly(wall, [_poly(xs, ys, ppm)], 1)
    for xs, ys in slabs:
        cv2.fillPoly(floor, [_poly(xs, ys, ppm)], 1)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    ink = ((gray < 235) | (img.max(2).astype(np.int16) - img.min(2) > 40)).astype(np.uint8)
    ink = cv2.dilate(ink, _disk(0.08 * ppm))                      # a partition drawn as two lines: its inside too
    gaps = np.zeros_like(wall)
    for k in (np.ones((1, int(1.6 * ppm)), np.uint8), np.ones((int(1.6 * ppm), 1), np.uint8)):
        gaps |= cv2.morphologyEx(wall, cv2.MORPH_CLOSE, k) & (1 - wall)   # openings between two wall ends in line
    edge = cv2.dilate(floor, _disk(0.3 * ppm)) & (1 - cv2.erode(floor, _disk(0.3 * ppm)))
    mask = np.where(floor > 0, 4, 0).astype(np.uint8)
    mask[(ink > 0) & (cv2.dilate(floor, _disk(0.3 * ppm)) > 0)] = 255
    mask[edge > 0] = 255
    mask[gaps > 0] = 255
    mask[wall > 0] = 1
    return mask


def _shrink(img, mask, k):
    size = (max(1, round(img.shape[1] * k)), max(1, round(img.shape[0] * k)))
    return cv2.resize(img, size, interpolation=cv2.INTER_AREA), cv2.resize(mask, size, interpolation=cv2.INTER_NEAREST)


def _save(split, name, img, mask, meta):
    for sub in ("images", "masks", "meta"):
        os.makedirs(os.path.join(OUT, split, sub), exist_ok=True)
    cv2.imwrite(os.path.join(OUT, split, "images", name + ".png"), img)
    cv2.imwrite(os.path.join(OUT, split, "masks", name + ".png"), mask)
    counts = np.bincount(mask.ravel(), minlength=256)
    meta.update(name=name, split=split, size=[img.shape[1], img.shape[0]],
                class_pixels={**{c: int(counts[i]) for i, c in enumerate(CLASSES)}, "ignore": int(counts[255])})
    json.dump(meta, open(os.path.join(OUT, split, "meta", name + ".json"), "w"))


def build(job):
    i, image, rects, slabs, scale, split = job
    rgba = cv2.imread(os.path.join(RAW, image), cv2.IMREAD_UNCHANGED)
    if rgba.ndim == 3 and rgba.shape[2] == 4:
        a = rgba[:, :, 3:4].astype(np.float32) / 255
        img = (rgba[:, :, :3] * a + 255 * (1 - a)).astype(np.uint8)
    else:
        img = rgba if rgba.ndim == 3 else cv2.cvtColor(rgba, cv2.COLOR_GRAY2BGR)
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
