"""Real-drawing test on MLSTRUCT-FP: 100 real plans set aside for TESTING ONLY (never trained on).

MLSTRUCT-FP marks only the main (structural) walls. Partitions, doors, windows, furniture and text are drawn but not
marked, so a model that calls them wall is not counted wrong. What is judged:

  main walls found   share of the marked walls that the model calls wall or column (2 px tolerance)
  wall on blank      share of the model's wall pixels on empty paper (pure white, not even a faint line): made-up walls
  wall on other ink  share of the model's wall pixels on drawn lines that are not main walls (partitions, furniture,
                     text): NOT judged, only shown

With the full labels (`labels`, the same rules as make_dataset_mlstruct.py; unknown places such as possible
partitions are left out of every number):
  on not-wall lines  share of the lines that cannot be walls (furniture, fixtures, short / curved / dashed lines, door
                     swings) that the model calls wall or column: lower is better
  on empty floor     share of the empty floor (white paper inside the plan, 2 px away from the main walls) called wall
  outside            share of the paper outside the plan (title block, notes, surroundings) called wall
  right walls        of the wall pixels the model draws on judged places, the share on a main wall: higher is better

Each picture is read like the importer reads it: shrunk to 8,000 px on the long side, tiles of 1,536 px.

    train/.venv/Scripts/python.exe train/real_test_mlstruct.py make                 # once: pick 100, draw the truth
    train/.venv/Scripts/python.exe train/real_test_mlstruct.py labels               # once: the full labels
    train/.venv/Scripts/python.exe train/real_test_mlstruct.py score --ckpt train/runs/run6/best.pt --name run6
    train/.venv/Scripts/python.exe train/real_test_mlstruct.py score --ckpt ... --name run6z --zooms   # + two-zoom reading
    train/.venv/Scripts/python.exe train/real_test_mlstruct.py score --ckpt ... --name x --quick       # 30 plans, ~4 min
    train/.venv/Scripts/python.exe train/real_test_mlstruct.py table                # all scored models side by side

The list of test pictures is real_test_mlstruct.json (kept in Git, so the same 100 are always used and can be left out
of any future training). Truth and pictures: raw/mlstruct_test/ (not in Git).
"""
import argparse
import json
import os
import random
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = os.path.join(HERE, "raw", "mlstruct_fp")
OUT = os.path.join(HERE, "raw", "mlstruct_test")
LIST = os.path.join(HERE, "real_test_mlstruct.json")
RESULTS = os.path.join(HERE, "runs", "real_test_mlstruct")
MAX_SIDE, COUNT, SEED, TOL, SHOW = 8000, 100, 20261222, 2, 6


def _draw(job):
    image, rects, scale = job
    rgba = cv2.imread(os.path.join(RAW, image), cv2.IMREAD_UNCHANGED)
    if rgba.ndim == 3 and rgba.shape[2] == 4:            # transparent paper -> white paper
        a = rgba[:, :, 3:4].astype(np.float32) / 255
        img = (rgba[:, :, :3] * a + 255 * (1 - a)).astype(np.uint8)
    else:
        img = rgba if rgba.ndim == 3 else cv2.cvtColor(rgba, cv2.COLOR_GRAY2BGR)
    h, w = img.shape[:2]
    k = min(1.0, MAX_SIDE / max(h, w))
    truth = np.zeros((h, w), np.uint8)
    for xs, ys in rects:                                  # metres -> pixels: x * scale, -y * scale, from the top left
        pts = np.round(np.stack([np.array(xs) * scale, -np.array(ys) * scale], 1)).astype(np.int32)
        cv2.fillPoly(truth, [pts], 1)
    if k < 1:
        img = cv2.resize(img, (round(w * k), round(h * k)), interpolation=cv2.INTER_AREA)
        truth = (cv2.resize(truth * 255, (img.shape[1], img.shape[0]), interpolation=cv2.INTER_AREA) >= 128).astype(np.uint8)
    name = os.path.splitext(image)[0]
    cv2.imwrite(os.path.join(OUT, name + ".png"), img)
    cv2.imwrite(os.path.join(OUT, name + "_walls.png"), truth * 255)
    return name, round(scale * k, 1), int(truth.sum())


def make(workers):
    d = json.load(open(os.path.join(RAW, "fp.json")))
    by_floor = {}
    for r in d["rect"].values():
        by_floor.setdefault(r["floorID"], []).append((r["x"], r["y"]))
    images = {}
    for fid, f in d["floor"].items():
        images.setdefault(f["image"], []).append((int(fid), f["scale"]))
    names = sorted(images)
    pick = sorted(random.Random(SEED).sample(names, COUNT))
    os.makedirs(OUT, exist_ok=True)
    jobs = []
    for image in pick:
        rects = [r for fid, _ in images[image] for r in by_floor.get(fid, [])]
        jobs.append((image, rects, images[image][0][1]))
    t = time.time()
    with ProcessPoolExecutor(workers) as ex:
        rows = list(ex.map(_draw, jobs))
    json.dump({"note": "MLSTRUCT-FP pictures set aside for TESTING ONLY: never train on these",
               "seed": SEED, "images": [{"name": n, "pxPerM": p} for n, p, _ in rows]}, open(LIST, "w"), indent=1)
    print(f"{len(rows)} test pictures in {time.time() - t:.0f} s; px per metre after shrinking "
          f"{min(r[1] for r in rows)}-{max(r[1] for r in rows)}")


