"""Advanced reconstruction (floorplan/graph.py, opt-in): evidence-checked joining and openings at any angle."""
import math
import unittest

import cv2
import numpy as np

from floorplan import graph
from floorplan.walls import Wall

DOOR, WINDOW, WALL = 2, 3, 1


def slanted(a, b, t=6.0):
    return Wall(a, b, t, orientation="d")


class GraphJoinTest(unittest.TestCase):
    def setUp(self):
        self.labels = np.zeros((400, 400), np.uint8)
        # a 30 degree wall from (50, 300) to (350, 127), broken in the middle by a door the model labelled
        self.a, self.b = np.array([50.0, 300.0]), np.array([350.0, 127.0])
        u = (self.b - self.a) / np.hypot(*(self.b - self.a))
        self.g0, self.g1 = self.a + 130 * u, self.a + 190 * u          # a 60 px gap
        cv2.line(self.labels, tuple(map(int, self.a)), tuple(map(int, self.g0)), WALL, 7)
        cv2.line(self.labels, tuple(map(int, self.g1)), tuple(map(int, self.b)), WALL, 7)

    def _walls(self):
        return [slanted(tuple(self.a), tuple(self.g0)), slanted(tuple(self.g1), tuple(self.b))]

    def _join(self, walls, ink=None):
        return graph.join(walls, self.labels, thickness=6.0, tol=9.0, max_extend=120.0, free_px=30.0,
                          max_bridge=150.0, min_open_px=40.0, ink=ink, corner_px=50.0)

    def test_door_on_slanted_wall_is_kept_as_a_door(self):
        cv2.line(self.labels, tuple(map(int, self.g0)), tuple(map(int, self.g1)), DOOR, 7)
        walls = self._walls()
        stats = self._join(walls)
        self.assertEqual(stats["bridged"], 1)
        self.assertEqual(len(walls), 3)                          # the gap is joined: the room can close
        ops = graph.span_openings(walls, self.labels, 6.0, 40.0, 150.0)
        self.assertEqual([o.kind for o in ops], ["door"])
        self.assertAlmostEqual(ops[0].width, 60.0, delta=3.0)

    def test_window_on_slanted_wall(self):
        cv2.line(self.labels, tuple(map(int, self.g0)), tuple(map(int, self.g1)), WINDOW, 7)
        walls = self._walls()
        self._join(walls)
        self.assertEqual([o.kind for o in graph.span_openings(walls, self.labels, 6.0, 40.0, 150.0)], ["window"])

    def test_broken_drawn_wall_is_repaired_solid(self):
        cv2.line(self.labels, tuple(map(int, self.g0)), tuple(map(int, self.g1)), WALL, 7)
        walls = self._walls()
        stats = self._join(walls)
        self.assertEqual(stats["solidRepairs"], 1)
        self.assertEqual(graph.span_openings(walls, self.labels, 6.0, 40.0, 150.0), [])

    def test_long_gap_without_evidence_is_left_open(self):
        walls = self._walls()                                   # nothing labelled or drawn in the 60 px gap
        stats = self._join(walls)
        self.assertEqual(stats["bridged"], 0)
        self.assertGreaterEqual(stats["leftOpen"], 1)
        self.assertEqual(len(walls), 2)

    def test_drawn_ink_counts_as_evidence(self):
        ink = np.zeros_like(self.labels)
        cv2.line(ink, tuple(map(int, self.g0)), tuple(map(int, self.g1)), 255, 3)
        walls = self._walls()
        self.assertEqual(self._join(walls, ink=ink)["bridged"], 1)

    def test_open_corner_closed_at_any_angle(self):
        labels = np.zeros((400, 400), np.uint8)
        # two walls at 30 and 120 degrees whose ends stop 15 px short of their meeting point (200, 200)
        d1 = np.array([math.cos(math.radians(30)), math.sin(math.radians(30))])
        d2 = np.array([math.cos(math.radians(120)), math.sin(math.radians(120))])
        c = np.array([200.0, 200.0])
        w1 = slanted(tuple(c - 150 * d1), tuple(c - 15 * d1))
        w2 = slanted(tuple(c - 15 * d2), tuple(c - 150 * d2))
        stats = graph.join([w1, w2], labels, thickness=6.0, tol=9.0, max_extend=120.0, free_px=30.0,
                           max_bridge=150.0, min_open_px=40.0, corner_px=50.0)
        self.assertEqual(stats["corners"], 1)
        self.assertLess(np.hypot(*(np.array(w1.b) - c)), 1.0)
        self.assertLess(np.hypot(*(np.array(w2.a) - c)), 1.0)

    def test_wall_graph_counts(self):
        walls = [Wall((0, 0), (100, 0), 4), Wall((100, 0), (100, 100), 4), Wall((50, 0), (50, 60), 4)]
        g = graph.wall_graph(walls, 3.0)
        self.assertEqual(g["L"], 1)
        self.assertEqual(g["T"], 1)
        self.assertEqual(g["networks"], 1)
        self.assertEqual(g["freeEnds"], 3)          # (0, 0), (100, 100), (50, 60)


