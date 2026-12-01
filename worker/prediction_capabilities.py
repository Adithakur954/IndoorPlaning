"""What the prediction workers can compute, in the application's prediction
contract (contracts/prediction/capabilities.schema.json, version 1).

Metadata only: nothing here changes how a prediction is calculated. It lives
outside the worker packages on purpose: their model version hashes every .py
file in them, and describing them must not make saved results outdated.
The service runs `python -m prediction_capabilities` and serves the result at
GET /api/capabilities. A metric or option the workers do not compute is not
listed, so the application keeps it disabled.
"""
from __future__ import annotations

import json
import sys

from sionna_worker.job import BANDS, MAX_CELLS_PER_MAP

CONTRACT_VERSION = "1.0.0"


def _probe(device: str) -> tuple[bool, str | None]:
    """Does the backend really run on this device (one tiny kernel)?"""
    try:
        from sionna_worker.runtime import _try

        _try(device)
        return True, None
    except Exception as exc:  # noqa: BLE001 - any failure means "not usable"
        return False, f"{type(exc).__name__}: {exc}"[:200]


def _wifi_worker(model_version: str | None) -> dict:
    return {
        "name": "sionna_worker",
        "network": "wifi",
        "version": None,
        "modelVersion": model_version,
        "technologies": ["wifi"],
        "frequencyRangesMHz": [list(r) for r in BANDS.values()],
        "propagation": {"models": ["sionna-rt"], "reflection": True, "refraction": True,
                        "diffraction": True, "diffuseReflection": False},
        "antennaPatternFormats": ["isotropic"],
        "interference": False,
        "calibration": False,
        "multipleReceiverHeights": False,
        "verticalSections": False,
        "volumetric": False,
        "cancellation": "process-kill",
        "progress": "stage",
    }


def _cellular_worker(model_version: str | None) -> dict:
    return {
        "name": "cellular_worker",
        "network": "cellular",
        "version": None,
        "modelVersion": model_version,
        "technologies": ["lte", "nr"],
        "frequencyRangesMHz": [[400, 7125]],
        "propagation": {"models": ["sionna-rt"], "reflection": True, "refraction": True,
                        "diffraction": True, "diffuseReflection": False},
        "antennaPatternFormats": ["cuts"],
        "interference": True,
        "calibration": False,
        "multipleReceiverHeights": False,
        "verticalSections": False,
        "volumetric": False,
        "cancellation": "process-kill",
        "progress": "stage",
    }


WIFI_METRICS = [
    {"id": "rssi", "technologies": ["wifi"], "worker": "sionna_worker",
     "definition": "Predicted received power of the strongest AP at the receiver plane (dBm): AP conducted power + "
                   "antenna gain (isotropic EIRP) + receiver gain - path loss."},
    {"id": "snr", "technologies": ["wifi"], "worker": "sionna_worker",
     "definition": "Strongest AP's received power minus an assumed noise floor for its band and channel width. No interference."},
    {"id": "bestAp", "technologies": ["wifi"], "worker": "sionna_worker",
     "definition": "Index of the AP with the strongest received power."},
    {"id": "totalPower", "technologies": ["wifi"], "worker": "sionna_worker",
     "definition": "Sum of every AP's received power (dBm), all channels together."},
]


CELLULAR_METRICS = [
    {"id": "rsrp", "technologies": ["lte", "nr"], "worker": "cellular_worker",
     "definition": "Best cell's power per resource element: the sector's received carrier power less "
                   "10*log10(12 * resource blocks) (equal spread), plus handset gain less body loss."},
    {"id": "sinr", "technologies": ["lte", "nr"], "worker": "cellular_worker",
     "definition": "Best cell's RSRP over the other cells of the carrier (fully loaded) plus thermal noise "
                   "of one subcarrier and the handset noise figure."},
    {"id": "bestServer", "technologies": ["lte", "nr"], "worker": "cellular_worker",
     "definition": "Index of the sector (cell) with the highest RSRP."},
    {"id": "bestAntenna", "technologies": ["lte", "nr"], "worker": "cellular_worker",
     "definition": "Index of the antenna with the strongest received power."},
]



def capabilities(probe_devices: bool = True) -> dict:
    from sionna_worker.version import model_info

    wifi_version = None
    try:
        wifi_version = model_info()["modelVersion"]
    except Exception:  # noqa: BLE001
        pass
    cellular_version = None
    try:
        from cellular_worker.version import model_version as cellular_model_version

        cellular_version = cellular_model_version()
    except Exception:  # noqa: BLE001
        pass
    workers = [_wifi_worker(wifi_version)]
    metrics = list(WIFI_METRICS)
    max_antennas = None
    try:
        from cellular_worker.job import MAX_ANTENNAS

        workers.append(_cellular_worker(cellular_version))
        metrics += CELLULAR_METRICS
        max_antennas = MAX_ANTENNAS
    except Exception:  # noqa: BLE001 - the cellular worker is optional
        pass
    compute = {"cpu": None, "gpu": None, "gpuName": None, "known": False}
    notes = []
    if probe_devices:
        gpu, gpu_reason = _probe("gpu")
        cpu, cpu_reason = _probe("cpu") if not gpu else (True, None)
        compute = {"cpu": cpu if not gpu else None, "gpu": gpu, "gpuName": None, "known": True}
        if gpu_reason:
            notes.append(f"GPU not usable: {gpu_reason}")
        if cpu_reason:
            notes.append(f"CPU backend not usable: {cpu_reason}")
    return {
        "contractVersion": CONTRACT_VERSION,
        "source": "service",
        "workers": workers,
        "metrics": metrics,
        "compute": compute,
        "limits": {
            "resolutionM": [0.1, 10],
            "maxDepth": [0, 20],
            "samplesPerTx": [10000, 100000000],
            "maxCellsPerMap": MAX_CELLS_PER_MAP,
            "maxTransmitters": max_antennas,
            "receiverHeightM": [0, 20],
        },
        "notes": notes,
    }


if __name__ == "__main__":  # pragma: no cover
    json.dump(capabilities(probe_devices="--no-probe" not in sys.argv), sys.stdout)
