from math import isclose

from cellular_worker.das_design import Design
from cellular_worker.das_network import live_budget
from cellular_worker.das_routes import FloorRoutes


def fixture():
    floor = "f1"
    band = {"id": "nr", "freqMHz": 3500}
    source = dict(id="bts", name="BTS", kind="das", dasType="source", x=2, z=2, floorId=floor, heightM=3,
                  powerDbm={"nr": 28})
    wire = dict(id="feeder", lossDbPer100m=[dict(freqMHz=3500, loss=23.8)])
    jumper = dict(id="jumper", fixedLengthM=1, lossDbPer100m=wire["lossDbPer100m"])
    splitter = dict(id="split", name="Reference 2-way splitter", ways=2, excessLossDb=.48970004336,
                    freqMinMHz=698, freqMaxMHz=3800, connector="N female", maxPowerW=100)
    coupler = dict(id="tap", name="Reference coupler", couplingDb=15, tapLossDb=15, throughLossDb=.5,
                   freqMinMHz=698, freqMaxMHz=3800, connector="N female", maxPowerW=100)
    return dict(
        floorId=floor, profile={"carrier": band}, network=dict(sources=[source], cables=[]),
        floors=[dict(id=floor, elevation=0)], sectors=[dict(id="s1", name="Sector 1")],
        carriers=[band], gains={"nr": {"ant": 4}}, defaultModel="ant",
        policy=dict(mode="approved", antennas=["ant"], splitters=["split"], couplers=["tap"], cables=["feeder", "jumper"]),
        target=dict(min=10, max=15),
        layout=dict(sectorId="s1", mounts=[dict(x=8, z=2), dict(x=10, z=2)], equipmentMounts=[dict(x=2, z=2)]),
        catalogue=dict(cables={p["id"]: p for p in (wire, jumper)}, antennas={"ant": {"type": "omni"}},
                        splitters={"split": splitter}, couplers={"tap": coupler}, inline={}, risers={},
                        connector=dict(id="connector", lossDb=.1)),
        geometry=dict(areas=[[dict(x=x, z=z) for x, z in [(0, 0), (20, 0), (20, 20), (0, 20)]]],
                      pathways=[[(2, 2), (12, 2)]]),
    )


def test_builds_approved_group_and_reuses_rf_trace_for_live_budget():
    raw = fixture()
    engine = Design(raw)
    options = engine.layout_options(raw["network"])
    proposal = next(option for option in options if len(option.antennas) == 2)
    assert [part["partId"] for part in proposal.design["sources"] if "partId" in part] == ["tap", "split"]
    live = live_budget(dict(raw, carrier=raw["profile"]["carrier"], network=proposal.design))
    for length, antenna in zip((6, 8), sorted(proposal.antennas, key=lambda a: a["x"])):
        expected = 28 - 2*.238 - 15 - 3.5 - length*.238 - .2
        assert isclose(live["antennas"][antenna["id"]]["powerDbm"], expected, abs_tol=1e-6)
        assert 10 <= expected + 4 <= 15


def test_refuses_an_unapproved_coupler_even_when_other_parts_are_compatible():
    raw = fixture()
    raw["policy"]["couplers"] = []
    assert not Design(raw).layout_options(raw["network"])


def test_route_through_a_restricted_area_is_unavailable():
    raw = fixture()
    raw["geometry"]["zones"] = [[dict(x=x, z=z) for x, z in [(4, 1), (5, 1), (5, 3), (4, 3)]]]
    route = FloorRoutes(raw["geometry"], "f1")
    assert route.route(dict(x=2, z=2, floorId="f1"), dict(x=8, z=2, floorId="f1")) is None
