"""Test a model checkpoint on the user's complex drawings in "Sample images" (TEST ONLY: never used for training).

No hand labels exist for these drawings yet, so there is no true accuracy number. What this gives:
  * a side-by-side picture per drawing: run 6 (left) and the tested checkpoint (right), class colours over the drawing
  * label-free checks per drawing:
      ink_on_wall   share of predicted wall pixels that lie on drawn ink (wall on blank paper = a made-up wall)
      wall_pct      share of the drawing's area predicted as wall
      long_lines    share of long straight drawn strokes (likely walls) that the model marks wall/door/window
      ap, rf_dev    number of antenna/AP and RF-device blobs found; equip_pct = equipment area share
These are proxies. The pictures are the real judgement.

Two steps (two Python environments):
    # 1. once: PDF pages and images -> PNG at 200 dpi, as the app's importer reads them (worker venv has pypdfium2)
    worker/.venv/Scripts/python.exe train/test_samples.py render
    # 2. any time, also while training runs (train venv, GPU)
    train/.venv/Scripts/python.exe train/test_samples.py test --ckpt train/runs/run7/best.pt --name run7_best
The run 6 reference is computed once and cached. Output: train/runs/sample_test/<name>/ (git-ignored).
"""
import argparse
import glob
import json
import os
import sys
import time

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SAMPLES = os.path.join(ROOT, "Sample images")
OUT = os.path.join(HERE, "runs", "sample_test")
PAGES = os.path.join(OUT, "pages")
MAX_SIDE = 8000          # the importer's model path keeps drawings up to this size
TILE, OVERLAP = 1536, 160   # same tiling as worker/floorplan/model.py
PALETTE = {1: (40, 40, 40), 2: (0, 140, 255), 3: (255, 160, 0), 4: (210, 235, 210), 5: (0, 0, 200), 6: (200, 0, 200),
           7: (60, 120, 180), 8: (120, 200, 255), 11: (0, 160, 0), 14: (180, 60, 220), 15: (130, 130, 255),
           16: (160, 120, 0), 17: (0, 200, 200)}
WALL, DOOR, WINDOW, COLUMN, AP, RF, EQUIP = 1, 2, 3, 5, 6, 16, 17


def render():
    import pypdfium2 as pdfium
    os.makedirs(PAGES, exist_ok=True)
    for f in sorted(os.listdir(SAMPLES)):
        src, stem = os.path.join(SAMPLES, f), os.path.splitext(f)[0][:60]
        ext = os.path.splitext(f)[1].lower()
        if ext == ".pdf":
            doc = pdfium.PdfDocument(src)
            for i in range(len(doc)):
                img = doc[i].render(scale=200 / 72).to_numpy()[:, :, :3]   # RGB
                img = cv2.cvtColor(img, cv2.COLOR_RGB2BGR)
                save(img, f"{stem}_p{i + 1}")
        elif ext in (".png", ".jpg", ".jpeg"):
            img = cv2.imread(src, cv2.IMREAD_COLOR)
            if img is not None:
                save(img, stem)
    print("pages in", PAGES)


def save(img, name):
    h, w = img.shape[:2]
    f = min(1.0, MAX_SIDE / max(h, w))
    if f < 1:
        img = cv2.resize(img, (round(w * f), round(h * f)), interpolation=cv2.INTER_AREA)
    cv2.imwrite(os.path.join(PAGES, name + ".png"), img)
    print(f"  {name}  {img.shape[1]}x{img.shape[0]}")


def predictor(ckpt):
    import torch
    sys.path.insert(0, HERE)
    import train_seg
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    ck = torch.load(ckpt, map_location="cpu", weights_only=False)
    if "n_classes" not in ck:       # last.pt and its copies keep only weights and state: the run's best.pt has the rest
        here = os.path.dirname(os.path.abspath(ckpt))
        for meta in (os.path.join(here, "best.pt"), os.path.join(os.path.dirname(here), "best.pt")):
            if os.path.isfile(meta):
                info = torch.load(meta, map_location="cpu", weights_only=False)
                ck = {**{k: v for k, v in info.items() if k not in ("model", "step", "score")}, **ck}
                break
    n = ck.get("n_classes", len(train_seg.CLASSES))
    extra = (1 if ck.get("centreline") else 0) + (1 if ck.get("junction_head") else 0) + (1 if ck.get("boundary_head") else 0)
    model = train_seg.make_model(ck.get("encoder", "resnet34"), n + extra)
    model.load_state_dict(ck["model"])
    model = model.to(dev).eval().to(memory_format=torch.channels_last)

    def run(img):
        return train_seg.predict(model, img, dev, n_classes=n)

    def tiled(img):
        h, w = img.shape[:2]
        if max(h, w) <= 2400:
            return run(img)
        out = np.zeros((h, w), np.uint8)
        step = TILE - 2 * OVERLAP
        for y0 in range(0, max(1, h - 2 * OVERLAP), step):
            for x0 in range(0, max(1, w - 2 * OVERLAP), step):
                ty, tx = max(0, min(y0, h - TILE)), max(0, min(x0, w - TILE))
                lab = run(img[ty:ty + TILE, tx:tx + TILE])
                ky0 = 0 if ty == 0 else OVERLAP
                kx0 = 0 if tx == 0 else OVERLAP
                ky1 = lab.shape[0] if ty + lab.shape[0] >= h else lab.shape[0] - OVERLAP
                kx1 = lab.shape[1] if tx + lab.shape[1] >= w else lab.shape[1] - OVERLAP
                out[ty + ky0:ty + ky1, tx + kx0:tx + kx1] = lab[ky0:ky1, kx0:kx1]
        return out
    return tiled, ck.get("step") or ck.get("state", {}).get("step")


