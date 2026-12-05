"""The model's device is chosen once and saved; every run opens the model on it with no trial."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from floorplan import model as net

needs_model = unittest.skipUnless(net.available(), "model file or onnxruntime not present")
WORKER = Path(__file__).resolve().parents[1]


def fresh():
    net._session = None
    net._device = {}


@needs_model
class DeviceChoiceTest(unittest.TestCase):
    def tearDown(self):
        fresh()

    def test_forced_cpu_is_saved_and_used(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "device.json"
            record = net.detect(file, force="cpu")
            self.assertEqual(record["device"], "cpu")
            self.assertEqual(record["chosenBy"], "user")
            self.assertEqual(json.loads(file.read_text())["device"], "cpu")
            fresh()
            with mock.patch.object(net, "DEVICE_FILE", file), mock.patch.dict(os.environ, {"FLOORPLAN_DEVICE": ""}):
                net._get_session()
                self.assertEqual(net.device_info()["device"], "cpu")
                self.assertEqual(net.device_info()["provider"], "CPUExecutionProvider")

    def test_detect_takes_the_gpu_only_when_a_real_run_works(self):
        import onnxruntime as ort

        with tempfile.TemporaryDirectory() as tmp:
            record = net.detect(Path(tmp) / "device.json")
            gpu = net._gpu_provider(ort)
            if gpu:
                self.assertIn(record["device"], ("gpu", "cpu"))
                if record["device"] == "gpu":
                    self.assertEqual(record["provider"], gpu)
                    self.assertGreater(record["runSeconds512"], 0)
                else:
                    self.assertIn("gpuError", record)
            else:
                self.assertEqual(record["device"], "cpu")

    def test_saved_gpu_without_a_gpu_build_falls_back_with_a_reason(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "device.json"
            file.write_text(json.dumps({"device": "gpu", "provider": "CUDAExecutionProvider"}))
            with mock.patch.object(net, "DEVICE_FILE", file), \
                    mock.patch.object(net, "_gpu_provider", return_value=None), \
                    mock.patch.dict(os.environ, {"FLOORPLAN_DEVICE": ""}):
                net._get_session()
                info = net.device_info()
            self.assertEqual(info["device"], "cpu")
            self.assertIn("not available", info["fallback"])

    def test_environment_overrides_the_file(self):
        with mock.patch.dict(os.environ, {"FLOORPLAN_DEVICE": "cpu"}):
            self.assertEqual(net.saved_device()["device"], "cpu")
            net._get_session()
            self.assertEqual(net.device_info()["device"], "cpu")

    def test_a_failed_gpu_run_moves_to_the_cpu(self):
        net._to_cpu("out of GPU memory")
        out = net._session.run(None, {"image": np.zeros((1, 3, 256, 256), np.float32)})
        self.assertEqual(net.device_info()["fallback"], "out of GPU memory")
        self.assertEqual(out[0].shape[-2:], (256, 256))

    def test_cli_device_cpu_then_show(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = str(Path(tmp) / "d.json")
            env = {**os.environ, "FLOORPLAN_DEVICE": ""}
            done = subprocess.run([sys.executable, "-m", "floorplan", "device", "cpu", "--file", file],
                                  cwd=WORKER, capture_output=True, text=True, env=env, timeout=120)
            self.assertEqual(done.returncode, 0, done.stderr)
            info = json.loads(done.stdout.strip().splitlines()[-1])
            self.assertEqual((info["status"], info["device"]), ("done", "cpu"))
            shown = subprocess.run([sys.executable, "-m", "floorplan", "device", "show", "--file", file],
                                   cwd=WORKER, capture_output=True, text=True, env=env, timeout=120)
            self.assertEqual(json.loads(shown.stdout.strip().splitlines()[-1])["device"], "cpu")


if __name__ == "__main__":
    unittest.main()
