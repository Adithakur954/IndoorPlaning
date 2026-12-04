"""Synthetic building drawings for the multi-floor import tests.

    python -m tests.make_building_set <out_dir>

Five floor plans (B1, GF, F1, F2, F3) of one 46 x 30 m office building drawn at
40 px/m, as separate PNG files. F2 is drawn 3 m further right and 3 m lower on
its sheet (as a sheet with a different origin would be), so it has to be
aligned (its sheet is 49 x 33 m). Plus "Tower drawing set.pdf": cover, GF plan, door schedule, F1 plan,
legend, of which only pages 2 and 4 are floor plans. And img_008.png: the GF plan with no size
printed on it (a plain-named scan whose scale has to be set by hand).
"""
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from floorplan.synthetic import PX_PER_M, make_office


def sheet(text: str, size=(1840, 1200)) -> np.ndarray:
    img = np.full((size[1], size[0], 3), 255, np.uint8)
    for i, line in enumerate(text.split("\n")):
        cv2.putText(img, line, (90, 220 + i * 110), cv2.FONT_HERSHEY_SIMPLEX, 2.4, (0, 0, 0), 5)
    return img


def make(out: Path) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    floors = {}
    for name, seed, furniture in [("B1", 11, False), ("GF", 7, True), ("F1", 3, True), ("F2", 5, True), ("F3", 9, False)]:
        img, _ = make_office(seed=seed, furniture=furniture)
        if name == "F2":   # a larger sheet with another origin: the building 3 m right and 3 m down (49 x 33 m sheet)
            pad = int(3 * PX_PER_M)
            img = cv2.copyMakeBorder(img, pad, 0, pad, 0, cv2.BORDER_CONSTANT, value=(255, 255, 255))
        path = out / f"{name}.png" if name != "F1" else out / "First Floor.jpg"
        if path.suffix == ".jpg":
            cv2.imwrite(str(path), img, [cv2.IMWRITE_JPEG_QUALITY, 92])
        else:
            cv2.imwrite(str(path), img)
        floors[name] = str(path)
    pages = [sheet("TOWER A\nARCHITECTURAL SET\nREV 3"), make_office(seed=7)[0], sheet("DOOR SCHEDULE\nD1  900 x 2100\nD2 1200 x 2100"),
             make_office(seed=3)[0], sheet("LEGEND\n--- WALL\n=== WINDOW")]
    pdf = out / "Tower drawing set.pdf"
    pil = [Image.fromarray(cv2.cvtColor(p, cv2.COLOR_BGR2RGB)) for p in pages]
    pil[0].save(pdf, save_all=True, append_images=pil[1:], resolution=72)
    # a plain-named scan with no size printed on it (the dimension lines blanked out): the model reads it
    # in pixels and the scale has to be set by hand
    plain = make_office(seed=7)[0].copy()
    plain[: int(2.2 * PX_PER_M), :] = 255
    plain[:, int(43.6 * PX_PER_M):] = 255
    plain_path = out / "img_008.png"
    cv2.imwrite(str(plain_path), plain)
    corrupt = out / "corrupt.png"
    corrupt.write_bytes(b"\x89PNG\r\n\x1a\nnot really a picture")
    return {"floors": floors, "pdf": str(pdf), "corrupt": str(corrupt), "plain": str(plain_path)}


if __name__ == "__main__":
    import json

    print(json.dumps(make(Path(sys.argv[1] if len(sys.argv) > 1 else "out/multi-floor-import/drawings"))))
