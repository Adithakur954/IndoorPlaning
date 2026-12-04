"""The Python RF signal-flow engine against the shared golden fixtures.

The same file is checked by the JavaScript engine (test/rfSignalFlow.test.js);
test/rfSignalParity.test.js compares both engines on further generated inputs.
"""
import json
from pathlib import Path

import pytest

from cellular_worker.signal_flow import RF_ENGINE, composite_dbm, evaluate, table_loss, watts_to_dbm

GOLDEN = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "rf-signal-flow" / "fixtures" / "golden.json")
                    .read_text(encoding="utf-8"))
TOL = GOLDEN["toleranceDb"]


def near(actual, expected, label):
    if expected is None:
        assert actual is None, f"{label}: expected null, got {actual}"
    else:
        assert actual is not None and abs(actual - expected) <= TOL, f"{label}: expected {expected}, got {actual}"


def check(result, expect, name):
    for a in expect.get("antennas", []):
        entries = result["antennas"].get(a["componentId"], {}).get("ports", {}).get(a["portId"], [])
        entry = next((e for e in entries if e["signalId"] == a["signalId"]), None)
        assert entry, f"{name}: {a['signalId']} should reach {a['componentId']} {a['portId']}"
        for field in ("inputDbm", "eirpDbm", "pathLossDb"):
            if field in a:
                near(entry[field], a[field], f"{name} {field}")
        if "chain" in a:
            assert [s["kind"] for s in entry["chain"]] == [s[0] for s in a["chain"]]
            for step, (_, loss, after) in zip(entry["chain"], a["chain"]):
                near(step["lossDb"], loss, f"{name} chain loss")
                near(step["powerAfterDbm"], after, f"{name} chain power")
    if "antennas" in expect and not expect["antennas"]:
        for r in result["antennas"].values():
            assert not [e for items in r["ports"].values() for e in items if e["evaluated"]], name
    for c in expect.get("cables", []):
        entry = result["cables"][c["cableId"]]["signals"][c["signalId"]]
        for field in ("inputDbm", "cableDb", "connectorsDb", "outputDbm"):
            if field in c:
                near(entry[field], c[field], f"{name} cable {field}")
    for t in expect.get("transfers", []):
        entry = next(x for x in result["components"][t["componentId"]]["transfers"]
                     if x["signalId"] == t["signalId"] and x["inputPort"] == t["inputPort"] and x["outputPort"] == t["outputPort"])
        for field in ("inputDbm", "lossDb", "outputDbm"):
            if field in t:
                near(entry[field], t[field], f"{name} transfer {field}")
    for p in expect.get("ports", []):
        near(result["ports"][p["key"]]["compositeDbm"], p["compositeDbm"], f"{name} port {p['key']}")
    for c in expect.get("components", []):
        for field in ("compositeInDbm", "compositeOutDbm"):
            if field in c:
                near(result["components"][c["componentId"]][field], c[field], f"{name} {field}")
    for sid, status in expect.get("signalStatus", {}).items():
        assert next(s for s in result["signals"] if s["signalId"] == sid)["status"] == status, f"{name}: {sid}"
    for cid, state in expect.get("antennaStates", {}).items():
        assert result["antennas"][cid]["state"] == state, f"{name}: {cid}"
    if "issueCodes" in expect:
        assert sorted(i["code"] for i in result["issues"]) == sorted(expect["issueCodes"]), name


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[c["name"] for c in GOLDEN["cases"]])
def test_golden_fixture(case):
    check(evaluate(case["input"]), case["expect"], case["name"])


def test_composite_and_conversions():
    assert abs(composite_dbm([30, 30]) - 33.0103) < 1e-4
    assert composite_dbm([None]) is None
    assert abs(watts_to_dbm(20) - 43.0103) < 1e-4


def test_no_extrapolation():
    loss, error = table_loss([dict(freqMHz=700, loss=1), dict(freqMHz=2700, loss=2)], 3500)
    assert loss is None and "no loss data" in error


def test_single_carrier_and_version():
    case = next(c for c in GOLDEN["cases"] if c["name"].startswith("D "))
    result = evaluate(case["input"], carrier_ids=["c2100"])
    assert [s["signalId"] for s in result["signals"]] == ["sB"]
    assert result["engine"] == RF_ENGINE