if __name__ == "__main__":
    unittest.main()


class ClassifyRoomsTest(unittest.TestCase):
    """What each closed face is (advanced path only)."""
    PPM = 20.0   # px per metre

    def room(self, x0, y0, x1, y1):
        from floorplan.rooms import Room
        return Room([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], (x1 - x0) * (y1 - y0), 0.9)

    def setUp(self):
        self.labels = np.full((400, 400), 4, np.uint8)            # floor everywhere

    def test_stairs_void_shaft_corridor_and_ordinary(self):
        self.labels[0:100, 0:100] = 14                            # stairs
        self.labels[300:400, 300:400] = 15                        # model says void, nothing drawn: a room
        ink = np.zeros((400, 400), np.uint8)
        for (x0, y0, x1, y1) in ((200, 0, 300, 100), (120, 300, 180, 360)):   # 5 m and 3 m boxes with an X
            cv2.rectangle(ink, (x0, y0), (x1, y1), 255, 2)
            cv2.line(ink, (x0, y0), (x1, y1), 255, 2)
            cv2.line(ink, (x1, y0), (x0, y1), 255, 2)
        rooms = [self.room(0, 0, 100, 100), self.room(200, 0, 300, 100), self.room(120, 300, 180, 360),
                 self.room(0, 200, 300, 240),                     # 15 m x 2 m
                 self.room(300, 300, 400, 400)]
        kept, counts = graph.classify_rooms(rooms, self.labels, px_per_m=self.PPM, ink=ink)
        self.assertEqual([r.kind for r in kept], ["stairs", "void", "shaft", "corridor", None])

    def test_note_is_not_a_name(self):
        texts = [{"text": "LIFT LOBBY PRESS", "x": 50, "y": 50, "kind": "label"}]
        kept, _ = graph.classify_rooms([self.room(0, 0, 100, 100)], self.labels, px_per_m=self.PPM, texts=texts)
        self.assertIsNone(kept[0].kind)

    def test_special_kinds_only_inside_the_building(self):
        self.labels[0:100, 0:100] = 14
        building = np.zeros((400, 400), bool)
        building[200:, 200:] = True
        kept, _ = graph.classify_rooms([self.room(0, 0, 100, 100)], self.labels, px_per_m=self.PPM,
                                       building=building)
        self.assertEqual(len(kept), 1)                            # stairs share counts as lived-in: kept
        self.assertIsNone(kept[0].kind)

    def test_lift_from_label(self):
        texts = [{"text": "LIFT 1", "x": 30, "y": 30, "kind": "label"}]
        kept, counts = graph.classify_rooms([self.room(0, 0, 60, 60)], self.labels, px_per_m=self.PPM,
                                            texts=texts)
        self.assertEqual(kept[0].kind, "lift")

    def test_inside_wall_and_outdoor_are_dropped(self):
        self.labels[0:100, 0:100] = 1                             # a thick wall drawn as two lines
        self.labels[300:400, 300:400] = 0                         # the yard: no floor
        building = np.zeros((400, 400), bool)
        building[0:250, 0:250] = True
        rooms = [self.room(0, 0, 100, 100), self.room(300, 300, 400, 400), self.room(100, 100, 200, 200)]
        kept, counts = graph.classify_rooms(rooms, self.labels, px_per_m=self.PPM, building=building)
        self.assertEqual(len(kept), 1)
        self.assertEqual((counts["inWall"], counts["outdoor"]), (1, 1))

    def test_hatched_shaft(self):
        ink = np.zeros((400, 400), np.uint8)
        for k in range(-60, 300, 6):                              # dense 45 degree hatching
            cv2.line(ink, (k + 100, 100), (k + 160, 160), 255, 2)
        ink[:100, :] = 0
        ink[160:, :] = 0
        ink[:, :100] = 0
        ink[:, 160:] = 0
        self.labels[100:160, 100:160] = 0
        # the hatched 3 m x 3 m box in the middle of the floor, rooms all round it
        ring = [self.room(0, 0, 260, 100), self.room(0, 160, 260, 260), self.room(0, 100, 100, 160),
                self.room(160, 100, 260, 160)]
        kept, _ = graph.classify_rooms([self.room(100, 100, 160, 160)] + ring, self.labels, px_per_m=self.PPM,
                                       ink=ink)
        self.assertEqual(kept[0].kind, "shaft")

    def test_hatching_on_the_floor_edge_is_not_a_shaft(self):
        ink = np.zeros((400, 400), np.uint8)
        for k in range(-60, 60, 6):                               # hatched paving outside the last room
            cv2.line(ink, (k, 0), (k + 60, 60), 255, 2)
        self.labels[0:60, 0:60] = 0
        kept, _ = graph.classify_rooms([self.room(0, 0, 60, 60), self.room(60, 0, 260, 60)], self.labels,
                                       px_per_m=self.PPM, ink=ink)
        self.assertIsNone(kept[0].kind)


