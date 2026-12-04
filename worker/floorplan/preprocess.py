"""Loading, size normalisation, deskew and ink extraction."""
from __future__ import annotations

import math
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np


@dataclass
class Prepared:
    gray: np.ndarray          # uint8, deskewed, size-normalised
    ink: np.ndarray           # uint8 0/255, dark pixels without 1-px speckle
    ink_fine: np.ndarray      # uint8 0/255, all dark pixels
    ink_symbol: np.ndarray    # uint8 0/255, lighter threshold: thin, faint symbols (door arcs, glazing)
    scale_to_original: float  # pixels of `gray` per pixel of the input image
    deskew_deg: float         # rotation applied (degrees, counter-clockwise)
    original_size: tuple[int, int]  # (width, height) of the input
    page_count: int = 1


class PageError(ValueError):
    """A page that the document does not have (never replaced by another page)."""


ROTATIONS = {0: None, 90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}


def check_page(page, count: int) -> int:
    """The 0-based page index, or PageError when the document has no such page."""
    if isinstance(page, bool) or not isinstance(page, int):
        try:
            page = int(page) if float(page) == int(float(page)) else None
        except (TypeError, ValueError):
            page = None
    if page is None or page < 0 or page >= count:
        raise PageError(f"page {page if page is None else page + 1} does not exist: "
                        f"the document has {count} page{'s' if count != 1 else ''}")
    return page


def rotate_quarter(img: np.ndarray, rotate) -> np.ndarray:
    """Turns a drawing scanned on its side by 0, 90, 180 or 270 degrees (clockwise)."""
    try:
        code = ROTATIONS[int(rotate or 0) % 360]
    except (KeyError, TypeError, ValueError):
        raise ValueError("rotation must be 0, 90, 180 or 270 degrees") from None
    return img if code is None else cv2.rotate(img, code)


def page_count(path: str | Path) -> int:
    path = Path(path)
    if path.suffix.lower() != ".pdf":
        return 1
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(str(path))
    try:
        return len(pdf)
    finally:
        pdf.close()


def load_image(path: str | Path, page: int = 0, pdf_dpi: int = 200, rotate: int = 0) -> tuple[np.ndarray, int]:
    """Returns (BGR image, number of pages). PDFs are rendered with pypdfium2.
    A page the document does not have raises PageError: another page is never used instead."""
    path = Path(path)
    ext = path.suffix.lower()
    if ext == ".pdf":
        import pypdfium2 as pdfium

        pdf = pdfium.PdfDocument(str(path))
        try:
            count = len(pdf)
            bitmap = pdf[check_page(page, count)].render(scale=pdf_dpi / 72.0)
            rgb = np.asarray(bitmap.to_pil().convert("RGB"))
        finally:
            pdf.close()
        return rotate_quarter(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), rotate), count
    check_page(page, 1)
    # PIL handles EXIF rotation and odd formats; OpenCV then takes over
    from PIL import Image, ImageOps

    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        return rotate_quarter(cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR), rotate), 1


