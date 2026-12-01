"""The capabilities description served at GET /api/capabilities (contract v1)."""
import json
import unittest
from pathlib import Path

import prediction_capabilities as pc

SCHEMA = Path(__file__).resolve().parents[2] / "contracts" / "prediction" / "capabilities.schema.json"


class CapabilitiesTest(unittest.TestCase):
    def test_describes_both_workers_and_only_computed_metrics(self):
        caps = pc.capabilities(probe_devices=False)
        self.assertEqual(caps["contractVersion"].split(".")[0], "1")
        self.assertEqual([w["name"] for w in caps["workers"]], ["sionna_worker", "cellular_worker"])
        ids = {(m["id"], tuple(m["technologies"])) for m in caps["metrics"]}
        self.assertIn(("rssi", ("wifi",)), ids)
        self.assertIn(("rsrp", ("lte", "nr")), ids)
        # not computed by the current workers: never advertised
        self.assertFalse(any(m["id"] == "sinr" and "wifi" in m["technologies"] for m in caps["metrics"]))
        self.assertFalse(any(m["id"] in ("rsrq", "throughputDl") for m in caps["metrics"]))
        self.assertEqual(caps["compute"]["known"], False)
        self.assertEqual(caps["limits"]["maxCellsPerMap"], 1_000_000)

    def test_required_fields_of_the_schema_are_present(self):
        schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
        caps = pc.capabilities(probe_devices=False)
        for key in schema["required"]:
            self.assertIn(key, caps)
        allowed = set(schema["properties"])
        self.assertTrue(set(caps) <= allowed, set(caps) - allowed)
        worker_keys = set(schema["properties"]["workers"]["items"]["properties"])
        for w in caps["workers"]:
            self.assertTrue(set(w) <= worker_keys, set(w) - worker_keys)

    def test_describing_the_workers_does_not_change_their_model_version(self):
        # the module is outside the worker packages, whose .py files are hashed
        self.assertFalse((Path(pc.__file__).parent / "sionna_worker" / "prediction_capabilities.py").exists())
        self.assertEqual(Path(pc.__file__).parent.name, "worker")


if __name__ == "__main__":
    unittest.main()
