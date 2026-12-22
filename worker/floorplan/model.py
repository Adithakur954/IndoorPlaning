"""Learned floor-plan segmentation (U-Net, ONNX) used in place of the colour/ink heuristics.

The network labels every pixel: 0 background, 1 wall, 2 door, 3 window, 4 floor, 5 column, 6 AP marker (a Wi-Fi
symbol) and, from run5 on, 7 desk, 8 chair, 9 table, 10 sofa, 11 plant, 12 pod/booth, 13 storage, and from run6 on
14 stairs and 15 void (hatched / filled areas that are not wall: shafts, risers, open to sky). Run4 had 7 classes;
the file in use is chosen by MODEL_NAME below, and the wall/door/window/column/AP stage works with all of them (stairs
and voids are never wall ink). Run6 was trained on the dataset_v6 mix (hard cases: dense CAD and RF exports, low
resolution, hatched voids, overlays) with a connectivity loss; see train/README.md. It was trained from scratch on synthetic plans (see train/ and train/LICENSES.md) and runs
through onnxruntime, so the worker needs no PyTorch. Everything after the mask (wall lines, openings, rooms,
scale) is the existing geometry code.

Device: the GPU or the CPU is chosen ONCE (at install, or the first time the service starts) by
`python -m floorplan device detect`, which tries the GPU with a real model run and saves the answer in the
device file (FLOORPLAN_DEVICE_FILE, default worker/device.json). Every run then opens the model directly on
the saved device: nothing is tried first. Only when the saved GPU really fails (driver change, out of memory)
does that run go on on the CPU, and the result says so. FLOORPLAN_DEVICE=gpu|cpu overrides the file.
GPU builds: onnxruntime-directml on Windows (integrated and dedicated GPUs), onnxruntime-gpu (CUDA) on Linux.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

import cv2
import numpy as np

# Run 7 (18 classes: + 16 RF device, 17 equipment) read simple drawings worse and is not used; FLOORPLAN_MODEL overrides.
MODEL_NAME = "floorplan_unet_run6.onnx"
MODEL_PATH = Path(os.environ.get("FLOORPLAN_MODEL", Path(__file__).resolve().parents[1] / "models" / MODEL_NAME))
CLASSES = ["background", "wall", "door", "window", "floor", "column", "ap",
           "desk", "chair", "table", "sofa", "plant", "pod", "storage", "stairs", "void", "rf_device", "equipment"]
WALL, DOOR, WINDOW, FLOOR, COLUMN, AP = 1, 2, 3, 4, 5, 6
DESK, CHAIR, TABLE, SOFA, PLANT, POD, STORAGE = 7, 8, 9, 10, 11, 12, 13
STAIRS, VOID = 14, 15
MODEL_MAX_SIDE = 2400      # the network was trained on images up to this size; larger ones are scaled down

_session = None
_device: dict = {}
GPU_PROVIDERS = ("CUDAExecutionProvider", "DmlExecutionProvider")   # in this order of preference
CPU = "CPUExecutionProvider"
DEVICE_FILE = Path(os.environ.get("FLOORPLAN_DEVICE_FILE", Path(__file__).resolve().parents[1] / "device.json"))


def saved_device() -> dict:
    """The device chosen at install / first start: {"device": "gpu"|"cpu", "provider", ...}, or {} if none yet."""
    forced = os.environ.get("FLOORPLAN_DEVICE", "").strip().lower()
    if forced in ("gpu", "cpu"):
        return {"device": forced, "source": "FLOORPLAN_DEVICE"}
    try:
        data = json.loads(DEVICE_FILE.read_text(encoding="utf-8"))
        return data if data.get("device") in ("gpu", "cpu") else {}
    except (OSError, ValueError):
        return {}


def _options(ort, provider: str):
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, (os.cpu_count() or 4) - 2)
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    options.log_severity_level = 3          # no warnings about shape ops kept on the CPU
    if provider == "DmlExecutionProvider":  # DirectML needs these
        options.enable_mem_pattern = False
        options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    return options


def _open(ort, provider: str):
    entry = (provider, {"performance_preference": "high_performance"}) if provider == "DmlExecutionProvider" else provider
    providers = [entry] if provider == CPU else [entry, CPU]
    return ort.InferenceSession(str(MODEL_PATH), _options(ort, provider), providers=providers)


def _gpu_provider(ort, wanted: str | None = None) -> str | None:
    have = ort.get_available_providers()
    if wanted in have and wanted in GPU_PROVIDERS:
        return wanted
    return next((p for p in GPU_PROVIDERS if p in have), None)


def available() -> bool:
    if not MODEL_PATH.exists():
        return False
    try:
        import onnxruntime  # noqa: F401
    except ImportError:
        return False
    return True


def _get_session():
    """The model on the saved device (no trial: the choice was made once, see saved_device)."""
    global _session, _device
    if _session is None:
        import onnxruntime as ort

        saved = saved_device()
        gpu = _gpu_provider(ort, saved.get("provider")) if saved.get("device", "gpu") == "gpu" else None
        if saved and saved.get("device") == "gpu" and not gpu:
            _device = {"device": "cpu", "provider": CPU, "fallback": "the saved GPU is not available in this onnxruntime build"}
        if gpu:
            try:
                _session = _open(ort, gpu)
                _device = {"device": "gpu", "provider": gpu, "name": saved.get("name")}
            except Exception as error:  # the GPU went away (driver change): this run goes on on the CPU
                _device = {"device": "cpu", "provider": CPU, "fallback": f"GPU could not start: {error}"[:300]}
        if _session is None:
            _session = _open(ort, CPU)
            _device = {"device": "cpu", "provider": CPU, **{k: v for k, v in _device.items() if k == "fallback"}}
    return _session


def device_info() -> dict:
    """Which device ran the model in this process: {"device", "provider", "name"?, "fallback"?}."""
    return dict(_device)


def _to_cpu(reason: str):
    """A GPU run failed (e.g. out of GPU memory on a huge drawing): the rest of this run uses the CPU."""
    global _session, _device
    import onnxruntime as ort

    _session = _open(ort, CPU)
    _device = {"device": "cpu", "provider": CPU, "fallback": reason[:300]}


def detect(out: Path | None = None, *, force: str | None = None) -> dict:
    """Choose the device once and save it: the GPU when a real model run works on it, else the CPU.
    force="cpu" or "gpu" saves that choice (gpu still checked to work)."""
    import onnxruntime as ort

    out = Path(out) if out else DEVICE_FILE
    x = np.zeros((1, 3, 512, 512), np.float32)
    record = {"device": "cpu", "provider": CPU, "available": ort.get_available_providers(),
              "onnxruntime": ort.__version__, "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%S")}
    gpu = _gpu_provider(ort) if force != "cpu" else None
    if gpu:
        try:
            session = _open(ort, gpu)
            if session.get_providers()[0] != gpu:
                raise RuntimeError(f"{gpu} did not take the model")
            session.run(None, {"image": x})
            t = time.perf_counter()
            session.run(None, {"image": x})
            gpu_s = time.perf_counter() - t
            record.update({"device": "gpu", "provider": gpu, "runSeconds512": round(gpu_s, 4), "name": _gpu_name()})
        except Exception as error:
            record["gpuError"] = str(error)[:300]
    elif force == "gpu":
        record["gpuError"] = "no GPU build of onnxruntime is installed (onnxruntime-directml or onnxruntime-gpu)"
    if force:
        record["chosenBy"] = "user"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(record, indent=2), encoding="utf-8")
    return record


def _gpu_name() -> str | None:
    """The display adapter's name (Windows), for the record only."""
    if os.name != "nt":
        return None
    try:
        import subprocess

        text = subprocess.run(["powershell", "-NoProfile", "-Command",
                               "(Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1).Name"],
                              capture_output=True, text=True, timeout=10, creationflags=0x08000000).stdout.strip()
        return text or None
    except Exception:
        return None


