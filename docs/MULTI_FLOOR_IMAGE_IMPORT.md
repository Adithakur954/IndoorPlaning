# Floor drawing import: one or several floors

[Repository overview](../README.md) | [User manual](USER_MANUAL.md) | [Runtime ownership](FLOORPLAN_RUNTIME.md) | [Reconstruction and accuracy](FLOORPLAN_RECONSTRUCTION.md)

The shared building importer supports Wi-Fi and Cellular projects. Their equipment, RF settings and terminology stay separate. Drawings create building geometry, never network equipment.

## Three steps

Open **Imports & logs / Import floor drawings (PNG / JPG / PDF)**. The same dialog handles a single image and a set of drawings.

| Step | Required actions | Optional actions |
| --- | --- | --- |
| Drawings and destination | Select images/PDF pages. Choose an empty initial floor, add above, add below, or replace a selected floor's plan. Confirm replacement after reading its impact. | Edit the new floor name, floor-to-floor spacing, clear height or rotation; use background-only tracing. |
| Dimensions and review | The drawing is already being read when this opens. Check the scale found on it: **Yes, use this scale**, or **Change a length**. Review the result here. Inspect each included drawing. | One-length calibration with a not-stretched confirmation; checked whole-drawing size; OCR dimension suggestions; edit dimensions; re-run; exclude/restore; align to a reference floor. |
| Confirm import | Check destination actions, elevations, building preview and exclusions; click Import N floors. | Return to correct a drawing or destination. |

There is no separate Approve stage/button. Continuing opens an unfinished drawing and explains what remains. A drawing can be left out only by explicit exclusion/cancellation/rejection. The confirmation lists excluded drawings. Reading starts by itself as soon as a drawing is added; no length is asked first. A new scale re-uses the saved model labels and text, so the redo takes seconds.

## Placement and existing projects

An untouched initial floor is reused. Once planning exists, the default is a new floor above the highest floor. An empty floor can still be selected explicitly. Names are suggested from filenames and can be edited for new floors.

For above/below, choose a reference floor. Several drawings using the same reference and direction occupy successive offsets, accumulating each drawing's floor-to-floor spacing. The existing floors are never shifted. Elevation collisions are reported with the conflicting floor; choose another reference or adjust spacing. Excluded rows retain their position in the intended stack, so excluding one drawing does not silently move the others.

Replacing a plan requires explicit confirmation and removes its old rooms, walls, openings, furniture and background. Existing equipment and cables remain for position checks. Background-only replacement retains geometry. Adding floors preserves existing geometry and network planning.

All imports are one undoable plan edit. Closing before import changes nothing in the project. Completed imports participate in normal autosave, reopening, project duplication and project export/import. The in-progress dialog is not persisted across a full application reload.

## Dimensions and reconstruction

**The printed lengths are the real ones.** Many sketches are not drawn to scale, so with advanced reconstruction every printed length whose arrow runs from wall to wall sets the distance between those walls, and the background picture is stretched band by band to lie under the floor (`worker/floorplan/true_size.py`, reported in `result.scale.fit`). A part without a printed length takes what the others leave, and the review says so. Only a length that cannot be true together with the others (nothing would be left between them) is not forced: the review names it and asks once, **Use … instead** or **Keep these lengths**. Drawings that are to scale (a long row of agreeing sizes, CAD lines) are not changed, and a different length given by the user wins. The scale comes from all sizes printed on the drawing together. Sizes that do not fit the others are listed, and the scale must be confirmed once before import. A length is asked for only when no usable size is printed. **Change a length** opens the editor below with the points and lengths already filled in.

Click A and B at the ends of a known length, then C and D on a length in the other direction. Enter the actual endpoint distances in the displayed units; click **Apply dimensions and process**. Two directions detect and correct a stretched image. A single length requires the **not stretched (A-B only)** confirmation. Whole-drawing dimensions must refer to the complete image, including margins, and require checking before verification.

A number typed into a length field is an editable draft until applied. Points, lengths and stretch choices survive navigation. Editing dimensions on an existing result requires applying them before continuing. A delayed preview cannot overwrite calibration. A result from an older scale is discarded and reprocessed with the current scale. Excluded drawings cannot be revived by late job completion.

Normal reconstruction always uses the trained local U-Net. A model failure is reported explicitly. The API also supports pixel-only inspection, but those results cannot become engineering geometry without metric calibration. Scale changes rerun the geometry pipeline rather than simply stretching an old result. The worker may reuse compatible model labels and OCR through its bounded caches.

Model inference uses the configured supported GPU or the same model on CPU. OCR, geometry and output creation also consume CPU time. The API reuses model processes; startup and large drawings still take time. Python, native libraries and Rust responsibilities are documented in [FLOORPLAN_RUNTIME.md](FLOORPLAN_RUNTIME.md).

## Optional alignment

Open alignment within Dimensions and review. Choose a reference drawing and use matching shafts, stairs, columns or corners to translate/rotate the imported plan. Alignment is rigid; it does not change calibration. Compare corresponding features before importing. Alignment is manual, not inferred from network equipment.

## Code ownership

