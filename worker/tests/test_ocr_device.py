"""The text reader follows the model's device: the GPU when there is one, else the CPU, and the CPU when the GPU fails."""
import numpy as np
import pytest

from floorplan import model, ocr


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    monkeypatch.setattr(ocr, "_ENGINE", None)
    monkeypatch.setattr(ocr, "_DEVICE", "cpu")


@pytest.mark.parametrize("saved, provider, gpu", [
    ({}, "DmlExecutionProvider", True), ({"device": "gpu"}, "DmlExecutionProvider", True), ({"device": "gpu"}, "CUDAExecutionProvider", True),
    ({"device": "cpu"}, "DmlExecutionProvider", False), ({}, None, False)])
def test_same_device_rule_as_the_model(monkeypatch, saved, provider, gpu):
    monkeypatch.setattr(model, "saved_device", lambda: saved)
    monkeypatch.setattr(model, "_gpu_provider", lambda ort, wanted=None: provider)
    assert bool(ocr._gpu_params()) == gpu


@pytest.mark.parametrize("fails_at", ["start", "run"])
def test_a_gpu_that_fails_is_replaced_by_the_cpu(monkeypatch, fails_at):
    import rapidocr

    class Fake:
        def __init__(self, params=None):
            self.gpu = bool(params)
            if self.gpu and fails_at == "start":
                raise RuntimeError("no GPU")

        def __call__(self, gray):
            if self.gpu:
                raise RuntimeError("device removed")
            return None

    monkeypatch.setattr(rapidocr, "RapidOCR", Fake)
    monkeypatch.setattr(ocr, "_gpu_params", lambda: {"x": True})
    assert ocr._read_text(np.zeros((8, 8), np.uint8)) == []
    assert ocr.device() == "cpu"