def _classes_in_model() -> int:
    return int(_get_session().get_outputs()[0].shape[1])


def info_classes() -> int:
    """Number of classes of the model in use: 16 up to run 6, 18 (RF devices, equipment) from run 7."""
    return _classes_in_model()


def info() -> dict:
    return {"name": MODEL_PATH.name, "classes": CLASSES[: _classes_in_model()], "sizeMB": round(MODEL_PATH.stat().st_size / 1e6, 1)}


TILE = 1536               # drawings larger than MODEL_MAX_SIDE are read at full resolution in tiles of this size
TILE_OVERLAP = 160         # each tile keeps only its centre; the overlap hides the tile edges
_cache: list[tuple[bytes, np.ndarray, dict]] = []   # the last few label maps (Auto reads one drawing several times)
# Models exported with a 2nd output "aux" (run 7 preset E, train/export_onnx.py --aux) also give two maps per pixel:
# wall centre-line and label boundary probability (uint8 0-255, shape 2 x h x w). Kept per drawing beside the labels;
# a model without that output (run 6) gives none and nothing changes for it.
_aux_store: dict[bytes, np.ndarray] = {}
_last_aux: np.ndarray | None = None


def last_aux() -> np.ndarray | None:
    """The centre-line / boundary maps of the drawing segment() read last, or None (model has no aux output)."""
    return _last_aux


