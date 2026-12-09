"""Drawings and worker memory for the multi-floor import benchmark.

    python -m tests.bench_building <out_dir> [floors=20]

Writes floor-<n>.png (one synthetic office floor each, 46 x 30 m at 40 px/m),
floor-<n>.jpg (the picture the browser keeps: JPEG quality 85), set-<k>.pdf
(k = 5, 10, 20 floor plans, one per page) and a1-sheet.pdf (one A1 sheet,
841 x 594 mm). Then runs the reconstruction worker on one floor picture and on
the A1 sheet at 200 dpi in a child process, sampling its resident memory every
20 ms, and prints JSON with the paths and the peak memory.
"""
import json
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import cv2
import psutil
from PIL import Image

from floorplan.synthetic import make_office


def peak_run(image: Path, scale: dict, options: dict) -> dict:
    """Wall time and peak resident memory of one `python -m floorplan job.json` run."""
    with tempfile.TemporaryDirectory() as tmp:
        job = Path(tmp) / "job.json"
        job.write_text(json.dumps({"image": str(image), "out_dir": tmp, "scale": scale, "options": options}))
        t = time.perf_counter()
        child = subprocess.Popen([sys.executable, "-m", "floorplan", str(job)], cwd=Path(__file__).resolve().parents[1],
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        peak = 0
        proc = psutil.Process(child.pid)

        def sample():
            nonlocal peak
            while child.poll() is None:
                try:  # the venv python.exe on Windows is a launcher: the interpreter is its child
                    family = [proc, *proc.children(recursive=True)]
                    peak = max(peak, sum(p.memory_info().rss for p in family))
                except psutil.Error:
                    pass
                time.sleep(0.02)

        watcher = threading.Thread(target=sample)
        watcher.start()
        out, err = child.communicate()
        watcher.join()
        line = (out.strip().splitlines() or ["{}"])[-1]
        return {"seconds": round(time.perf_counter() - t, 2), "peakMB": round(peak / 2**20, 1),
                "result": json.loads(line) if line.startswith("{") else {"error": err[-400:]}}


def make(out: Path, floors: int) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    pngs, jpgs, pages = [], [], []
    for i in range(floors):
        img, _ = make_office(seed=i + 1, furniture=i % 2 == 0)
        png, jpg = out / f"floor-{i + 1}.png", out / f"floor-{i + 1}.jpg"
        cv2.imwrite(str(png), img)
        cv2.imwrite(str(jpg), img, [cv2.IMWRITE_JPEG_QUALITY, 85])
        pngs.append(str(png))
        jpgs.append(str(jpg))
        pages.append(Image.fromarray(cv2.cvtColor(img, cv2.COLOR_BGR2RGB)))
    sets = {}
    for k in (5, 10, 20):
        if k <= floors:
            pdf = out / f"set-{k}.pdf"
            pages[0].save(pdf, save_all=True, append_images=pages[1:k], resolution=72)
            sets[k] = str(pdf)
    # one A1 sheet (841 x 594 mm): the office drawn large, saved at 200 dpi so the page is A1
    a1_px = (round(841 / 25.4 * 200), round(594 / 25.4 * 200))
    big = cv2.resize(make_office(seed=3, furniture=True)[0], a1_px, interpolation=cv2.INTER_NEAREST)
    a1 = out / "a1-sheet.pdf"
    Image.fromarray(cv2.cvtColor(big, cv2.COLOR_BGR2RGB)).save(a1, resolution=200)
    options = {"ocr": False, "engine": "auto", "wall_style": "auto"}
    memory = {
        "floorPicture": peak_run(Path(pngs[0]), {"imageWidthM": 46}, options),
        "a1Sheet200dpi": peak_run(a1, {"imageWidthM": 46}, {**options, "pdf_dpi": 200}),
    }
    return {"png": pngs, "jpg": jpgs, "sets": sets, "a1": str(a1), "a1Pixels": a1_px, "memory": memory}


if __name__ == "__main__":
    print(json.dumps(make(Path(sys.argv[1] if len(sys.argv) > 1 else "out/multi-floor-import/bench"),
                          int(sys.argv[2]) if len(sys.argv) > 2 else 20)))
