# Multi-floor image and PDF import

Build or extend a multi-storey building from several floor drawings in one pass:
pictures (PNG, JPG) and PDF pages (one or many per file) each become a floor,
with its own scale, level, clear height, import mode, review and alignment, and
are committed to the project as **one** undoable change.

It is a front end on the existing reconstruction (see
[FLOORPLAN_RECONSTRUCTION.md](FLOORPLAN_RECONSTRUCTION.md)): the same Python
worker, the same `reconstructionToPlan` conversion and the same plan model. All geometry reconstruction uses the trained U-Net model; there is no Quick scan or automatic classical-method selection.

## Where it is

**Imports & logs**:

* **Building from floor drawings** section: drop several drawings on it or click
  **Import several floors (PNG / JPG / PDF)**, or **Open the multi-floor import…** and add them there.
* The existing **Choose floor plan** button of the single-floor import accepts several files: more than one opens the
  multi-floor import. One picture uses the same trained-model workflow on the selected floor.

## Workflow (wizard stages)

| Stage | What happens |
| --- | --- |
| 1. Select files | Add pictures and PDFs (several at a time, drag and drop). Files that are not PNG/JPG/PDF, empty or over 60 MB are refused with the reason. A PDF shows its pages as thumbnails: pick all, single pages, a range ("2-4, 7"), or deselect pages; each picked page becomes its own drawing. |
| 2. Configure | One row per drawing: thumbnail, file (and "page N of M"), floor name, target, elevation, floor-to-floor, clear height, sheet width × height, turn (0/90/180/270), import mode, scale status, status, remove. Rows can be reordered; selected rows can be bulk edited (mode, clear height, floor-to-floor, size, copy a verified scale). |
| 3. Reconstruct | The model reads every drawing at once (two at a time), **before any scale is set**. When sizes are printed on the drawing it takes the scale from them (*Suggested*) and the result is in metres; otherwise it shows what it found in pixels (overlay, counts) and the drawing waits for a scale. |
| 4. Calibrate | Per drawing: A–B and C–D reference lengths (pre-placed on the printed sizes the model found, for checking), or a typed sheet size; copy a verified scale to other drawings. Setting a scale runs the model again with it. |
| 5. Review | Each drawing on its own: drawing + detected geometry, counts, confidence, warnings; approve, reject, correct the calibration, re-run, change mode, skip, cancel. **Approve selected** / **Approve all ready**. |
| 6. Align | Lay a drawing on a reference floor (a project floor or another drawing of the batch): shift X/Z and turn, overlay with opacity, or reference point pairs (lift shaft, stair, column, corner). |
| 7. Import | Building preview (floors by elevation, basements, height, footprint, area and its basis, stack sketch, warnings) and **Import N approved drawings**. |

New drawings are read by the model (**Reconstruct floor plan**). Background-only import is also available for manual tracing; it does not generate geometry. Image-only batches (every row "Background only") skip
Reconstruct and Review: their rows are approved when the picture has been
placed at its scale.

## Architecture

```
DataPanel / FloorplanImport  ──(several files)──►  MultiFloorImport (wizard state: files, rows, settings, queue)
                                                     │  ConfigureStage, CalibrateStage, ReviewStage, AlignStage, ImportStage
                                                     │
   browser (no upload):  raster() → JPEG picture, detectRooms() quick scan
   worker (upload):      /api/floorplan/uploads (+/pages) → /jobs/:id/run → reconstructionToPlan
                                                     │
                       pure utilities (unit tested, no React):
                         floorNaming.js     names → levels, natural order
                         floorElevations.js stacking, split levels, issues
                         batchImport.js     rows, calibration, issues, apply (one new plan)
                         floorAlignment.js  rigid fit, moving a draft
                         buildingPreview.js stack summary and area basis
                                                     │
PlannerPage.applyFloorBatch ── mutate(applyBatchImport(plan, rows)) ── one history step, autosave
```

Each row (drawing) keeps its own `calibration`, `draft` (rooms, walls,
openings, furniture in metres), `image` (the background picture),
`alignment`, `review` and `status`. Drafts live only in the wizard; nothing
reaches the plan until **Import**. Closing or cancelling the wizard leaves the
project exactly as it was and deletes the batch's uploads on the worker.

## Formats

| Input | Read by | Notes |
| --- | --- | --- |
| PNG, JPG | browser (`createImageBitmap`) for background-only pictures; trained worker for reconstruction | Reconstruction always uploads to the local worker. |
| PDF (one or more pages) | worker (pypdfium2) | Always uploaded: page count and 220 px thumbnails of every page (up to 200), then a preview (1800 px long side) of each picked page. |
| Corrupt or unreadable file | refused in "Select files" with the reason; the other files go on | |