def _run(img: np.ndarray, aux_sink: list | None = None) -> np.ndarray:
    ih, iw = img.shape[:2]
    ph, pw = (-ih) % 32, (-iw) % 32
    if ph or pw:
        img = cv2.copyMakeBorder(img, 0, ph, 0, pw, cv2.BORDER_REPLICATE)
    x = np.ascontiguousarray((img.astype(np.float32) / 127.5 - 1.0).transpose(2, 0, 1)[None])   # BGR, as in training
    session = _get_session()
    try:
        outs = session.run(None, {"image": x})
    except Exception as error:
        if _device.get("device") != "gpu":
            raise
        _to_cpu(f"GPU run failed: {error}")
        outs = _get_session().run(None, {"image": x})
    logits = outs[0]
    if aux_sink is not None and len(outs) > 1:
        aux_sink.append(np.clip(outs[1][0, :2, :ih, :iw] * 255.0 + 0.5, 0, 255).astype(np.uint8))
    return logits[0].argmax(0).astype(np.uint8)[:ih, :iw]


def _tiled(bgr: np.ndarray, aux_holder: dict | None = None) -> np.ndarray:
    h, w = bgr.shape[:2]
    out = np.zeros((h, w), np.uint8)
    step = TILE - 2 * TILE_OVERLAP
    for y0 in range(0, max(1, h - 2 * TILE_OVERLAP), step):
        for x0 in range(0, max(1, w - 2 * TILE_OVERLAP), step):
            ty, tx = max(0, min(y0, h - TILE)), max(0, min(x0, w - TILE))
            sink: list = []
            lab = _run(bgr[ty:ty + TILE, tx:tx + TILE], sink if aux_holder is not None else None)
            # keep the tile's centre (its outer TILE_OVERLAP pixels only where the picture ends)
            ky0 = 0 if ty == 0 else TILE_OVERLAP
            kx0 = 0 if tx == 0 else TILE_OVERLAP
            ky1 = lab.shape[0] if ty + lab.shape[0] >= h else lab.shape[0] - TILE_OVERLAP
            kx1 = lab.shape[1] if tx + lab.shape[1] >= w else lab.shape[1] - TILE_OVERLAP
            out[ty + ky0:ty + ky1, tx + kx0:tx + kx1] = lab[ky0:ky1, kx0:kx1]
            if sink:
                if "aux" not in aux_holder:
                    aux_holder["aux"] = np.zeros((2, h, w), np.uint8)
                aux_holder["aux"][:, ty + ky0:ty + ky1, tx + kx0:tx + kx1] = sink[0][:, ky0:ky1, kx0:kx1]
    return out


def segment(bgr: np.ndarray, *, tiles: bool | None = None) -> tuple[np.ndarray, dict]:
    """Label map (uint8, same height and width as `bgr`) and timing info. `bgr` is the OpenCV colour image.

    A drawing larger than MODEL_MAX_SIDE is read at full resolution in overlapping tiles (thin walls and door
    gaps survive; set FLOORPLAN_TILES=0 or tiles=False to scale it down instead, which is faster)."""
    import hashlib

    t0 = time.perf_counter()
    h, w = bgr.shape[:2]
    if tiles is None:
        tiles = os.environ.get("FLOORPLAN_TILES", "1") != "0"
    key = hashlib.blake2b(np.ascontiguousarray(bgr).tobytes(), digest_size=16).digest() + bytes([tiles]) + str(MODEL_PATH).encode()
    global _last_aux
    for k, lab, meta in _cache:
        if k == key:
            _last_aux = _aux_store.get(key)
            return lab.copy(), {**meta, "cached": True,"cachedInferenceSeconds":meta.get("seconds"),"seconds":round(time.perf_counter()-t0,3)}
    holder: dict = {}
    if max(h, w) > MODEL_MAX_SIDE and tiles:
        labels = _tiled(bgr, holder)
        meta = {"inputSize": [w, h], "scaledBy": 1.0, "tiles": True}
    else:
        f = min(1.0, MODEL_MAX_SIDE / max(h, w))
        img = bgr if f >= 1.0 else cv2.resize(bgr, (max(8, round(w * f)), max(8, round(h * f))), interpolation=cv2.INTER_AREA)
        sink: list = []
        labels = _run(img, sink)
        if f < 1.0:
            labels = cv2.resize(labels, (w, h), interpolation=cv2.INTER_NEAREST)
        if sink:
            holder["aux"] = sink[0] if f >= 1.0 else np.stack(
                [cv2.resize(c, (w, h), interpolation=cv2.INTER_LINEAR) for c in sink[0]])
        meta = {"inputSize": [img.shape[1], img.shape[0]], "scaledBy": round(f, 4)}
    meta["seconds"] = round(time.perf_counter() - t0, 3)
    meta["device"] = device_info()
    _cache.append((key, labels.copy(), meta))
    del _cache[:-3]
    _last_aux = holder.get("aux")
    if _last_aux is not None:
        meta["auxMaps"] = ["centre-line", "boundary"]
        _aux_store[key] = _last_aux
    for k in [k for k in _aux_store if all(k != c[0] for c in _cache)]:
        del _aux_store[k]
    return labels, meta


