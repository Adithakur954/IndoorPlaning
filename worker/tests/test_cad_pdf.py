"""The advanced import on a CAD PDF: walls, doors and glass from the PDF's own lines and layers."""
import json

import numpy as np
import pytest

from floorplan import cad_pdf
from floorplan.pipeline import reconstruct

M = 40.0                                   # points per metre in the test drawing (1:71)
X0, Y0 = 60.0, 60.0


def _pdf(path, layers, rotate=0, size=(560, 420)):
    """A small PDF by hand: {layer name: drawing operators in metres already turned into points}."""
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"]
    props = " ".join(f"/L{i} {5 + i} 0 R" for i in range(len(layers)))
    objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {size[0]} {size[1]}] /Rotate {rotate} /Contents 4 0 R "
                f"/Resources << /Properties << {props} >> >> >>")
    body = "\n".join(f"/OC /L{i} BDC\n{ops}\nEMC" for i, ops in enumerate(layers.values())) if any(layers) else "\n".join(layers.values())
    objs.append(f"<< /Length {len(body)} >>\nstream\n{body}\nendstream")
    objs += [f"<< /Type /OCG /Name ({n}) >>" for n in layers]
    out, at = b"%PDF-1.5\n", []
    for i, o in enumerate(objs):
        at.append(len(out))
        out += f"{i + 1} 0 obj\n{o}\nendobj\n".encode("latin-1")
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{a:010d} 00000 n \n".encode() for a in at)
    out += f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    path.write_bytes(out)
    return path


def pt(x, y):
    return f"{X0 + x * M:.3f} {Y0 + y * M:.3f}"


def box(x0, y0, x1, y1):
    return f"{pt(x0, y0)} m {pt(x1, y0)} l {pt(x1, y1)} l {pt(x0, y1)} l h S"


def two_rooms():
    """10 x 6 m, a partition at x = 5 with a 0.9 m door (hinge at y = 2), a 2 m window in the south wall."""
    k = 0.5523 * 0.9
    walls = [box(0, 0, 2, 0.2), box(4, 0, 10, 0.2), box(0, 5.8, 10, 6), box(0, 0.2, 0.2, 5.8), box(9.8, 0.2, 10, 5.8),
             box(4.95, 0.2, 5.05, 2), box(4.95, 2.9, 5.05, 5.8)]
    swing = (f"{pt(5, 2)} m {pt(5.9, 2)} l S {pt(5.9, 2)} m {pt(5.9, 2 + k)} {pt(5 + k, 2.9)} {pt(5, 2.9)} c S")
    glass = f"{pt(2, 0.08)} m {pt(4, 0.08)} l S {pt(2, 0.12)} m {pt(4, 0.12)} l S"
    desk = box(1, 3, 2.6, 3.8)
    return "\n".join(walls), swing, glass, desk


def run(pdf, tmp_path, **options):
    ppm = M / 72 * 200                     # points -> pixels at 200 dpi
    return reconstruct(pdf, tmp_path / "out", scale={"pxPerM": ppm * options.pop("factor", 1)},
                       options={"engine": "model", "ocr": False, "reconstruction": "rebuild", **options})


@pytest.mark.parametrize("names,rotate", [
    (("A-WALL", "A-DOOR-SWNG", "A-GLAZ", "I-FURN"), 0),
    (("Partitions", "Doors", "Windows", "Furniture"), 0),
    (("XREF$0$ARCH_WALLS", "XREF$0$ARCH_DOOR", "XREF$0$ARCH_WINDOW", "FURN"), 90),
])
def test_walls_doors_glass_and_rooms_come_from_the_lines(tmp_path, names, rotate):
    walls, swing, glass, desk = two_rooms()
    r = run(_pdf(tmp_path / "p.pdf", dict(zip(names, (walls, swing, glass, desk))), rotate=rotate), tmp_path)
    assert r["engine"] == "cad" and r["readFrom"] == "cad-lines"
    assert len(r["rooms"]) == 2
    assert sum(q["areaM2"] for q in r["rooms"]) == pytest.approx(9.8 * 5.8, rel=0.03)     # between wall centre-lines
    doors = [o for o in r["openings"] if o["kind"] == "door"]
    windows = [o for o in r["openings"] if o["kind"] == "window"]
    assert len(doors) == 1 and doors[0]["widthM"] == pytest.approx(0.9, abs=0.15)
    assert len(windows) == 1 and windows[0]["widthM"] == pytest.approx(2.0, abs=0.15)
    json.dumps(r)


def test_the_users_quarter_turn_moves_the_lines_with_the_picture(tmp_path):
    walls, swing, glass, _ = two_rooms()
    pdf = _pdf(tmp_path / "p.pdf", {"A-WALL": walls, "A-DOOR": swing, "A-GLAZ": glass})
    import cv2

    for turn in (0, 90, 180, 270):
        r = run(pdf, tmp_path, rotate=turn)
        assert len(r["rooms"]) == 2
        ink = cv2.imread(str(tmp_path / "out" / "deskewed.png"), 0) < 200
        near = cv2.dilate(ink.astype(np.uint8), np.ones((21, 21), np.uint8))
        for w in r["walls"]:
            mid = (np.array(w["a"]) + np.array(w["b"])) / 2
            assert near[int(mid[1]), int(mid[0])], (turn, w["a"], w["b"])


def test_without_wall_layers_the_pdf_is_left_to_the_picture_path(tmp_path):
    walls, swing, _, _ = two_rooms()
    cad, why = cad_pdf.read(_pdf(tmp_path / "a.pdf", {"0": walls, "Layer1": swing}))
    assert cad is None and "no layer name" in why
    cad, why = cad_pdf.read(_pdf(tmp_path / "b.pdf", {"A-WALL-IDEN": walls}))
    assert cad is None


def test_layer_names():
    kinds = {"A-WALL-PATT": "wall", "A-DOOR-SWNG": "door", "A-GLAZ-CURT": "glass", "S-COLS": "column", "INTERNAL WALLS": "wall",
             "x|A-WALL": "wall", "A-WALL-IDEN": None, "A-DOOR-HDLN": None, "A-FLOR": None, "0": None, "COLOR": None}
    assert {n: cad_pdf.layer_kind(n) for n in kinds} == kinds
    assert set(cad_pdf.choose_layers(["A-WALL", "A-WALL-C", "A-DOOR"])) == {"A-WALL-C", "A-DOOR"}   # cut lines win