## Multi-page PDFs

* `POST /api/floorplan/uploads` returns `pages` and `thumbnails` (`thumb-<n>.png`,
  each with its pixel and point size).
* `POST /api/floorplan/uploads/:id/pages {page, rotate}` makes a page its own
  drawing: a new upload id with a hard link (or copy) of the file and a preview
  of that page. Pages are numbered from 0 in the API and from 1 in the UI; the
  filename and page number are kept on the floor (provenance).
* **Page numbers are validated and never substituted.** A page that does not
  exist (`Page 5 does not exist: the document has 4 pages.`), a negative,
  fractional, empty or non-numeric page is refused (422 / `PageError`); a run
  for another page than the drawing's is refused. The worker used to clamp an
  out-of-range page to the last page; it no longer does.
* Each page is calibrated and reconstructed on its own.

## Floor names

`src/utils/floorNaming.js` reads levels from the file name (or the typed name):

| Written | Level |
| --- | --- |
| B2, B1, Basement 1, Basement 2, Cellar | −2, −1 … |
| GF, G, Ground, Ground Floor, Level 0, L0 | 0 |
| LGF / UGF | −0.5 / +0.5 (between) |
| MZ, Mezzanine | +0.5 (between ground and F1; type the elevation for another one) |
| F1, 1F, Floor_01, First Floor, Level 1, L1 | 1 |
| Second … Tenth Floor, Floor 12, Level 3 | n |
| Typical Floor 3-6, F3-F6 | a typical range (several floors) |
| Terrace, Roof | above the highest numbered floor |

A name that gives no level ("img_008.png", "scan.png") is suggested for an
existing floor that has nothing yet (no picture, rooms or walls), lowest first;
with none free it becomes a new floor **above the project's top floor**, never
at 0 m on top of an existing floor.

Names are **suggestions only**. Rows are ordered by the parsed level, unknown
names after them in natural order ("F2" before "F10"), never by upload or
alphabetical order. Typing a new name re-reads its level; every elevation can be
typed over. A suggested name that clashes with a project floor or another row
gets a suffix ("F2 (2)").

## Elevations and heights

Settings: **ground floor elevation** (0 m), **floor-to-floor** (3.2 m),
**basement floor-to-floor** (3.2 m), **clear height** (3 m).

* Levels above ground stack by floor-to-floor, basements by the basement
  spacing: B2 −6.4, B1 −3.2, GF 0, F1 3.2, F2 6.4 with the defaults.
* Any row's elevation, floor-to-floor or clear height can be typed; the rows
  above follow a typed elevation (irregular, podium and mezzanine levels).
* Floor-to-floor (structural spacing) and clear height (room height) are
  separate values; clear height goes on the new floor (`clearHeightM`) and on
  the rooms of its draft.
* With no ground floor in the batch, the batch stacks on the project's existing
  floors: F4 and F5 added to a building whose top is F3 at 10.4 m get 13.6 and
  16.8 m.
* Two rows at the same elevation are an **error** unless one is ticked **split
  level**; a clear height above the floor-to-floor is a **warning**; landing on
  an existing floor's elevation is a warning.

## Floor targets

| Target | Effect |
| --- | --- |
| New floor | A floor with a new stable id, inserted by elevation. |
| Existing floor | Geometry **added** to a project floor (its rooms, walls, equipment stay). |
| Replace background only | Only the floor's picture changes; geometry and equipment untouched; no RF change. |
| Reconstruct existing floor | **Append** (add) or **Replace** (rooms, walls, openings, furniture of that floor are swapped). Replace lists what will be removed and the equipment on the floor, and needs a ticked confirmation. Equipment is never moved or deleted; it is listed under "equipment to review" in the import record. |
| Typical floors | One drawing → floors over a range (e.g. 3–6): the first gets the geometry, the others are architectural copies (`duplicateFloor` with components off). BTS, radio units, antennas, APs and cables are **not** copied; to copy equipment use Add floor → Duplicate later. |