def _full_label(job):
    image, rects, slabs, ppm = job
    sys.path.insert(0, HERE)
    import make_dataset_mlstruct as M
    name = os.path.splitext(image)[0]
    img = cv2.imread(os.path.join(OUT, name + ".png"))
    cv2.imwrite(os.path.join(OUT, name + "_labels.png"), M.labels(img, rects, slabs, ppm))
    return name


def labels(workers):
    """The full labels of the test pictures (at their test size), for the not-wall / empty-floor / outside numbers."""
    d = json.load(open(os.path.join(RAW, "fp.json")))
    rects, slabs, images = {}, {}, {}
    for r in d["rect"].values():
        rects.setdefault(r["floorID"], []).append((r["x"], r["y"]))
    for sl in d["slab"].values():
        slabs.setdefault(sl["floorID"], []).append((sl["x"], sl["y"]))
    for fid, f in d["floor"].items():
        images.setdefault(f["image"], []).append((int(fid), f["scale"]))
    jobs = []
    for it in json.load(open(LIST))["images"]:
        image = it["name"] + ".png"
        h, w = cv2.imread(os.path.join(RAW, image), cv2.IMREAD_UNCHANGED).shape[:2]
        ppm = images[image][0][1] * min(1.0, MAX_SIDE / max(h, w))          # the scale after the test shrink
        jobs.append((image, [r for fid, _ in images[image] for r in rects.get(fid, [])],
                     [sl for fid, _ in images[image] for sl in slabs.get(fid, [])], ppm))
    t = time.time()
    with ProcessPoolExecutor(workers) as ex:
        for i, _ in enumerate(ex.map(_full_label, jobs), 1):
            print(f"\r{i}/{len(jobs)}  {time.time() - t:.0f} s", end="", flush=True)
    print()


KEYS = ("found", "blank", "other", "notwall", "floor", "outside", "right", "void")


def judge(img, lab, truth, full=None):
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    colour = img.max(2).astype(np.int16) - img.min(2) > 40                            # pale yellow / cyan CAD lines
    ink = cv2.dilate(((gray < 235) | colour).astype(np.uint8), np.ones((5, 5), np.uint8))   # anything drawn, 2 px around
    pred = np.isin(lab, (1, 5)).astype(np.uint8)
    near_pred = cv2.dilate(pred, np.ones((2 * TOL + 1,) * 2, np.uint8))
    near_truth = cv2.dilate(truth, np.ones((2 * TOL + 1,) * 2, np.uint8))
    p = max(int(pred.sum()), 1)
    out = {"found": float((truth & near_pred).sum() / max(int(truth.sum()), 1)),
           "blank": float((pred & (1 - ink) & (1 - near_truth)).sum() / p),
           "other": float((pred & ink & (1 - near_truth)).sum() / p)}
    if full is not None:
        away = near_truth == 0
        nw, fl, bg = (full == 254) & away, (full == 4) & away, (full == 0) & away
        on = pred.astype(bool)
        good, bad = int((pred & near_truth).sum()), int((on & (nw | fl | bg)).sum())
        out.update(notwall=float((on & nw).sum() / max(int(nw.sum()), 1)),
                   floor=float((on & fl).sum() / max(int(fl.sum()), 1)),
                   outside=float((on & bg).sum() / max(int(bg.sum()), 1)),
                   right=float(good / max(good + bad, 1)),
                   # empty floor called void (shaft / atrium): the real labels say nothing of voids, so this share must
                   # stay as low as before (run8v: a model must not learn to call real floors void)
                   void=float(((lab == 15) & fl).sum() / max(int(fl.sum()), 1)))
    return out


def _full(name):
    # the corrected labels when made (make_mlstruct_pv.py: possible walls outside the marked plan are not "outside")
    f = os.path.join(OUT, name + "_labels_pv.png")
    if not os.path.exists(f):
        f = os.path.join(OUT, name + "_labels.png")
    return cv2.imread(f, 0) if os.path.exists(f) else None


def _mean(rows):
    return {k: round(100 * float(np.mean([r[k] for r in rows])), 1) for k in KEYS if all(k in r for r in rows)}


def _say(m):
    s = f"main walls found {m['found']} % | wall on blank paper {m['blank']} % | on other lines {m['other']} %"
    if "notwall" in m:
        s += (f" | on not-wall lines {m['notwall']} % | on empty floor {m['floor']} % | outside {m['outside']} %"
              f" | right walls {m['right']} %" + (f" | empty floor called void {m['void']} %" if "void" in m else ""))
    return s