class Run7OutputsTest(unittest.TestCase):
    """Run 7's centre-line map, wall thickness per wall, devices from the mask (advanced path only)."""

    def test_centre_line_trim_removes_blob_keeps_wall(self):
        mask = np.zeros((200, 200), np.uint8)
        mask[95:105, 10:190] = 255                 # a wall 10 px thick
        mask[20:80, 20:80] = 255                   # a filled area read as wall: no centre-line in it
        centre = np.zeros((200, 200), bool)
        centre[100, 10:190] = True
        removed = graph.centre_line_trim(mask, centre, 8)
        self.assertEqual(int((mask[95:105, 10:190] > 0).sum()), 10 * 180)
        self.assertEqual(int(mask[20:80, 20:80].sum()), 0)
        self.assertEqual(removed, 60 * 60)

    def test_each_wall_gets_its_own_thickness(self):
        labels = np.zeros((300, 300), np.uint8)
        labels[48:52, 20:280] = WALL              # thin partition, 4 px
        labels[140:160, 20:280] = WALL            # heavy outer wall, 20 px
        thin = Wall((20.0, 50.0), (280.0, 50.0), 6.0, orientation="h")
        heavy = Wall((20.0, 150.0), (280.0, 150.0), 6.0, orientation="h")
        self.assertEqual(graph.measure_thickness([thin, heavy], labels, 6.0), 2)
        self.assertLess(thin.thickness, 7.0)
        self.assertGreater(heavy.thickness, 17.0)

    def test_devices_from_mask(self):
        labels = np.zeros((400, 400), np.uint8)
        labels[10:20, 10:20] = 6                   # antenna symbol
        labels[100:106, 100:110] = 16              # splitter
        labels[200:300, 200:300] = 17              # a machine
        found = graph.detect_devices(labels, 20.0)
        self.assertEqual(sorted(d["kind"] for d in found), ["antenna", "equipment", "rfDevice"])
        machine = next(d for d in found if d["kind"] == "equipment")
        self.assertAlmostEqual(machine["widthM"], 5.0, places=1)

    def test_run6_mask_has_no_devices_beyond_aps(self):
        labels = np.zeros((100, 100), np.uint8)
        labels[10:20, 10:20] = 6
        self.assertEqual([d["kind"] for d in graph.detect_devices(labels, None)], ["antenna"])