Duplicates are prevented: two rows with the same name or the same existing
target, a name clashing with a project floor, and re-applying the same batch
(each drawing's `importKey` is recorded) are refused.

## Calibration

Statuses: **Uncalibrated**, **Estimated** (picture size only), **Suggested**
(copied from another drawing or OCR, not checked on this one),
**User-verified** (two lengths clicked on this drawing, or a typed size with
"I checked this size on the drawing").

* A–B gives the horizontal scale, C–D the vertical one; "not stretched" uses
  A–B for both. A typed width and height correct a stretched scan (aspect).
* **Read printed sizes** runs the worker's OCR on the drawing and suggests a
  scale from printed room sizes (Suggested).
* **Copy to N selected** (calibrate stage) or **Copy verified scale from…**
  (configure bulk bar) gives other drawings the same px/m (for
  sheets plotted at the same scale and resolution); they become Suggested.
* Unverified geometry (Estimated/Suggested with reconstruction) needs a
  ticked **accept unverified** in the review, and is recorded as
  `engineeringReady: false`. A background-only drawing never counts as
  engineering geometry.

## Import modes

Standard: **Reconstruct floor plan**, using the trained U-Net model.

| Mode | Engine | Result |
| --- | --- | --- |
| A. Background only | browser | The picture at its calibrated size; no geometry. |
| Reconstruct floor plan | Python worker with trained U-Net | Rooms, walls, doors, windows, columns, confidence, overlay. |

The mode is set per row or for the selected rows.

## Queue

Row states: Waiting, Uploading, Reading, Calibration required, Calibrated,
Detecting rooms, Reconstructing, Review required, Ready, Failed, Imported,
Cancelled, Skipped. The review stage shows overall progress (done / failed /
running of total).

* A drawing without a scale is read in pixels first (status *Calibration
  required* with the model's overlay); once a scale is set it is queued again
  and read in metres.
* Two drawings are processed at a time in the browser; the worker runs
  `FLOORPLAN_WORKERS` jobs at once (default 2, at most 4) with a queue of 40 and
  a 10-minute limit per job.
* **Pause** / **Continue** (running drawings finish), **Cancel batch**, cancel
  one drawing (stops its worker process: `POST /jobs/:id/cancel`), **Re-run**,
  **Skip**. A failure does not stop the others.
* The wizard deletes only its own uploads when it closes; the worker's cleanup
  of old jobs skips queued and running jobs, and deleting a PDF upload does not
  remove the pages made from it.

## Alignment

Rigid only: shift (X, Z) and a turn about the picture's centre. The scale is
never changed; when reference points disagree in spread (scale ratio far from
1) a warning says to recalibrate that drawing instead.

* Reference: any project floor or another drawing of the batch, drawn under the
  current drawing with an opacity slider.
* Typed shift / turn, or point pairs (click a point on the drawing, then the
  same point on the reference: lift shaft, stair, column, corner). **Align from
  the points** fits a shift (least squares); tick **turn as well** to fit a turn
  too. Shift-only is the default because hand clicks of a few pixels would
  otherwise turn the whole floor by a fraction of a degree.
* A turned draft's rectangles become polygons; their doors and windows move
  from wall sides to polygon edges at the same place, and per-side materials of
  those rooms are dropped (as when a room is rotated by hand).
* Only the draft and its picture move. Existing floors and equipment are not
  moved.

## Review

Per drawing: drawing with the detected overlay, name, elevation, clear height,
scale status, alignment, counts (rooms, walls with "N loose", doors, windows),
average confidence, the worker's warnings and assumptions. Actions: approve,
reject, correct calibration, re-run, change mode, skip, accept unverified.
Drafts are separate from the plan until Import.

## Building preview

Floors by elevation (new ones marked), number of floors and basements, height
(lowest floor to the top ceiling), footprint of the geometry, area with its
basis per floor: **building outline**, else **sum of rooms** (overlapping rooms
counted twice), else **no geometry (picture only)**: the sheet rectangle is
never taken as floor area. Warnings: a floor whose geometry hardly overlaps the
floor below (alignment), a floor with no geometry. An isometric stack sketch
shows the floors at their elevations.

## Apply

`applyBatchImport(plan, rows, {settings, newId, batchId})` returns a new plan
(the plan given in is not changed) and `PlannerPage` commits it with one
`mutate`: one Undo takes the whole import back, Redo puts it back with the same
ids.

* New floors go into `plan.floors` by elevation; geometry into `rooms`,
  `interiorWalls`, `doors`, `windows`, `furniture` with fresh ids; pictures into
  `images[floorId]` (`url`, `widthM`, `heightM`, `offsetX`, `offsetZ`,
  `rotationDeg`, `fileName`, `page`).
* Only approved drawings are imported; rejected, failed, skipped and cancelled
  ones are listed as not imported.
* The editor opens the first new floor, or else the first floor that received
  a drawing.
* `plan.floorImports` keeps one record per imported floor: file, page, target,
  mode, calibration status and source, size, `engineeringReady`, alignment and
  reference floor, counts, elevation, `copyOf` for typical copies, and for a
  replace the removed counts and the equipment to review.
* Floor tabs, the 2D plan (each floor its own picture), 3D (This floor /
  Building / Exploded) and the Design Plan's floor bands (ordered by elevation)
  follow at once.

## Design Plan and RF

* No BTS, radio units, antennas, APs, splitters or cables are created from
  drawings. DAS equipment is placed on the imported floors afterwards with the
  usual tools, and appears in the Design Plan band of its floor.
* RF-relevant geometry (rooms, walls, openings, floors) changes
  `buildingStamp`, so saved predictions are shown as out of date; a picture
  alone (background only) does not change it.
* No volumetric prediction: predictions stay per floor.

## What is protected

The import never changes existing floors (except the targeted one, as the
target says), BTS, radio units, RF ports, antennas, APs, cables, risers,
catalogue, carriers, operators, logs or saved results. Replace needs explicit
confirmation and shows what is affected. Cancelling leaves the project
unchanged.

## Persistence

The imported plan is ordinary plan data: autosave, reopen, restart, project
duplication, IDA export / import and undo / redo keep floors, pictures,
geometry and `floorImports`. Pictures are stored as JPEG data URLs (long side
at most 2400 px, quality 0.85) so a floor picture costs roughly 100–400 KB.

## Limits

| Limit | Value |
| --- | --- |
| File size | 60 MB (browser and worker) |
| Drawings in one batch | 40 (the worker queue) |
| PDF thumbnails | first 200 pages |
| Worker jobs at once | `FLOORPLAN_WORKERS`, default 2, at most 4 |
| Job time | 10 minutes |
| Preview for calibration | 1800 px long side |
| Stored floor picture | 2400 px long side, JPEG 0.85 |
| PDF render for reconstruction | 200 dpi (A1 → 6622 × 4677 px) |
| Model device | saved once (installer / first start), changed in Settings; a failed GPU run finishes on the CPU |

Full-resolution pictures are not kept in memory: thumbnails (220 px) for the
lists, previews (1800 px) for calibration and alignment, and each picture is
decoded, scaled and released one at a time.

## Benchmarks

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

## Tests

| Test | What it covers |
| --- | --- |
| `test/multiFloorImport.test.js` (25) | naming and ordering, plain names (suggested into an empty floor or above the top floor), trained-model reconstruction as the standard, the model reading a drawing before its scale, elevations and basements, split levels, calibration and copies, queue concurrency and pause, five floors around an existing floor, duplicate prevention, apply (one plan change, existing floors and equipment untouched), typical floors without equipment, replace background only, append / replace with confirmation and impact, unverified geometry, undo / redo, migration, rigid alignment, moving drafts and openings, building preview, stacking on existing floors, prediction stamps |
| `test/multiFloorImportUi.test.js` (2) | server render of every wizard stage with a realistic batch; file screening; page ranges |
| `test/floorplanBatchApi.test.js` (2) | real worker: page validation, PDF pages as drawings, thumbnails, rotation, wrong page refused, bounded concurrency, double run refused, cancel, pages survive the source's deletion |
| `worker/tests/test_multipage.py` (7) | page count, per-page reads, invalid pages, rotation, thumbnails, reconstructing a chosen page, CLI |
| `scripts/e2e-multi-floor-import.mjs` | browser, 72 checks: an existing cellular project (BTS, radio units, splitter, antennas, cables), five drawings plus a corrupt file, calibration by clicks, mixed modes, review, point alignment, import, undo / redo, 2D per floor, 3D building, a splitter pair and cable on an imported floor, Design Plan bands, reload, IDA round trip, pages 2 and 4 of a five-page PDF; then the reported case: a project with Level 1 (drawing, rooms) and an empty Level 2, one `img_008.png` with no printed size on the default settings → suggested into Level 2, read by the model in pixels, scale set, read again, imported into Level 2 with Level 1 untouched. Screenshots in `worker/out/multi-floor-import/`. |
| `scripts/bench-multi-floor-import.mjs` | the benchmark above |

Fixtures are synthetic but realistic drawings made by the worker
(`worker/tests/make_building_set.py`, `bench_building.py`): office floors with
walls, doors, windows and furniture, a sheet drawn from another origin, a
drawing-set PDF with cover, schedule and legend pages, and a corrupt file.

## Known limitations

* Area "sum of rooms" counts overlapping rooms twice (stated in the preview).
* 3D shows floor geometry, not the floor pictures.
* A PDF page's stored background is its 1800 px preview, not a full-resolution
  render (reconstruction itself uses 200 dpi).
* Copying equipment onto typical floors is not offered in the batch: use Add
  floor → Duplicate with components afterwards.
* Wi-Fi AP symbol detection is off in batch reconstruction.
* No automatic alignment: reference points are picked by hand.
* Picture-only floors have no area until geometry is drawn or reconstructed.
* Reconstruction loads the trained model per job (about 1.4 GB peak
  per worker process; see Benchmarks); with 4 worker slots plan for ~6 GB.
