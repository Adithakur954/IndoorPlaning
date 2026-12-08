import os
import random
import unittest
from unittest.mock import patch
from shapely.geometry import Point, LineString
from floorplan.native_geometry import endpoint_links, executable
from floorplan.walls import Wall
from floorplan.rooms import Room, topology_report, drop_isolated_fragments, room_wall_support

class NativeGeometryTest(unittest.TestCase):
    @unittest.skipUnless(executable(), "Rust geometry binary not built")
    def test_random_and_boundary_endpoint_distances_match_geos(self):
        random.seed(413)
        walls=[Wall((random.uniform(-100,100),random.uniform(-100,100)),(random.uniform(-100,100),random.uniform(-100,100)),1) for _ in range(160)]
        walls += [Wall((0,0),(10,0),1),Wall((10,0),(10,10),1),Wall((4,0),(4,0),1)]
        for tol in [0,0.001,1,4.5]:
            expected=[[any(i!=j and LineString([v.a,v.b]).distance(Point(p))<=tol for j,v in enumerate(walls)) for p in [w.a,w.b]] for i,w in enumerate(walls)]
            self.assertEqual(endpoint_links(walls,tol),expected)

    @unittest.skipUnless(executable(), "Rust geometry binary not built")
    def test_topology_and_fragment_decisions_are_identical(self):
        walls=[Wall((0,0),(10,0),1),Wall((10,0),(10,10),1),Wall((10,10),(0,10),1),Wall((0,10),(0,0),1),Wall((30,30),(31,30),1)]
        rooms=[Room([(0,0),(10,0),(10,10),(0,10)],100,.9)]
        native=topology_report(walls,rooms,.1)
        kept,dropped=drop_isolated_fragments(walls,.1,2)
        with patch.dict(os.environ,{"FLOORPLAN_NATIVE":"0"}):
            self.assertEqual(topology_report(walls,rooms,.1),native)
            expected,count=drop_isolated_fragments(walls,.1,2)
        self.assertEqual(kept,expected);self.assertEqual(dropped,count)

    def test_missing_binary_keeps_reference_fallback(self):
        with patch.dict(os.environ,{"FLOORPLAN_NATIVE":"0"}):
            self.assertIsNone(endpoint_links([],1))

if __name__=="__main__":unittest.main()
