import unittest

import numpy as np

from sionna_worker.adaptive import solve_adaptive


class AdaptiveSamplingTest(unittest.TestCase):
    def test_retries_inside_missing_cells_and_excludes_other_receivers(self):
        areas = {
            "include": [{"outer": [{"x": 0, "z": 0}, {"x": 4, "z": 0}, {"x": 4, "z": 1}, {"x": 0, "z": 1}]}],
            "exclude": [{"outer": [{"x": 2, "z": 0}, {"x": 4, "z": 0}, {"x": 4, "z": 1}, {"x": 2, "z": 1}]}],
        }
        centers = np.array([[[0.5, -0.5, 1.5], [1.5, -0.5, 1.5], [2.5, -0.5, 1.5], [3.5, -0.5, 1.5]]])
        calls = []

        def trace(count, seed):
            calls.append((count, seed))
            watts = np.array([[[1e-7, 0, 0, 0]]])
            if len(calls) == 2:
                watts[0, 0, 1] = 1e-9
            return watts, centers

        result, _, mask, stats = solve_adaptive(
            trace, cells=4, access_points=1, backend="gpu", map_count=1, area=areas, seed=42,
        )
        self.assertEqual(calls, [(250_000, 42), (500_000, 43)])
        self.assertEqual(mask.tolist(), [[True, True, False, False]])
        self.assertEqual(stats["unresolvedCells"], 0)
        self.assertEqual(stats["samplesPerAp"], 750_000)
        self.assertAlmostEqual(result[0, 0, 1], 1e-9 * 2 / 3, delta=1e-15)