def score(ckpt, name, limit, zooms=False, quick=False):
    sys.path.insert(0, HERE)
    sys.path.insert(0, os.path.join(HERE, "..", "worker"))
    from test_samples import predictor
    from floorplan import zoom

    run, step = predictor(ckpt)
    if zooms:                                 # one pass over the pictures, four ways of reading them
        modes = ("detail", "near") if quick else ("detail", "zoomed", "near", "inside")
        per = {m: [] for m in modes}
        t = time.time()
        items = json.load(open(LIST))["images"][:limit or None]
        for i, it in enumerate(items):
            img = cv2.imread(os.path.join(OUT, it["name"] + ".png"))
            truth = (cv2.imread(os.path.join(OUT, it["name"] + "_walls.png"), 0) > 127).astype(np.uint8)
            full = _full(it["name"])
            f = zoom.global_factor(img.shape)
            detail = run(img)
            small = run(cv2.resize(img, (round(img.shape[1] * f), round(img.shape[0] * f)), interpolation=cv2.INTER_AREA))
            labs = {"detail": detail, "near": zoom.fuse(detail, small, f, "near")}
            if not quick:
                labs.update(zoomed=cv2.resize(small, detail.shape[::-1], interpolation=cv2.INTER_NEAREST),
                            inside=zoom.fuse(detail, small, f, "inside"))
            for m in modes:
                per[m].append({"name": it["name"], **judge(img, labs[m], truth, full)})
            if i < SHOW:
                os.makedirs(os.path.join(RESULTS, name), exist_ok=True)
                for m in ("detail", "near"):
                    show = img.copy()
                    show[truth > 0] = (0.5 * show[truth > 0] + (0, 110, 0)).astype(np.uint8)
                    sel = np.isin(labs[m], (1, 5))
                    show[sel] = (0.4 * show[sel] + (0, 0, 150)).astype(np.uint8)
                    cv2.imwrite(os.path.join(RESULTS, name, f"{it['name']}_{m}.jpg"), cv2.resize(show, None, fx=0.4, fy=0.4))
            print(f"\r{i + 1}/{len(items)}  {time.time() - t:.0f} s", end="", flush=True)
        print()
        for m in modes:
            mean = _mean(per[m])
            json.dump({"ckpt": ckpt, "step": step, "pictures": len(per[m]), "mean": mean, "rows": per[m]},
                      open(os.path.join(RESULTS, f"{name}_{m}.json"), "w"), indent=1)
            print(f"{name}_{m}: {_say(mean)}")
        return
    rows, t = [], time.time()
    items = json.load(open(LIST))["images"][:limit or None]
    for i, it in enumerate(items):
        img = cv2.imread(os.path.join(OUT, it["name"] + ".png"))
        truth = (cv2.imread(os.path.join(OUT, it["name"] + "_walls.png"), 0) > 127).astype(np.uint8)
        lab = run(img)
        rows.append({"name": it["name"], **judge(img, lab, truth, _full(it["name"]))})
        if i < SHOW:
            os.makedirs(os.path.join(RESULTS, name), exist_ok=True)
            show = img.copy()
            show[truth > 0] = (0.5 * show[truth > 0] + (0, 110, 0)).astype(np.uint8)      # main walls: green
            show[np.isin(lab, (1, 5))] = (0.4 * show[np.isin(lab, (1, 5))] + (0, 0, 150)).astype(np.uint8)  # model: red
            cv2.imwrite(os.path.join(RESULTS, name, it["name"] + ".jpg"), cv2.resize(show, None, fx=0.4, fy=0.4))
        print(f"\r{i + 1}/{len(items)}  {time.time() - t:.0f} s", end="", flush=True)
    mean = _mean(rows)
    os.makedirs(RESULTS, exist_ok=True)
    json.dump({"ckpt": ckpt, "step": step, "pictures": len(rows), "mean": mean, "rows": rows},
              open(os.path.join(RESULTS, name + ".json"), "w"), indent=1)
    print(f"\n{name} (step {step}, {len(rows)} pictures): {_say(mean)}")


def table():
    for f in sorted(os.listdir(RESULTS)):
        if f.endswith(".json"):
            r = json.load(open(os.path.join(RESULTS, f)))
            m = r["mean"]
            print(f"{f[:-5]:<20} step {str(r['step']):>7}  pictures {r['pictures']:>3}  {_say(m)}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["make", "labels", "score", "table"])
    ap.add_argument("--ckpt")
    ap.add_argument("--name")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--zooms", action="store_true", help="also the zoomed-out reading and the two ways of joining them")
    ap.add_argument("--quick", action="store_true", help="for trials and copies during training: the first 30 plans, "
                                                         "full detail and two-zoom only (~4 min); the 100 decide the final model")
    a = ap.parse_args()
    if a.what == "make":
        make(a.workers)
    elif a.what == "labels":
        labels(a.workers)
    elif a.what == "score":
        score(a.ckpt, a.name, 30 if a.quick and not a.limit else a.limit, a.zooms or a.quick, a.quick)
    else:
        table()
