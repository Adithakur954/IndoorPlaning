# CAD implementation status

**Updated:** 2026-11-30  
**Requested continuation commit:** `53130cc55194c4401b0bc6b3a042341d289ffaaa` (not present in this checkout).

**Checkout:** `0be480f89d3eb9a7fd1733aae890467fe3a811cc`; its parent is `2a877820c0049cdebc847b2409402ccbf4336c6c`.
**Working tree:** continuation includes the DAS route work from the prior checkpoint and the curved-wall control milestone recorded below.

## Cellular engineering drawing continuity — 2026-12-03

- The report's physical network traversal now carries full endpoint records into
  drawing and allocation consumers, and the detailed RF schematic is oriented
  vertically from source/headend toward downstream devices and antennas. Cable
  routes, port labels, shared-node references, and configured topology remain
  based on the project graph.
- The separate floor/elevation trunking diagram continues to show configured
  inter-floor feeder runs and their lengths.
- Source changes and broad JavaScript regression/build checks are recorded in
  `REPORT_IMPLEMENTATION_STATUS.md`. Visual PDF review remains pending: the
  supplied sample was not present and local screenshot/rasterization tools were
  unavailable during this pass.

## Completed milestone: implementation recovery and validation

- Reconciled the older roadmap with current source and tests. Existing topology, edit history, CAD wall tools, multi-floor helpers, floor slabs/ceilings, DAS view and cable route behavior are documented in `CAD_GEOMETRY_ROADMAP.md`.
- Updated the CAD browser driver to allow its Node WebSocket origin in Chrome and to fail pending commands clearly when Chrome closes the DevTools connection. This replaces an unresolved top-level await with a reported driver error and allows the `finally` cleanup to run.
- Removed temporary test projects created by the failed browser runs.
- Recorded fresh 10×10, 30×30 and 60×60 topology benchmark results in the roadmap.

## Completed milestone: authoritative DAS cable elevations

- Added `cableRoute3D()` in `src/infra/cellular/das.js` as the shared centre-line for length calculations and 3D rendering.
- Route geometry includes equipment mounting points, floor elevations, explicit route bend heights and vertical drops at endpoints. Intermediate floor transitions use the provided route points, so risers stay vertical when their positions align.
- `cableLengthM()` measures the same 3D polyline plus the entered extra length. Explicit installed lengths and catalogue jumper lengths retain their existing override behavior.
- Inferred route elevations produce an `estimated` flag and dashed 3D cable rendering. `cableLengthEstimated()` identifies estimates in the DAS inspector and schematic with an approximate marker; explicit cable lengths and catalogue jumper lengths remain identified as known inputs. DAS prediction results also warn when calculated loss uses an estimated 3D route height. DAS equipment with missing mounting height uses the documented 2.7 m fallback and is labelled as estimated.
- Added horizontal, vertical and multi-floor regression coverage, and updated the existing multi-floor route length expectation to include the explicit antenna drop.

## Validation

- JavaScript: `npm.cmd test` — 537 tests, 536 passed, 0 failed, 1 skipped.
- Targeted DAS/floor coordinate tests: 20 passed, 0 failed.
- Production: `npm.cmd run build` — passed; existing Vite chunk and dependency warnings remain.
- Rust service: `cargo test --manifest-path service/Cargo.toml` — 27 passed, 0 failed.
- Python worker: 84 runnable `unittest` tests passed, 23 skipped. Full discovery cannot import two floorplan suites because `shapely` is unavailable. Sionna cases skip because Sionna/sample scenes are unavailable. `pytest` is not installed.
- Capacity Rust tests: blocked because Cargo could not download `itoa 1.0.19` from `static.crates.io` in this network-restricted environment.
- Browser E2E: blocked before app navigation. Chrome's GPU process exits with Windows access denied (`-1073741790`), closing the DevTools WebSocket. The harness now reports the driver failure and cleans up rather than hanging. The local app/API endpoints responded.
- Tauri build: blocked in `prepare-desktop.mjs` because publisher keys are not configured (`DESKTOP_LICENSE_PUBLIC_KEY_FILE` / private licensing keys). No license keys were generated. Desktop smoke could not start because the release executable was not produced (`ENOENT`).
- Detailed topology benchmark and source/feature reconciliation: see `CAD_GEOMETRY_ROADMAP.md`.

## Continuation from the requested CAD upgrade

### Milestone 1: curved-wall editing — done

- Added editable start, end, through-point and radius handles for selected curved walls, plus a numeric radius field.
- Curve edits regenerate the chord chain with stable ids where possible, keep hosted openings mapped by arc position, refuse edits that cannot fit an opening on a chord, and update adjoining junctions when an endpoint moves.
- Curve replacement uses `applyTopology`; pointer drags share the existing drag history so topology and openings undo together. The `geometryTopology.js` engine remains authoritative.
- Validation for this milestone: 57 targeted JavaScript tests passed; `npm.cmd test` reported 539 tests, 538 passed, 0 failed, 1 skipped; `npm.cmd run build` passed with existing Vite warnings.
- Browser validation: `node scripts/e2e-cad-browser.mjs` stopped before navigation because Chrome closed the DevTools WebSocket; it did not produce a passing browser E2E count.
- Baseline discrepancy: the active request cites 572 JavaScript and 33 browser E2E tests. This checkout exposes 539 JavaScript tests and its browser driver currently exposes one aggregate check, so the cited counts could not be reproduced from this checkout.

