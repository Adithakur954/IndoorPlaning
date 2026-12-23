"""Corrected labels of the real MLSTRUCT-FP pictures for run8v (the originals in dataset_mlstruct are not changed).

Two faults of the original masks (make_dataset_mlstruct.py), found by looking at them:
  1. "floor" (4) is all empty paper inside the slab outline, shafts / lifts / atria included: the plans never mark a
     void, so 4 taught "not void" there. Here: 253 "floor or void" (train_seg.py PARTIAL_OK: either is right).
  2. "background" (0) is everything outside the marked outline, also the walls of a second, unmarked plan on the same
     sheet: that taught "these walls are not walls". Here: outside the outline, whatever may be a wall (the same rule
     as inside: double lines or bands >= 0.7 m, single straight lines >= 2 m, solid fills) is 255 unknown. Thin short
     lines, text and empty paper outside stay background.
Nothing else changes. Writes dataset_mlstruct_pv/<split>/masks/<name>.png, and for the real test (judge only, the
"outside" number) raw/mlstruct_test/<name>_labels_pv.png with fault 2 corrected (floor kept as 4 there).

    train/.venv/Scripts/python.exe train/make_mlstruct_pv.py
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "dataset_mlstruct")
DST = os.path.join(HERE, "dataset_mlstruct_pv")
FLOOR_OR_VOID, UNKNOWN = 253, 255


def maybe_wall(img, ppm):
    sys.path.insert(0, HERE)
    import make_dataset_mlstruct as M
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    ch = cv2.split(img)
    colour = cv2.subtract(cv2.max(cv2.max(ch[0], ch[1]), ch[2]), cv2.min(cv2.min(ch[0], ch[1]), ch[2])) > 40
    return M._maybe_wall(gray, colour, ppm) > 0


def fix(mask, img, ppm, floor_too=True):
    out = mask.copy()
    if floor_too:
        out[mask == 4] = FLOOR_OR_VOID
    out[(mask == 0) & maybe_wall(img, ppm)] = UNKNOWN
    return out


def train_job(job):
    split, name = job
    meta = json.load(open(os.path.join(SRC, split, "meta", name + ".json")))
    img = cv2.imread(os.path.join(SRC, split, "images", name + ".png"))
    mask = cv2.imread(os.path.join(SRC, split, "masks", name + ".png"), 0)
    new = fix(mask, img, meta["px_per_m"])
    cv2.imwrite(os.path.join(DST, split, "masks", name + ".png"), new)
    return int((mask == 0).sum()), int(((mask == 0) & (new == UNKNOWN)).sum())


def test_job(job):
    name, ppm = job
    import real_test_mlstruct as T
    img = cv2.imread(os.path.join(T.OUT, name + ".png"))
    lab = cv2.imread(os.path.join(T.OUT, name + "_labels.png"), 0)
    cv2.imwrite(os.path.join(T.OUT, name + "_labels_pv.png"), fix(lab, img, ppm, floor_too=False))
    return name


def main():
    sys.path.insert(0, HERE)
    jobs = []
    for split in ("train", "val"):
        os.makedirs(os.path.join(DST, split, "masks"), exist_ok=True)
        jobs += [(split, f[:-5]) for f in sorted(os.listdir(os.path.join(SRC, split, "meta"))) if f.endswith(".json")]
    bg = moved = 0
    with ProcessPoolExecutor(8) as ex:
        for i, (a, b) in enumerate(ex.map(train_job, jobs, chunksize=4), 1):
            bg, moved = bg + a, moved + b
            print(f"\rtrain/val {i}/{len(jobs)}", end="", flush=True)
    print(f"\nbackground pixels made unknown (possible walls outside the marked plan): {100 * moved / max(bg, 1):.2f} %")
    import real_test_mlstruct as T
    d = json.load(open(os.path.join(T.RAW, "fp.json")))
    scale = {}
    for f in d["floor"].values():
        scale.setdefault(f["image"], f["scale"])
    tj = []
    for it in json.load(open(T.LIST))["images"]:
        h, w = cv2.imread(os.path.join(T.RAW, it["name"] + ".png"), cv2.IMREAD_UNCHANGED).shape[:2]
        tj.append((it["name"], scale[it["name"] + ".png"] * min(1.0, T.MAX_SIDE / max(h, w))))
    with ProcessPoolExecutor(8) as ex:
        for i, _ in enumerate(ex.map(test_job, tj), 1):
            print(f"\rtest {i}/{len(tj)}", end="", flush=True)
    print("\ndone")


if __name__ == "__main__":
    main()