| File | Responsibility |
| --- | --- |
| `src/components/panels/DataPanel.jsx` | One common entry for single and multiple drawings in either workspace. |
| `src/components/planner/multiFloor/MultiFloorImport.jsx` | Three-step navigation, uploads, batch state, cancellation and worker queue. |
| `src/components/planner/multiFloor/DestinationStage.jsx` | Placement, references, replacement confirmation and optional settings. |
| `src/components/planner/multiFloor/CalibrateStage.jsx` | Embedded dimensions editor and calibration drafts. |
| `src/components/planner/multiFloor/ReviewStages.jsx` | Results, exclusions, optional alignment and final building preview. |
| `src/utils/floorImportFlow.js` | Default/relative destinations, readiness and action text. |
| `src/utils/batchImport.js` | Scale/job state, collision checks and one immutable, undoable plan change. |

Internal compatibility components and target modes remain available to existing callers/tests; the product entry exposes the three steps above. Final confirmation marks included results approved internally for the existing batch-apply contract. Do not restore a second approval workflow in the product UI.

## Limits

| Limit | Value |
| --- | --- |
| File size | 60 MB |
| Drawings per batch | 40 |
| PDF thumbnails | First 200 pages |
| API model workers | Default 2, at most 4 |
| Job timeout | 10 minutes |
| Calibration preview | 1800 px long side |
| Stored image | Up to 2400 px long side, JPEG quality 0.85 |
| PDF reconstruction | 200 dpi |

Large files are decoded one at a time. PDF pages are opened separately. Reconstruction remains approximate; area based on summed rooms counts overlaps twice. Picture-only floors have no measured geometry area. 3D shows building geometry rather than floor background pictures. Imported geometry can invalidate saved RF predictions; background-only imports do not change the building geometry stamp. Predictions remain per floor.

## Validation

```powershell
node --test test/simpleFloorImport.test.js test/multiFloorImport.test.js test/multiFloorImportUi.test.js
npm run build
node scripts/e2e-simple-floor-import.mjs
```

The browser regression mounts the actual importer with production CSS and synthetic image/API results. It covers three-step navigation, the scale check, 90/40 calibration reaching the trained-model request, first/above/below/replacement destinations, confirmation, multiple drawings, preserved planning and explicit exclusions. It writes screenshots and check results under `outputs/simple-floor-import-e2e/`. This verifies UI/state integration, not segmentation accuracy. Real worker/PDF API coverage lives in `test/floorplanApi.test.js`, `test/floorplanBatchApi.test.js` and the worker tests.

The older `scripts/e2e-multi-floor-import.mjs` targets the previous seven-stage UI and is historical; use the regression above for current navigation. Keep real customer drawings, generated jobs and project databases out of Git.

## Historical benchmark

These measurements predate the three-step UI and persistent model pool. They describe the tested synthetic fixtures, not current production latency guarantees. See [runtime measurements](FLOORPLAN_RUNTIME.md) for later cold/warm worker evidence.

Measured with `node scripts/bench-multi-floor-import.mjs` (results in
`worker/out/multi-floor-import/benchmark.{json,md}`) on the development PC
(Windows 11, Node 24, 24 CPU threads, 2 worker slots). Each drawing is a
synthetic 46 x 30 m office floor, 1840 x 1200 px PNG (~9 rooms, 8 doors,
8 windows), reconstructed with the learned model ("auto" engine, no OCR); the
base project has one Ground floor, the batch adds B1, F1, F2…

| Floors | Upload all (s) | PDF set upload + thumbnails (s) | PDF page render (s/page) | Reconstruction all (s) | per drawing (s) | Apply (ms) | Plan JSON (KB) | of which pictures (KB) | Save (ms) | Reopen (ms) | IDA (KB) | IDA export / import (ms) | Browser open 2D (ms) | Browser 3D building (ms) | Browser JS heap (MB) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 5 | 2.8 | 1.2 | 0.68 | 17.4 | 3.5 | 1 | 833 | 795 | 34 | 5 | 189 | 38 / 29 | 469 | 395 | 30 |
| 10 | 5.3 | 1.2 | 0.65 | 28.2 | 2.8 | 1 | 1631 | 1550 | 24 | 7 | 361 | 48 / 47 | 363 | 301 | 30 |
| 20 | 10.5 | 1.2 | 0.65 | 56.1 | 2.8 | 2 | 3264 | 3099 | 49 | 32 | 720 | 177 / 160 | 431 | 290 | 41 |

* Reconstruction scales linearly: two jobs at a time, ~2.8 s per drawing
  (the first run includes model start-up).
* Peak memory of one worker process (resident, sampled every 20 ms): **1.43 GB**
  for one floor picture (3.5 s); **3.0 GB** for one A1 sheet rendered at
  200 dpi (6622 x 4677 px, 53 s). With 2 slots plan for ~3–6 GB free RAM.
* Storage is dominated by the floor pictures (~155 KB per floor as JPEG);
  geometry is ~8 KB per floor. The IDA (zip) is ~22 % of the plan JSON.
* "Browser open 2D" is navigation until every floor tab and the floor picture
  are shown; "3D building" is the click until two frames after Building mode
  (headless Chrome, software WebGL). Single measurements, not averages.
* The SQLite file size is not reported: the store runs in WAL mode, so the main
  file lags behind the write-ahead log; the plan JSON size above is what a
  project row holds.
* The browser E2E (5 drawings, 2 reconstruction jobs) measured: opening 6 files 238 ms,
  processing ≈ 27 s, apply ≈ 285 ms (including React render), reopen 214 ms,
  IDA ≈ 97.5 KB for that smaller-picture project, a 5-page PDF with thumbnails
  ≈ 1.5 s.