### Exact next task

Implement parallel, perpendicular and dimensional constraints while preserving existing drawing snaps and keeping authoritative topology and undo/redo intact.

### Milestone 2: connected wall-chain vertex editing — done

- Selecting a loose wall exposes one handle at each unique vertex in its connected wall chain. Dragging a shared vertex uses `moveWallEnds`, preserving adjacent walls, wall-bound rooms and openings; curves retain their dedicated control handles.
- Targeted CAD/topology/edit-history tests: 58 passed. Full `npm.cmd test`: 540 total, 539 passed, 0 failed, 1 skipped. `npm.cmd run build` passed; existing Vite warnings remain.

### Milestone 3: persistent geometric constraints — done

- Added persistent parallel, perpendicular and fixed-length wall constraints. Inspector controls apply them to the selected wall and, for directional constraints, a second selected wall.
- Constraint projections run after typed dimension edits and wall endpoint drags. Deleting constrained walls removes relations that reference them.
- Targeted constraint/CAD/topology/edit-history suites: 60 passed. Full `npm.cmd test`: 542 total, 541 passed, 0 failed, 1 skipped. `npm.cmd run build` passed; existing Vite warnings remain.

### Exact next task

Implement stairs, lift shafts, service shafts, slab openings and wall penetrations as editable architectural geometry that flows through plans, exports and topology.

### Milestone 4: 3D equipment and DAS connector snapping — done

- 3D equipment placement and selected equipment movement now use the shared equipment snap targets while excluding the item being moved. Floor-local coordinates and mounting heights remain attached to each item.
- The 3D DAS view exposes clickable, used/free input and output connectors that route through the existing cable-end validation, preserving port ids and cable topology.
- Focused snap/DAS/CAD/topology tests: 75 passed. Full `npm.cmd test`: 542 total, 541 passed, 0 failed, 1 skipped. `npm.cmd run build` passed with existing warnings. Browser E2E remains blocked before navigation by Chrome DevTools WebSocket closure.

## Partially complete / pending

- The current validated core includes authoritative wall topology, room detection, wall editing, snaps, openings, undo/redo, floor coordinate conversion, slabs/ceilings in export, DAS rendering and 2D cable schedules.
- Completed and preserved: copy/paste, grouping, persistent dimension editing, angle/area measurements, tray bend-radius controls and riser controls. The continuation also completed curved-wall controls, connected wall-chain vertices, persistent geometric constraints, and 3D equipment/DAS connector snapping.
- Remaining CAD work: interactive 3D section/clipping tools, professional visualization modes, and performance optimization for snapping, topology processing and large-building rendering.
- Architectural additions still open: stairs, lift shafts, service shafts, slab openings and wall penetrations with associated editing controls.
- Wi-Fi 3D cables use route tray heights when available, but legacy fallback heights and rack drops remain. The DAS route length and 3D geometry now share 3D coordinates, but a route is only physically verified when its route heights and bends are recorded.
- Performance work is still needed for costly large-floor topology commits and snapping; broad render modes and production browser performance measurements remain unverified.
- Tauri desktop build and smoke validation have not yet run.

## Known blockers and risks

- Chrome/WebGL validation requires a runner where the GPU process can start. Current headless Chrome logs Windows access denied and exits before page navigation.
- Install/enable the worker's declared Python geometry dependency (`shapely`) and provide Sionna plus sample scenes to run the skipped/full worker cases.
- Capacity crate tests need the uncached Rust crate available or network access to crates.io.
- The 60×60 benchmark shows a 40 ms dirty-region drag frame versus 153 ms for a full-floor frame, but final commit (145 ms) and 1,000 snap queries (1,036 ms) remain expensive.

## Architectural decisions preserved

- `geometryTopology.js` remains the authoritative planar wall and room engine; edits preserve stable wall identities and hosted openings.
- Topology-changing user operations remain atomic so undo/redo restores walls, rooms and openings together.
- RF calculations and existing project schema/backward-compatibility behavior are preserved.
- WebGL remains the production 3D backend.
- No new dependencies were added.

## Exact next task

Implement stairs, lift shafts, service shafts, slab openings and wall penetrations as editable architectural geometry that flows through plans, exports and topology.

## Checkout reconciliation — 2026-12-01

The active repository is at `f12ccbd391c7c416c39af62b42a9dfde8e1f1bf9` (`main`). The earlier checkout and continuation hashes recorded above are historical; neither identifies the active tree. No CAD source was changed during the prediction continuation. The existing topology, curved-wall controls, connected-vertex editing, persistent geometric constraints, equipment snapping, DAS connector snapping, shared 3D DAS routes, floor elevations, and floor slab/ceiling export remain source-present. Architectural shaft authoring, slab openings, penetrations, section tools, visualization modes, and measured CAD performance improvements remain open as stated above.

Current validation during this continuation: JavaScript 624 total / 623 passed / 1 skipped; production build passed with existing Vite warnings plus an ExcelJS eval warning; service Rust tests 27 passed; browser E2E remained blocked before navigation when Chrome closed its DevTools WebSocket. Python and capacity blockers are recorded in `PREDICTION_IMPLEMENTATION_STATUS.md`; they do not represent CAD regressions. The CAD report's older numerical baselines must not be presented as rerun on this checkout.