def ink_of(img):
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    t, _ = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    return g < min(t, 235)


def long_lines(ink):
    """Long straight horizontal/vertical drawn strokes: where walls usually are (also frames, dimension lines)."""
    k = max(40, min(ink.shape) // 40)
    m = ink.astype(np.uint8)
    hl = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (k, 1)))
    vl = cv2.morphologyEx(m, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, k)))
    return (hl | vl) > 0


def blobs(mask, min_area):
    n, _, st, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8), 8)
    return int(sum(1 for i in range(1, n) if st[i, cv2.CC_STAT_AREA] >= min_area))


def checks(img, lab):
    ink = ink_of(img)
    near_ink = cv2.dilate(ink.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    wall = np.isin(lab, (WALL, COLUMN))
    lines = long_lines(ink)
    struct = cv2.dilate(np.isin(lab, (WALL, COLUMN, DOOR, WINDOW)).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    a = lab.size
    return {
        "ink_on_wall": round(float((wall & near_ink).sum() / max(wall.sum(), 1)), 3),
        "wall_pct": round(100 * float(wall.sum() / a), 2),
        "long_lines": round(float((lines & struct).sum() / max(lines.sum(), 1)), 3),
        "ap": blobs(lab == AP, 20),
        "rf_dev": blobs(lab == RF, 20),
        "equip_pct": round(100 * float((lab == EQUIP).sum() / a), 2),
    }


def paint(img, lab, alpha=0.55):
    col = img.copy()
    for c, bgr in PALETTE.items():
        if c == 4:
            continue    # floor left uncoloured: the drawing stays readable
        col[lab == c] = bgr
    keep = (lab != 0) & (lab != 4)
    out = img.copy()
    out[keep] = (alpha * col[keep] + (1 - alpha) * img[keep]).astype(np.uint8)
    return out


def side_by_side(img, ref, lab, title_l, title_r, max_w=3600):
    a, b = paint(img, ref), paint(img, lab)
    gap = np.full((img.shape[0], 12, 3), 255, np.uint8)
    pic = np.hstack([a, gap, b])
    f = min(1.0, max_w / pic.shape[1])
    pic = cv2.resize(pic, (round(pic.shape[1] * f), round(pic.shape[0] * f)), interpolation=cv2.INTER_AREA)
    bar = np.full((60, pic.shape[1], 3), 255, np.uint8)
    half = pic.shape[1] // 2
    cv2.putText(bar, title_l, (10, 42), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)
    cv2.putText(bar, title_r, (half + 10, 42), cv2.FONT_HERSHEY_SIMPLEX, 1.2, (0, 0, 0), 2)
    return np.vstack([bar, pic])


def test(ckpt, name, ref_ckpt):
    pages = sorted(glob.glob(os.path.join(PAGES, "*.png")))
    if not pages:
        sys.exit("no pages: run the 'render' step first (worker venv)")
    ref_dir = os.path.join(OUT, "_run6_labels")
    os.makedirs(ref_dir, exist_ok=True)
    out = os.path.join(OUT, name)
    os.makedirs(out, exist_ok=True)
    ref_pred = None
    pred, step = predictor(ckpt)
    rows, t0 = [], time.time()
    for p in pages:
        stem = os.path.splitext(os.path.basename(p))[0]
        img = cv2.imread(p, cv2.IMREAD_COLOR)
        rp = os.path.join(ref_dir, stem + ".png")
        if os.path.exists(rp):
            ref = cv2.imread(rp, cv2.IMREAD_GRAYSCALE)
        else:
            if ref_pred is None:
                ref_pred, _ = predictor(ref_ckpt)
            ref = ref_pred(img)
            cv2.imwrite(rp, ref)
        lab = pred(img)
        r6, rn = checks(img, ref), checks(img, lab)
        rows.append({"drawing": stem, "run6": r6, name: rn})
        cv2.imwrite(os.path.join(out, stem + ".jpg"),
                    side_by_side(img, ref, lab, "run 6", f"{name} (step {step})"), [cv2.IMWRITE_JPEG_QUALITY, 85])
        print(f"{stem[:44]:44s} run6 ink {r6['ink_on_wall']:.2f} lines {r6['long_lines']:.2f} ap {r6['ap']:3d} | "
              f"{name} ink {rn['ink_on_wall']:.2f} lines {rn['long_lines']:.2f} ap {rn['ap']:3d} rf {rn['rf_dev']:3d} "
              f"equip {rn['equip_pct']:.1f}%", flush=True)
    json.dump({"ckpt": ckpt, "step": step, "rows": rows}, open(os.path.join(out, "summary.json"), "w"), indent=1)
    print(f"done in {time.time() - t0:.0f} s -> {out}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("what", choices=["render", "test"])
    ap.add_argument("--ckpt", default=os.path.join(HERE, "runs", "run7", "best.pt"))
    ap.add_argument("--name", default="run7_best")
    ap.add_argument("--ref", default=os.path.join(HERE, "runs", "run6", "best.pt"), help="reference model (run 6)")
    a = ap.parse_args()
    render() if a.what == "render" else test(a.ckpt, a.name, a.ref)
