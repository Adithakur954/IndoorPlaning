"""Two-zoom reading of a drawing: the whole sheet zoomed out, and full detail in tiles, put together.

A large sheet read only at full detail shows the model a few metres at a time: a wall drawn as a hollow band of two thin
lines then looks like any other pair of lines, and scraps of title blocks and notes look like walls. Zoomed out, the
model sees the whole building at the wall size it knows best, but loses exact edges, thin walls and door gaps.

The two are not averaged. The zoomed-out reading says WHERE the building and its walls are; the detailed reading says
exactly WHERE a wall runs and how thick it is:

  detail walls that the zoomed-out reading confirms nearby          kept
  detail walls far from any zoomed-out wall / outside the building  dropped (they take the zoomed-out label)
  zoomed-out walls the detail reading did not see (hollow bands)    added

Pure label-map arithmetic, no model: model.py (the app) and train/real_test_mlstruct.py (the real test) both call it.
"""
from __future__ import annotations

import cv2
import numpy as np

WALLS = (1, 5)                 # wall, column
GLOBAL_SIDE = 2400             # the zoomed-out reading: the whole sheet at the size the model was trained on


def global_factor(shape, side: int = GLOBAL_SIDE) -> float:
    """How much the zoomed-out reading shrinks the picture; 1 means the picture is small enough for one reading."""
    return min(1.0, side / max(shape[:2]))


def _disk(r: int) -> np.ndarray:
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def fuse(detail: np.ndarray, zoomed: np.ndarray, factor: float, mode: str = "near") -> np.ndarray:
    """detail: label map at full size; zoomed: label map of the shrunk picture (any size); factor: the shrink.

    mode "near": a detail wall stays only near a zoomed-out wall; "inside": anywhere inside the zoomed-out building."""
    h, w = detail.shape
    up = cv2.resize(zoomed, (w, h), interpolation=cv2.INTER_NEAREST)
    if factor >= 1:
        return detail.copy()
    px = 1.0 / factor                                    # one zoomed-out pixel, in full-size pixels
    wall_d, wall_z = np.isin(detail, WALLS), np.isin(up, WALLS)
    if mode == "near":
        allowed = cv2.dilate(wall_z.astype(np.uint8), _disk(int(np.ceil(2.5 * px)))) > 0
    else:
        building = (up != 0).astype(np.uint8)            # anything the zoomed-out reading did not call background
        allowed = cv2.dilate(building, _disk(int(np.ceil(3 * px)))) > 0
    out = detail.copy()
    drop = wall_d & ~allowed
    out[drop] = up[drop]
    add = wall_z & ~wall_d & ~np.isin(detail, (2, 3))    # a door or window seen in detail stays
    out[add] = up[add]
    return out
