"""Wall thickness read from a vector PDF's own lines (floorplan/wall_thickness.py), on made-up line sets shaped like
the cases met on real drawings: finish + core lines, a grid line down the wall, doors, a wall that steps, a shaft
(two walls and a gap) and a centre line that misses the wall."""
import numpy as np
import pytest

from floorplan import wall_thickness as wt

PER_M = 100.0          # units a metre (1 cm a unit)


def seg(x0, y0, x1, y1):
    return [[x0 * PER_M, y0 * PER_M], [x1 * PER_M, y1 * PER_M]]


def wall(x0, x1, y=0.0):
    return {"a": [x0 * PER_M, y * PER_M], "b": [x1 * PER_M, y * PER_M]}


def faces(y_lo, y_hi, x0=0.0, x1=6.0, core=0.017):
    """A partition drawn as finish + core lines on each side (as A-WALL-FNSH / A-WALL-SUBS)."""
    return [seg(x0, y_lo, x1, y_lo), seg(x0, y_lo + core, x1, y_lo + core),
            seg(x0, y_hi - core, x1, y_hi - core), seg(x0, y_hi, x1, y_hi)]


def one(lines, w, kinds=None):
    return wt.measure([w], np.array(lines, float), PER_M, kinds=kinds)[0]


def test_finish_to_finish_not_the_core():
    r = one(faces(-0.085, 0.084), wall(0, 6))
    assert r["method"] == "faces" and r["confidence"] >= wt.USE_CONFIDENCE
    assert r["thickness"] / PER_M == pytest.approx(0.169, abs=0.002)


def test_a_grid_line_down_the_wall_is_not_a_face():
    lines = faces(-0.085, 0.084) + [seg(0, 0.0, 6, 0.0)]
    kinds = ["wall"] * 4 + [""]                      # the grid line is on an annotation layer
    r = one(lines, wall(0, 6), kinds)
    assert r["layers"] and r["thickness"] / PER_M == pytest.approx(0.169, abs=0.002)
    r = one(lines, wall(0, 6))                       # no layers: the line in the middle is taken for an axis
    assert r["thickness"] / PER_M == pytest.approx(0.169, abs=0.002)


def test_doors_breaking_the_faces_do_not_matter():
    lines = []
    for x0, x1 in ((0, 1.2), (2.1, 3.5), (4.4, 6)):
        lines += faces(-0.08, 0.08, x0, x1)
    r = one(lines, wall(0, 6))
    assert r["confidence"] >= wt.USE_CONFIDENCE and r["thickness"] / PER_M == pytest.approx(0.16, abs=0.002)


def test_centre_line_just_outside_the_wall():
    r = one(faces(-0.21, -0.04), wall(0, 6))
    assert r["confidence"] >= wt.USE_CONFIDENCE and r["thickness"] / PER_M == pytest.approx(0.17, abs=0.002)


def test_a_wall_that_steps_is_for_review():
    lines = faces(-0.41, 0.41, 0, 5) + faces(-0.31, 0.31, 5, 11)
    r = one(lines, wall(0, 11))
    assert r["confidence"] < wt.USE_CONFIDENCE and len(r["steps"]) == 2
    assert {round(s["thickness"] / PER_M, 2) for s in r["steps"]} == {0.82, 0.62}


def test_two_walls_and_a_gap_are_not_one_wall():
    lines = faces(-0.30, -0.18) + faces(0.12, 0.23)
    r = one(lines, wall(0, 6))
    assert r["confidence"] < wt.USE_CONFIDENCE and r["twoWalls"]


def test_a_column_the_wall_passes_is_not_a_step():
    lines = faces(-0.08, 0.08, 0, 3) + faces(-0.3, 0.3, 3, 3.6) + faces(-0.08, 0.08, 3.6, 7)
    r = one(lines, wall(0, 7))
    assert not r.get("steps") and r["thickness"] / PER_M == pytest.approx(0.16, abs=0.002)


def test_no_lines_no_answer():
    assert one([], wall(0, 6)) is None