def page_thumbnails(path: str | Path, out_dir: str | Path, max_side: int = 220, limit: int = 200) -> list[dict]:
    """A small PNG of every page (thumb-<n>.png, n from 0) and each page's size, for choosing pages."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    path = Path(path)
    pages: list[dict] = []
    if path.suffix.lower() != ".pdf":
        img, _ = load_image(path)
        small = _fit(img, max_side)
        cv2.imwrite(str(out / "thumb-0.png"), small)
        return [{"page": 0, "width": small.shape[1], "height": small.shape[0], "widthPt": None, "heightPt": None}]
    import pypdfium2 as pdfium

    pdf = pdfium.PdfDocument(str(path))
    try:
        for i in range(min(len(pdf), limit)):
            page = pdf[i]
            w_pt, h_pt = page.get_size()
            bitmap = page.render(scale=max_side / max(w_pt, h_pt, 1.0))
            img = cv2.cvtColor(np.asarray(bitmap.to_pil().convert("RGB")), cv2.COLOR_RGB2BGR)
            cv2.imwrite(str(out / f"thumb-{i}.png"), img)
            pages.append({"page": i, "width": img.shape[1], "height": img.shape[0],
                          "widthPt": round(w_pt, 2), "heightPt": round(h_pt, 2)})
    finally:
        pdf.close()
    return pages


def _fit(img: np.ndarray, max_side: int) -> np.ndarray:
    h, w = img.shape[:2]
    k = max_side / max(h, w)
    return img if k >= 1 else cv2.resize(img, (max(1, round(w * k)), max(1, round(h * k))), interpolation=cv2.INTER_AREA)


def normalise_size(img: np.ndarray, max_side: int = 4000, min_side: int = 1500) -> tuple[np.ndarray, float]:
    """Brings the drawing to a workable size. Large drawings are shrunk; small
    ones (under 1500 px) are enlarged up to 3x so a thin partition is still several pixels wide.
    Returns (image, factor of the working image to the input)."""
    h, w = img.shape[:2]
    longest = max(h, w)
    if longest > max_side:
        factor = max_side / longest
        return cv2.resize(img, (round(w * factor), round(h * factor)), interpolation=cv2.INTER_AREA), factor
    if longest < min_side:
        factor = min(3.0, 2400 / longest)
        return cv2.resize(img, (round(w * factor), round(h * factor)), interpolation=cv2.INTER_CUBIC), factor
    return img, 1.0


def _ink(gray: np.ndarray) -> np.ndarray:
    """Dark strokes on a light background (Otsu, then a local check for plans
    with uneven lighting or a coloured background)."""
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    otsu, ink = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    # Otsu on a mostly white page can pick a high cut: keep only clearly dark
    cut = min(otsu, 170)
    _, ink = cv2.threshold(blur, cut, 255, cv2.THRESH_BINARY_INV)
    if ink.mean() > 127:  # light strokes on a dark page: invert
        ink = cv2.bitwise_not(ink)
    return ink


def estimate_skew_deg(gray: np.ndarray) -> float:
    """Dominant line angle modulo 90 degrees, from long straight lines."""
    edges = cv2.Canny(gray, 60, 160)
    h, w = gray.shape
    lines = cv2.HoughLinesP(
        edges, 1, math.pi / 720, threshold=80,
        minLineLength=int(0.08 * min(h, w)), maxLineGap=8,
    )
    if lines is None:
        return 0.0
    angles, weights = [], []
    for x1, y1, x2, y2 in np.asarray(lines).reshape(-1, 4):
        length = math.hypot(x2 - x1, y2 - y1)
        a = math.degrees(math.atan2(y2 - y1, x2 - x1))
        a = (a + 45) % 90 - 45  # into [-45, 45)
        angles.append(a)
        weights.append(length)
    angles, weights = np.array(angles), np.array(weights)
    # weighted median
    order = np.argsort(angles)
    cum = np.cumsum(weights[order])
    return float(angles[order][np.searchsorted(cum, cum[-1] / 2)])


def rotate_keep(img: np.ndarray, deg: float, fill: int) -> np.ndarray:
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), deg, 1.0)
    return cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_CONSTANT, borderValue=fill)


def prepare(path: str | Path, *, max_side: int = 4000, deskew: bool = True,
            page: int = 0, pdf_dpi: int = 200, aspect_y: float = 1.0, rotate: int = 0) -> tuple[Prepared, np.ndarray]:
    """Returns (Prepared, colour image after deskew/resize for overlays)."""
    img, pages = load_image(path, page=page, pdf_dpi=pdf_dpi, rotate=rotate)
    original_size = (img.shape[1], img.shape[0])
    if abs(aspect_y - 1.0) > 0.005:   # a stretched picture: make its pixels square (see printed_scale)
        img = cv2.resize(img, (img.shape[1], max(8, round(img.shape[0] * aspect_y))),
                         interpolation=cv2.INTER_AREA if aspect_y < 1 else cv2.INTER_CUBIC)
    img, factor = normalise_size(img, max_side)
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    # contrast: stretch so faint plans still threshold sensibly
    lo, hi = np.percentile(gray, (1, 99))
    if hi - lo > 20:
        gray = np.clip((gray.astype(np.float32) - lo) * 255.0 / (hi - lo), 0, 255).astype(np.uint8)
    angle = 0.0
    if deskew:
        angle = estimate_skew_deg(gray)
        if abs(angle) >= 0.25:
            gray = rotate_keep(gray, angle, 255)
            img = rotate_keep(img, angle, 255)
        else:
            angle = 0.0
    ink_fine = _ink(gray)
    _, ink_symbol = cv2.threshold(cv2.GaussianBlur(gray, (3, 3), 0), 205, 255, cv2.THRESH_BINARY_INV)
    # speckle: single-pixel noise (thin 1-px symbols stay in ink_fine)
    ink = cv2.morphologyEx(ink_fine, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
    return Prepared(gray=gray, ink=ink, ink_fine=ink_fine, ink_symbol=ink_symbol, scale_to_original=factor, deskew_deg=angle,
                    original_size=original_size, page_count=pages), img
