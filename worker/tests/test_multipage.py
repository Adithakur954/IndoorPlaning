"""Multi-page PDFs and rotated sheets for the multi-floor import.

A drawing set mixes a cover sheet, floor plans and a legend. Each page is read
only when asked for by number; a page the document does not have is an error,
never silently replaced by another page.
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from floorplan.pipeline import reconstruct
from floorplan.preprocess import PageError, load_image, page_count, page_thumbnails
from floorplan.synthetic import make_office

WORKER = Path(__file__).resolve().parents[1]


def _sheet(text: str, size=(1200, 850)) -> np.ndarray:
    img = np.full((size[1], size[0], 3), 255, np.uint8)
    cv2.putText(img, text, (80, size[1] // 2), cv2.FONT_HERSHEY_SIMPLEX, 3, (0, 0, 0), 6)
    return img


def make_drawing_set(folder: Path) -> Path:
    """cover, ground floor, first floor (wider sheet), legend: four pages of different sizes."""
    office, _ = make_office()
    upper, _ = make_office(seed=3, furniture=False)
    upper = cv2.copyMakeBorder(upper, 0, 0, 0, 200, cv2.BORDER_CONSTANT, value=(255, 255, 255))
    pages = [_sheet("COVER"), office, upper, _sheet("LEGEND", (900, 1200))]
    pil = [Image.fromarray(cv2.cvtColor(p, cv2.COLOR_BGR2RGB)) for p in pages]
    path = folder / "set.pdf"
    pil[0].save(path, save_all=True, append_images=pil[1:], resolution=72)
    return path


class MultiPageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp())
        cls.pdf = make_drawing_set(cls.tmp)
        cls.office_size = (make_office()[0].shape[1], make_office()[0].shape[0])

    def test_page_count(self):
        self.assertEqual(page_count(self.pdf), 4)

    def test_each_page_is_read_by_its_number(self):
        sizes = []
        for page in range(4):
            img, count = load_image(self.pdf, page=page, pdf_dpi=72)
            self.assertEqual(count, 4)
            sizes.append((img.shape[1], img.shape[0]))
        self.assertEqual(sizes[1], self.office_size)
        self.assertEqual(sizes[2], (self.office_size[0] + 200, self.office_size[1]))
        self.assertEqual(sizes[3], (900, 1200))

    def test_a_missing_page_is_an_error_not_another_page(self):
        for bad in (4, 99, -1, "x", None, 1.5):
            with self.assertRaises(PageError, msg=bad):
                load_image(self.pdf, page=bad)
        with self.assertRaises(PageError):
            load_image(self.pdf, page=4)
        png = self.tmp / "one.png"
        cv2.imwrite(str(png), _sheet("ONE"))
        with self.assertRaises(PageError):
            load_image(png, page=1)
        self.assertEqual(load_image(png, page=0)[1], 1)

    def test_rotation(self):
        img, _ = load_image(self.pdf, page=1, pdf_dpi=72, rotate=90)
        self.assertEqual((img.shape[1], img.shape[0]), (self.office_size[1], self.office_size[0]))
        img, _ = load_image(self.pdf, page=1, pdf_dpi=72, rotate=180)
        self.assertEqual((img.shape[1], img.shape[0]), self.office_size)
        with self.assertRaises(ValueError):
            load_image(self.pdf, page=1, rotate=45)

    def test_thumbnails_of_every_page(self):
        out = self.tmp / "thumbs"
        pages = page_thumbnails(self.pdf, out, max_side=200)
        self.assertEqual([p["page"] for p in pages], [0, 1, 2, 3])
        for p in pages:
            self.assertLessEqual(max(p["width"], p["height"]), 201)
            self.assertTrue((out / f"thumb-{p['page']}.png").exists())
        self.assertGreater(pages[3]["heightPt"], pages[3]["widthPt"])   # the legend is portrait

    def test_reconstruct_the_chosen_page_only(self):
        result = reconstruct(self.pdf, self.tmp / "p1", scale={"imageWidthM": 46.0},
                             options={"ocr": False, "engine": "classical", "page": 1, "pdf_dpi": 72})
        self.assertEqual(len(result["walls"]), 12)
        self.assertEqual(len(result["rooms"]), 9)
        self.assertTrue(any("page 2 was read" in w for w in result["warnings"]))
        with self.assertRaises(PageError):
            reconstruct(self.pdf, self.tmp / "p9", scale={"imageWidthM": 46.0},
                        options={"ocr": False, "engine": "classical", "page": 9})

    def _cli(self, *args):
        run = subprocess.run([sys.executable, "-m", "floorplan", *map(str, args)], cwd=WORKER,
                             capture_output=True, text=True, timeout=120)
        return run.returncode, json.loads(run.stdout.strip().splitlines()[-1])

    def test_cli_preview_and_thumbs(self):
        code, info = self._cli("preview", self.pdf, self.tmp / "pv.png", "--page", 3)
        self.assertEqual(code, 0)
        self.assertEqual((info["page"], info["pages"]), (3, 4))
        self.assertGreater(info["originalHeight"], info["originalWidth"])
        code, info = self._cli("preview", self.pdf, self.tmp / "bad.png", "--page", 4)
        self.assertEqual(code, 1)
        self.assertEqual(info["status"], "failed")
        self.assertIn("does not exist", info["error"])
        self.assertFalse((self.tmp / "bad.png").exists())
        code, info = self._cli("thumbs", self.pdf, self.tmp / "t2", "--max-side", 120)
        self.assertEqual(code, 0)
        self.assertEqual(info["pages"], 4)
        self.assertEqual(len(info["thumbnails"]), 4)


if __name__ == "__main__":
    unittest.main()
