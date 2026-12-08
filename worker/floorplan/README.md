# Floor-plan reconstruction

[Repository overview](../../README.md) · [Model reference](../models/README.md) · [Node API](../../server/README.md)

This local Python pipeline converts floor-plan images and selected PDF pages into proposed walls, openings, rooms and other geometry. It also creates previews for calibration and review. Results are draft building geometry; the user verifies scale and reconstruction before applying them.

## Entry points and pipeline

| File                                                                   | Responsibility                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [**main**.py](__main__.py)                                             | Reconstruction jobs, previews, page thumbnails and device commands |
| [pipeline.py](pipeline.py)                                             | Reconstruction orchestration and timing/device metadata            |
| [preprocess.py](preprocess.py)                                         | Image/PDF reading and preprocessing                                |
| [model.py](model.py)                                                   | ONNX segmentation, class definitions and compute-device handling   |
| [walls.py](walls.py), [openings.py](openings.py), [rooms.py](rooms.py) | Geometry extraction and topology                                   |
| [printed_scale.py](printed_scale.py), [scale_auto.py](scale_auto.py)   | Scale proposals from drawing evidence                              |
| [overlay.py](overlay.py)                                               | Reconstruction review overlays                                     |

The [Node floor-plan route](../../server/routes/floorplan.js) connects to this worker. The interface uses [FloorplanImport](../../src/components/planner/FloorplanImport.jsx) and the [multi-floor import wizard](../../src/components/planner/multiFloor/MultiFloorImport.jsx). Batch import includes page selection, scale review, alignment and approval before committing geometry.

## Model and device prerequisites

Install [worker requirements](../requirements.txt) and obtain the model named by `MODEL_NAME` in `model.py`. The current default is `floorplan_unet_run6.onnx`; `FLOORPLAN_MODEL` overrides the path. Large model files are not installed by npm and are not tracked in this repository. See the [model reference](../models/README.md) for the class list, training provenance and evaluation limits.

Install one ONNX Runtime distribution appropriate to the platform; the variants share a module name and should not be installed together. The requirements select DirectML on Windows, CUDA ONNX Runtime on Linux x64, and CPU variants on the other listed platforms. Actual GPU use still requires a working provider and drivers.

The saved ONNX device choice is independent of Sionna's ray-tracing device. The app detects it at installation or first startup, uses the saved choice on later runs, and reports fallback if that GPU fails. Settings can trigger detection again.

From the repository root:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m floorplan device show
# Requires the model; runs a real device probe and saves the result:
./.venv/Scripts/python.exe -m floorplan device detect
Pop-Location
```

`FLOORPLAN_DEVICE_FILE` changes the saved-device file location; `FLOORPLAN_DEVICE=gpu|cpu` overrides the saved choice. These variables name configuration, not credentials.

## Job interface and outputs

See [runtime ownership, Rust kernels and calibration invariants](../../docs/FLOORPLAN_RUNTIME.md) before changing this pipeline. The API uses persistent model workers and bounded segmentation/OCR caches. A Rust endpoint-proximity kernel accelerates repeated geometry checks while GEOS remains the reference fallback; it does not replace the trained model or change architectural thresholds.

Run `python -m floorplan job.json` from `worker/` with the worker environment. The job supplies `image`, `out_dir`, optional `scale` and `options`. The CLI also supports `preview` and `thumbs`; PDF page indexes are zero-based in this worker interface. See `__main__.py` for accepted flags rather than assuming they match UI page numbering.

Application imports require the trained model (`engine: "model"`), enforced by the Node API. Missing weights/runtime or inference errors fail the import explicitly; no classical reconstruction fallback is used. GPU-to-CPU fallback still runs the same trained model. Quick scan and method selection are removed from the product. Hybrid and classical paths remain available through direct Python jobs for offline evaluation and share downstream geometry extraction. Recognised symbols and pixel classes do not constitute a verified equipment inventory. Printed dimensions are scale evidence to review, not guaranteed measurements. Check wall continuity, openings, voids, room outlines and floor alignment against the original drawing.

## Checks

From the repository root:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m unittest tests.test_floorplan tests.test_printed_scale tests.test_multipage
./.venv/Scripts/python.exe -m unittest tests.test_floorplan_model tests.test_model_device
Pop-Location
```

Model-dependent checks may skip without the model/runtime. Synthetic-image regression results are not accuracy guarantees for arbitrary customer drawings. Further workflow details: [reconstruction](../../docs/FLOORPLAN_RECONSTRUCTION.md), [multi-floor import](../../docs/MULTI_FLOOR_IMAGE_IMPORT.md) and [client manual](../../docs/CLIENT_USER_MANUAL.md).
