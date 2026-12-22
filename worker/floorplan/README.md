# Floor-plan reconstruction

[Repository overview](../../README.md) · [Model reference](../models/README.md) · [Node API](../../server/README.md)

This local Python pipeline converts floor-plan images and selected PDF pages into proposed walls, openings, rooms and other geometry. A CAD PDF is read from its own lines when its layers name the walls; everything else is read by the trained model. It also creates previews for calibration and review. Results are draft building geometry; the user verifies scale and reconstruction before applying them.

## Entry points and pipeline

| File                                                                   | Responsibility                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [**main**.py](__main__.py)                                             | Reconstruction jobs, previews, page thumbnails and device commands |
| [pipeline.py](pipeline.py)                                             | Reconstruction orchestration and timing/device metadata            |
| [advanced.py](advanced.py)                                             | The import used by default: chooses CAD lines or the model, then builds the result |
| [cad_pdf.py](cad_pdf.py)                                               | Walls, doors, glass and columns from the lines and layers of a CAD PDF |
| [rebuild.py](rebuild.py)                                               | Label map to walls, openings and rooms, through one connected wall graph |
| [true_size.py](true_size.py)                                           | Fits the floor and the picture under it to the printed lengths     |
| [printed_sizes.py](printed_sizes.py)                                   | One scale from all printed sizes together; names those that do not fit |
| [room_names.py](room_names.py)                                         | Joins the lines of a room name and gives it to the smallest room around it |
| [ocr.py](ocr.py)                                                       | Reads the text on the drawing (RapidOCR, GPU or CPU)               |
| [preprocess.py](preprocess.py)                                         | Image/PDF reading and preprocessing                                |
| [model.py](model.py)                                                   | ONNX segmentation, class definitions and compute-device handling   |
| [walls.py](walls.py), [vector.py](vector.py), [openings.py](openings.py), [rooms.py](rooms.py), [perimeter.py](perimeter.py) | Geometry extraction and topology of the earlier reconstruction |
| [graph.py](graph.py)                                                   | Wall joining and openings at any angle (option `"advanced"`); finds antenna and RF device symbols |
| [legend.py](legend.py), [colour.py](colour.py)                         | Wall materials from the drawing's legend; colour-coded drawings    |
| [printed_scale.py](printed_scale.py), [scale_auto.py](scale_auto.py)   | Scale proposals from drawing evidence                              |
| [native_geometry.py](native_geometry.py)                               | Bridge to the Rust geometry helper, with a Python fallback         |
| [evaluate.py](evaluate.py), [synthetic.py](synthetic.py)               | Comparison with a checked reference; a drawn test plan             |
| [overlay.py](overlay.py)                                               | Reconstruction review overlays                                     |

The [Node floor-plan route](../../server/routes/floorplan.js) connects to this worker. The interface uses the [floor drawing import](../../src/components/planner/multiFloor/MultiFloorImport.jsx) for one drawing or several: page selection, scale review, optional alignment and a final confirmation before geometry is added.

## Reconstruction methods

`options.reconstruction` selects the method. The three are separate, so the earlier results can still be reproduced.

| Value        | Used by                                                        | Method                                                                   |
| ------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `"rebuild"`  | The application, while **Advanced reconstruction (beta)** is on (default) | [advanced.py](advanced.py), described below                   |
| `"current"`  | The application, when that box is unticked                     | The earlier reconstruction in [pipeline.py](pipeline.py)                 |
| `"advanced"` | Direct worker jobs only                                        | The earlier reconstruction with the joining rules of [graph.py](graph.py) |

What `"rebuild"` does:

1. **Choose the source.** If a PDF has real lines on layers whose names mean walls (for example `A-WALL`), [cad_pdf.py](cad_pdf.py) reads walls, doors, glass and columns from those lines. No model runs. A picture, a scan or a PDF without such layers goes to the trained model. `result.readFrom` is `"cad-lines"` or `"picture"`; for a PDF read as a picture, the reason is in the warnings.
2. **Build the geometry.** [rebuild.py](rebuild.py) follows wall, column, door and window pixels as one continuous band. It turns the band into a connected graph, straightens it, measures each wall's own thickness, places doors and windows in their walls and takes the rooms from the closed areas. On a plain sketch, walls the model saw only in part are completed along the drawn lines.
3. **Name the rooms** from the printed text.
4. **Fit the printed lengths** (pictures with a scale only, next section).
5. **Report doubts.** What was found but not used is listed in `result.doubtful` with the reason.

