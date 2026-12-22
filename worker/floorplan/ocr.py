"""Text on the drawing: room labels and dimension text (RapidOCR, local, free)."""
from __future__ import annotations

import logging
import re
import hashlib
import copy

import numpy as np

_ENGINE = None
_DEVICE = "cpu"
_TEXT_CACHE = []

_NUMBER = r"\d{1,3}(?:[.,]\d{1,3})?|\d{3,6}"
_DIM = re.compile(rf"^\s*({_NUMBER})\s*(mm|cm|m)?\s*$", re.IGNORECASE)
_FEET = re.compile(r"^\s*(\d+)\s*['’]\s*-?\s*(\d+(?:\.\d+)?)?\s*[\"”]?\s*$")


def _gpu_params() -> dict:
    """RapidOCR settings for the GPU, by the same rule as the floor-plan model (model.py): the saved device, or the
    GPU when none is saved and this onnxruntime has one. Empty: the CPU."""
    import onnxruntime as ort

    from . import model

    saved = model.saved_device()
    if saved.get("device", "gpu") != "gpu":
        return {}
    gpu = model._gpu_provider(ort, saved.get("provider"))
    if gpu == "DmlExecutionProvider":
        return {"EngineConfig.onnxruntime.use_dml": True}
    return {"EngineConfig.onnxruntime.use_cuda": True} if gpu else {}


def _open(params: dict):
    global _ENGINE, _DEVICE
    from rapidocr import RapidOCR

    logging.getLogger("RapidOCR").setLevel(logging.ERROR)
    _ENGINE = RapidOCR(params=params) if params else RapidOCR()
    _DEVICE = "gpu" if params else "cpu"
    return _ENGINE


def _engine():
    if _ENGINE is None:
        try:
            return _open(_gpu_params())
        except Exception:                    # the GPU cannot be used: the text is read on the CPU
            return _open({})
    return _ENGINE


def device() -> str:
    """Where the text was read in this process: "gpu" or "cpu". onnxruntime can go back to the CPU without an error,
    so the parts that are open are asked what they run on."""
    parts = [getattr(getattr(getattr(_ENGINE, n, None), "session", None), "session", None) for n in ("text_det", "text_rec")]
    used = [p.get_providers()[0] for p in parts if p is not None]
    return "cpu" if "CPUExecutionProvider" in used else _DEVICE


def _recognise(gray: np.ndarray):
    engine = _engine()
    try:
        return engine(gray)
    except Exception:
        if _DEVICE != "gpu":
            raise
        return _open({})(gray)               # the GPU failed on this drawing: the CPU reads it, and the rest


def parse_dimension(text: str) -> tuple[float, str] | None:
    """(metres, how sure) for text such as '5.20 m', '4200', '12\\'-6\"'."""
    m = _FEET.match(text)
    if m:
        feet, inches = float(m.group(1)), float(m.group(2) or 0)
        return (feet * 12 + inches) * 0.0254, "feet-inches"
    m = _DIM.match(text.replace(" ", ""))
    if not m:
        return None
    value = float(m.group(1).replace(",", "."))
    unit = (m.group(2) or "").lower()
    if unit == "mm":
        return value / 1000, "mm"
    if unit == "cm":
        return value / 100, "cm"
    if unit == "m":
        return value, "m"
    # no unit: whole numbers of 3+ digits are almost always millimetres
    if value >= 300 and float(value).is_integer():
        return value / 1000, "assumed mm"
    if value < 100:
        return value, "assumed m"
    return None


def read_text(gray: np.ndarray, min_score: float = 0.5) -> list[dict]:
    key=(gray.shape,min_score,hashlib.blake2b(np.ascontiguousarray(gray).tobytes(),digest_size=16).digest())
    for old, value in _TEXT_CACHE:
        if old==key:
            return copy.deepcopy(value)
    value=_read_text(gray,min_score)
    if not any(t.get("kind")=="error" for t in value):
        _TEXT_CACHE.append((key,copy.deepcopy(value)))
        del _TEXT_CACHE[:-4]
    return value


def _read_text(gray: np.ndarray, min_score: float = 0.5) -> list[dict]:
    """Recognised text with positions in pixels of `gray`."""
    try:
        result = _recognise(gray)
    except Exception as error:  # OCR is optional: the walls do not depend on it
        return [{"kind": "error", "text": str(error)}]
    if result is None or result.boxes is None:
        return []
    out: list[dict] = []
    for box, text, score in zip(result.boxes, result.txts, result.scores):
        score = float(score)
        text = str(text).strip()
        if not text or score < min_score:
            continue
        pts = np.asarray(box, dtype=float)
        x, y = float(pts[:, 0].mean()), float(pts[:, 1].mean())
        h = float(pts[:, 1].max() - pts[:, 1].min())
        w = float(pts[:, 0].max() - pts[:, 0].min())
        entry = {"text": text, "x": x, "y": y, "width": w, "height": h, "score": score,
                 "box": pts.tolist(), "kind": "other"}
        dim = parse_dimension(text)
        letters = sum(c.isalpha() for c in text)
        if dim and letters <= 2:
            entry.update(kind="dimension", metres=dim[0], how=dim[1])
        elif letters >= 3:
            entry["kind"] = "label"
        out.append(entry)
    return out
