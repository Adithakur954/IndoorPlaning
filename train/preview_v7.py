"""Run 7 preview: a few v7 drawings, each saved as the drawing (full size) and drawing | labels | centre-lines.

    python -I train/preview_v7.py --out train/samples_v7_preview --themes das,c_hospital,c_plant,sheet5,zoom,das_zoom

The folder is emptied first: one preview set at a time, never stacked.
"""
import argparse
import os
import sys

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import make_dataset_v6 as v6  # noqa: E402
import make_dataset_v7 as v7  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "samples_v7_preview"))
    ap.add_argument("--themes", default="c_parking,c_office,das,sheet5,zoom,das_zoom")
    ap.add_argument("--seed", type=int, default=7_100_000)
    ap.add_argument("--small-ratio", type=float, default=0.0, help="share of very small pictures (dataset: 0.55)")
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    for f in os.listdir(a.out):   # replace the previous preview set
        if f.endswith(("_drawing.png", "_labels.png")):
            os.remove(os.path.join(a.out, f))
    for i, theme in enumerate(a.themes.split(",")):
        for attempt in range(12):
            img, mask, lines, meta, gt, rng = v7._make(a.seed + i * 1009 + attempt * 7_777_777, a.small_ratio, theme)
            problem = v6.check(mask, lines, gt)
            # the preview shows readable sizes (the dataset also has much smaller pictures)
            if not problem and (theme.startswith("sheet") or max(img.shape[:2]) >= 1500) and \
                    (not theme.startswith("das") or (mask == 6).any()):
                break
        name = f"{i + 1}_{theme}"
        cv2.imwrite(os.path.join(a.out, name + "_drawing.png"), img)
        ov = (img * 0.35 + 165).astype(np.uint8)
        ov[lines > 0] = (0, 0, 255)
        cv2.imwrite(os.path.join(a.out, name + "_labels.png"), np.hstack([v6.colour(mask), ov]))
        print(f"{name}: {img.shape[1]}x{img.shape[0]} rooms {len(gt['rooms'])} doors {len(gt['doors'])} "
              f"windows {len(gt['windows'])} wall px {meta['wall_px']} damage {meta.get('damage')} check {problem}")


if __name__ == "__main__":
    main()
