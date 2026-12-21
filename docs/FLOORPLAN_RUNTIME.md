# Floor-plan runtime and implementation rules

[Repository overview](../README.md) · [Reconstruction](FLOORPLAN_RECONSTRUCTION.md) · [Multi-floor workflow](MULTI_FLOOR_IMAGE_IMPORT.md)

Image-to-floor reconstruction is shared by Wi-Fi and Cellular. Network equipment, RF settings and network vocabulary remain separate. Optimisation must preserve geometry, scale interpretation, model selection, review requirements and engineering assumptions.

## Responsibility boundaries

| Layer | Responsibility | Future changes |
| --- | --- | --- |
| React / JavaScript | Calibration controls, draft state, floor alignment, review and planner-object conversion | Keep UI state and undoable project edits here. Do not move expensive reconstruction loops onto the browser thread. |
| Node API | Uploads, bounded queue, cancellation, worker lifecycle and result files | Reuse the process pool; do not launch a new model process for each reconstruction. |
| Python / ONNX Runtime | The trained U-Net model, GPU selection and model compatibility | Always use the trained model for product reconstruction. A missing or failed model is an explicit error; CPU fallback may run the same model. |
| Python with native libraries | RapidOCR, OpenCV preprocessing/vectorisation and GEOS/Shapely polygon operations | Preserve these integrations where they already execute efficiently in native code. Profile before replacing them. Python is not mandatory for ONNX inference in principle, but the current tested integration lives here. |
| Rust | Pure repeated geometric predicates: wall endpoint-to-segment proximity for topology and isolated-fragment checks | Add CPU hotspots here only with measured benefit, reference parity and documented input/output contracts. The kernel must not choose thresholds or alter detection policy. |

The Rust kernel is `service/src/bin/floorplan-geometry.rs`. It accepts JSON on stdin with `walls: [[[ax,ay],[bx,by]], ...]` and `tolerance`, in the worker's existing pixel coordinates. It returns `joined: [[aJoined,bJoined], ...]`. A wall cannot join to itself; degenerate segments are supported; the comparison is inclusive (`distance <= tolerance`). The Python bridge validates the response. If the binary is absent or fails, the existing Python/GEOS predicate remains available and the result records the fallback. This geometry fallback never substitutes a different segmentation model.

Build with:

```powershell
cargo build --release --locked --manifest-path service/Cargo.toml --bin floorplan-geometry
```

The worker searches `FLOORPLAN_GEOMETRY_BIN`, then the packaged `runtime/` directory, then `service/target/release/`. Desktop preparation builds and includes the executable. `FLOORPLAN_NATIVE=0` forces reference geometry for comparisons. `geometryBackend` in `result.json` reports the backend, call count and any fallback reason.

## Worker reuse and caches

The API keeps up to `FLOORPLAN_WORKERS` model processes (default 2, maximum 4). Each process serves one reconstruction at a time through a JSON-lines protocol (`python -m floorplan serve`). Model and OCR sessions remain loaded for subsequent jobs. Idle workers stop after two minutes to release memory; active workers remain subject to the job timeout. Cancelling one job kills its process, and a later job starts a fresh one. A device-setting change retires existing workers after their active requests finish.

The model's bounded label cache reuses segmentation only when the processed image bytes, tile mode and model path match. The OCR cache keys include image dimensions, image bytes and recognition threshold, and returns independent copies. Calibration changes still rerun the geometry pipeline: scale affects architectural thresholds, and nonuniform scale correction changes the processed image. Never just rescale an old room result and assume it is equivalent. Identical processed images can reuse model labels/OCR without recomputing inference. Restart workers when deploying changed model weights.

`metrics.workerPid`, `metrics.workerRequest`, `model.cached`, `model.seconds`, stage timings and device metadata make reuse observable. GPU use applies to ONNX inference; OCR, geometry and output generation still have CPU costs. Do not promise a fixed time for every drawing. A worker handling a large drawing can retain substantial RAM until it becomes idle.

## Calibration and navigation correctness

Entering lengths preserves an editable `calibrationDraft` in the batch, including points, both lengths, the stretch choice and typed sheet sizes. **Apply dimensions and process** applies that draft and queues metric reconstruction. The product uses three steps: Drawings and destination, Dimensions and review, Confirm import. Dimensions are normally supplied before the first reconstruction; the preview and result share the second screen. Calibration calculations wait for the preview's pixel transform; remounting the screen before its preview resolves must not read a null `previewScale`.

When calibration is applied during a running request, it is marked pending. The old request may finish, but its output cannot overwrite the latest scale: `finishDrawingReading` compares the submitted scale with the current one, discards stale geometry and queues a reading with the latest dimensions. Only the matching metric result becomes ready. Continuing requires completed geometry with a usable scale and either verification or explicit acceptance of estimated dimensions. The acceptance checkbox is not offered when no metric scale exists. There is no separate Approve action: final import confirmation approves the included results internally. Continuing opens an unfinished drawing with an explanation; exclusion is explicit. An open dimensions editor must be applied before continuing, even if a previous result exists.

A step error boundary offers a return to Drawings and destination while leaving batch state mounted. Closing the import still discards its drafts; a full application reload is not batch persistence. Navigation regression checks must cover Review/Back during processing, delayed previews, edited-but-unapplied lengths, calibration during a job, stale completion and final import confirmation. Excluded/cancelled drawings cannot be revived by late job completion. Adding floors calculates relative elevations without moving existing floors; replacement requires confirmation and preserves equipment and cables.

## Validation and performance evidence

```powershell
node --test test/multiFloorImport.test.js test/multiFloorImportUi.test.js test/floorplanWorkerPool.test.js test/floorplanApi.test.js test/floorplanBatchApi.test.js
node --test test/simpleFloorImport.test.js
node scripts/e2e-simple-floor-import.mjs
node scripts/e2e-viewer-controls.mjs
Push-Location worker
./.venv/Scripts/python.exe -m unittest tests.test_native_floorplan tests.test_floorplan_model
Pop-Location
cargo test --locked --manifest-path service/Cargo.toml --bin floorplan-geometry
```

Use `node scripts/bench-floorplan.mjs <existing-spec.json> [output-directory]` to compare reference geometry, a fresh native worker and a warm native worker. The benchmark writes new jobs under `outputs/` by default and does not update the source job or project. It checks exact equality of walls, rooms, openings, columns, furniture, scale and topology before reporting success. The input must be a local trusted job specification. Keep customer drawings and results out of Git.

A local run on the reported 10,348 × 5,302 drawing (processed at 8,000 × 4,099) measured 25.9 s reference, 23.3 s native cold and 15.4 s native warm. Outputs were identical: 732 walls, 37 rooms and 107 openings. These are one-machine, one-drawing measurements, not general latency guarantees. Further hotspots remain in wall extraction, joining/snapping and overlays. Compare representative drawings before migrating them; compiled OpenCV/GEOS calls do not automatically benefit from a Rust wrapper.

## Advanced reconstruction (on by default)

The import's "Advanced reconstruction (beta)" switch sends `options.reconstruction: "rebuild"`; off sends `"current"`, whose output is unchanged. `worker/floorplan/advanced.py` then reads the drawing in one of two ways:

- **CAD PDF with wall layers:** `cad_pdf.py` takes walls, doors, glass and columns from the PDF's own lines by layer name. No model runs.
- **Picture, scan or PDF without such layers:** the trained model labels the page, as in the current import.

Both feed `rebuild.py`, which makes walls, openings and rooms. `result.readFrom` is `"cad-lines"` or `"picture"`; `result.doubtful` lists what was left out and why.