These are general rules. They contain no names, sizes or positions of a particular drawing.

### Printed lengths

Many sketches are not drawn to scale, so the shape comes from the drawing and the lengths from the numbers on it. Every printed length whose arrow runs from wall to wall sets the distance between those walls. The picture is stretched the same way, so it still lies under the floor. Each size is reported in `result.scale.fit.sizes`, and its state is one of:

| State      | Meaning                                                                                  |
| ---------- | ---------------------------------------------------------------------------------------- |
| `used`     | The floor has this length                                                                |
| `conflict` | It cannot be true together with the others. The review asks once which one to follow     |
| `skipped`  | It was left out by the job options                                                       |
| `loose`    | Its arrow does not run from wall to wall, so it was not used                             |

The user's choice comes back as `options.printed_fit: { "use": [key] }`. A part without a printed length takes what the others leave, and the review says so. Drawings that are already to scale are not changed.

## Model and device prerequisites

Install [worker requirements](../requirements.txt) and obtain the model named by `MODEL_NAME` in `model.py`. The current default is `floorplan_unet_run6.onnx`; `FLOORPLAN_MODEL` overrides the path. Large model files are not installed by npm and are not tracked in this repository. See the [model reference](../models/README.md) for the class list, training provenance and evaluation limits.

Install one ONNX Runtime distribution appropriate to the platform; the variants share a module name and should not be installed together. The requirements select DirectML on Windows, CUDA ONNX Runtime on Linux x64, and CPU variants on the other listed platforms. Actual GPU use still requires a working provider and drivers.

The saved ONNX device choice is independent of Sionna's ray-tracing device. The app detects it at installation or first startup, uses the saved choice on later runs, and reports fallback if that GPU fails. Settings can trigger detection again. Text reading (OCR) follows the same choice: the GPU when it works, otherwise the CPU. `ocrDevice` in the result says which one was used.

Drawings are kept at up to 8,000 px on the long side. Those above 2,400 px are read by the model at full resolution in overlapping tiles of 1,536 px.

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

Application imports use `engine: "model"`, enforced by the Node API. Only a CAD PDF read from its own lines does without the model. For everything else, missing weights/runtime or inference errors fail the import explicitly; no classical reconstruction fallback is used. GPU-to-CPU fallback still runs the same trained model. Quick scan and method selection are removed from the product. Hybrid and classical paths remain available through direct Python jobs for offline evaluation and share downstream geometry extraction. Recognised symbols and pixel classes do not constitute a verified equipment inventory. Printed dimensions are read by OCR and can be misread, so check them in the review. Check wall continuity, openings, voids, room outlines and floor alignment against the original drawing.

## Checks

From the repository root:

```powershell
Push-Location worker
./.venv/Scripts/python.exe -m unittest tests.test_floorplan tests.test_printed_scale tests.test_multipage
./.venv/Scripts/python.exe -m unittest tests.test_floorplan_model tests.test_model_device
./.venv/Scripts/python.exe -m unittest tests.test_graph tests.test_wall_thickness tests.test_native_floorplan
# These are pytest files; unittest finds no tests in them (python -m pip install pytest):
./.venv/Scripts/python.exe -m pytest tests/test_cad_pdf.py tests/test_rebuild.py tests/test_true_size.py tests/test_printed_sizes.py tests/test_ocr_device.py
Pop-Location
```

A running application keeps its worker processes loaded: restart it after changing this Python code. Model-dependent checks may skip without the model/runtime. Synthetic-image regression results are not accuracy guarantees for arbitrary customer drawings. Further workflow details: [reconstruction](../../docs/FLOORPLAN_RECONSTRUCTION.md), [multi-floor import](../../docs/MULTI_FLOOR_IMAGE_IMPORT.md) and [client manual](../../docs/CLIENT_USER_MANUAL.md).