# classes the geometry stage uses to judge walls (vector.building_mask / drop_false_walls)
GEOMETRY_CLASSES = {
    "inside": [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    "wall": [1, 5],
    "opening": [2, 3],
    "clutter": [7, 8, 9, 10, 11, 12, 13, 14, 15],
}


def blobs(mask: np.ndarray, min_area: float) -> list[dict]:
    """Connected regions of a boolean/0-1 mask as {x, y, width, height, area} (x, y = centre)."""
    n, _, stats, cent = cv2.connectedComponentsWithStats(mask.astype(np.uint8), connectivity=8)
    out = []
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area >= min_area:
            out.append({"x": float(cent[i][0]), "y": float(cent[i][1]), "width": float(stats[i, cv2.CC_STAT_WIDTH]),
                        "height": float(stats[i, cv2.CC_STAT_HEIGHT]), "area": area,
                        "left": int(stats[i, cv2.CC_STAT_LEFT]), "top": int(stats[i, cv2.CC_STAT_TOP])})
    return out


def bridge_markers(wall: np.ndarray, ap_blobs: list[dict], reach: int = 6) -> np.ndarray:
    """A Wi-Fi marker drawn on a wall hides the wall under it. Where wall pixels continue on both sides of a
    marker (left/right or above/below), the covered stretch is filled so the wall stays one line."""
    out = wall.copy()
    h, w = wall.shape
    for b in ap_blobs:
        x0, y0 = b["left"], b["top"]
        x1, y1 = x0 + int(b["width"]), y0 + int(b["height"])
        # horizontal wall: rows with wall just left and just right of the marker
        lo, hi = max(0, x0 - reach), min(w, x1 + reach)
        left = wall[y0:y1, lo:x0].any(axis=1) if x0 > lo else np.zeros(y1 - y0, bool)
        right = wall[y0:y1, x1:hi].any(axis=1) if hi > x1 else np.zeros(y1 - y0, bool)
        rows = left & right
        if rows.any():
            out[y0:y1, x0:x1][rows] = True
        # vertical wall: columns with wall just above and just below
        lo, hi = max(0, y0 - reach), min(h, y1 + reach)
        up = wall[lo:y0, x0:x1].any(axis=0) if y0 > lo else np.zeros(x1 - x0, bool)
        down = wall[y1:hi, x0:x1].any(axis=0) if hi > y1 else np.zeros(x1 - x0, bool)
        cols = up & down
        if cols.any():
            out[y0:y1, x0:x1][:, cols] = True
    return out


def structure(labels: np.ndarray) -> dict:
    """What the geometry stage needs from a label map: wall ink, AP markers, columns."""
    h, w = labels.shape
    min_blob = max(30.0, 1e-4 * h * w)
    markers = blobs(labels == AP, min_blob)
    wall = (labels == WALL) | (labels == COLUMN)
    ink = bridge_markers(wall, markers)
    columns = blobs(labels == COLUMN, min_blob)
    return {"ink": (ink.astype(np.uint8) * 255), "markers": markers, "columns": columns}


PALETTE_BGR = {WALL: (60, 60, 220), DOOR: (60, 190, 60), WINDOW: (220, 140, 40), FLOOR: (150, 235, 240),
               COLUMN: (200, 60, 170), AP: (0, 140, 255),
               DESK: (0, 215, 255), CHAIR: (230, 120, 20), TABLE: (0, 165, 255), SOFA: (180, 105, 255),
               PLANT: (60, 180, 75), POD: (170, 170, 60), STORAGE: (120, 120, 120),
               STAIRS: (220, 60, 180), VOID: (130, 130, 255)}


def overlay(bgr: np.ndarray, labels: np.ndarray, alpha: float = 0.5) -> np.ndarray:
    colour = np.zeros_like(bgr)
    for cls, bgr_c in PALETTE_BGR.items():
        colour[labels == cls] = bgr_c
    shown = (labels != 0)[..., None]
    return np.where(shown, cv2.addWeighted(bgr, 1 - alpha, colour, alpha, 0), bgr)


FURNITURE_CLASSES = {DESK: "desk", CHAIR: "chair", TABLE: "table", SOFA: "sofa", PLANT: "plant", POD: "pod",
                     STORAGE: "storage"}
# Default sizes used only to reject impossible blobs (m); the real size comes from the drawing's scale.
_MIN_SIDE_M = {"desk": 0.35, "chair": 0.2, "table": 0.4, "sofa": 0.4, "plant": 0.15, "pod": 0.7, "storage": 0.3}
_MAX_AREA_M2 = {"desk": 14.0, "chair": 1.2, "table": 14.0, "sofa": 8.0, "plant": 3.0, "pod": 8.0, "storage": 8.0}


def furniture(labels: np.ndarray, px_per_m: float | None) -> list[dict]:
    """Furniture objects read from the label map: one box per connected region of a furniture class.

    Boxes are the tightest rotated rectangle, kept as an axis-aligned box when the region is not clearly
    turned. Touching chairs that merged into one region are split along their long side by the typical
    (median) chair area. Without a scale the boxes stay in pixels and `widthM`/`depthM` are None."""
    out: list[dict] = []
    h, w = labels.shape
    for cls, kind in FURNITURE_CLASSES.items():
        mask = (labels == cls).astype(np.uint8)
        if not mask.any():
            continue
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        n, comp, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        areas = [int(stats[i, cv2.CC_STAT_AREA]) for i in range(1, n)]
        if not areas:
            continue
        min_px = max(12, int(1.2e-5 * h * w))
        typical = float(np.median([a for a in areas if a >= min_px] or [1]))
        for i in range(1, n):
            area = int(stats[i, cv2.CC_STAT_AREA])
            if area < min_px:
                continue
            pts = np.column_stack(np.where(comp == i))[:, ::-1].astype(np.float32)
            (cx, cy), (rw, rh), angle = cv2.minAreaRect(pts)
            if rw < rh:
                rw, rh, angle = rh, rw, angle + 90
            turned = 12 < (angle % 90) < 78
            if turned:
                x, y = float(pts[:, 0].min()), float(pts[:, 1].min())
                bw, bh = float(pts[:, 0].max() - x + 1), float(pts[:, 1].max() - y + 1)
                cx, cy = x + bw / 2, y + bh / 2
                rw, rh = max(bw, bh), min(bw, bh)
                horizontal = bw >= bh
            else:
                horizontal = abs(angle % 180) < 45 or abs(angle % 180) > 135
                bw, bh = (rw, rh) if horizontal else (rh, rw)
                x, y = cx - bw / 2, cy - bh / 2
            pieces = 1
            if kind == "chair" and typical > 0 and area > 1.8 * typical and rh > 0:
                pieces = min(12, max(1, round(area / typical)))
            for k in range(pieces):
                if pieces == 1:
                    px, py, pw, ph = x, y, bw, bh
                elif horizontal:
                    pw = bw / pieces
                    px, py, ph = x + k * pw, y, bh
                else:
                    ph = bh / pieces
                    px, py, pw = x, y + k * ph, bw
                item = {"kind": kind, "x": round(px + pw / 2, 1), "y": round(py + ph / 2, 1),
                        "left": round(px, 1), "top": round(py, 1), "widthPx": round(pw, 1),
                        "depthPx": round(ph, 1), "areaPx": int(area / pieces)}
                if px_per_m:
                    wm, dm = pw / px_per_m, ph / px_per_m
                    if min(wm, dm) < _MIN_SIDE_M[kind] * 0.5 or wm * dm > _MAX_AREA_M2[kind]:
                        continue
                    item.update({"widthM": round(wm, 3), "depthM": round(dm, 3),
                                 "xM": round((px + pw / 2) / px_per_m, 3), "yM": round((py + ph / 2) / px_per_m, 3)})
                out.append(item)
    return out
