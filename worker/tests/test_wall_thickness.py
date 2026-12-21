"""estimate_thickness: one length limit for every stroke width (advanced) against the current reconstruction's."""
import unittest

import numpy as np

from floorplan.walls import estimate_thickness


class ThicknessTest(unittest.TestCase):
    def test_partitions_are_found_beside_a_thick_outer_wall(self):
        ink = np.zeros((1200, 1200), np.uint8)
        for x in range(60, 220, 80):
            ink[40:240, x:x + 5] = 255           # a few thin strokes
        for x in range(60, 1100, 80):
            ink[300:560, x:x + 11] = 255          # partitions, 260 px each
        ink[700:720, 40:1160] = 255              # the outer wall
        ink[900:920, 40:1160] = 255
        current, _ = estimate_thickness(ink, 50.0)
        fixed, others = estimate_thickness(ink, 50.0, same_limit=True)
        self.assertAlmostEqual(fixed, 10.5, delta=1.0)      # the 11 px partitions
        self.assertTrue(any(t > 16 for t in others))        # the outer wall is still listed
        self.assertGreater(current, fixed)                  # the current reconstruction is kept as it was


if __name__ == "__main__":
    unittest.main()
