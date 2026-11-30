# CAD implementation status

**Updated:** 2026-11-30  
**Base commit:** `2a877820c0049cdebc847b2409402ccbf4336c6c`  
**Working tree:** base was clean; continuation changes are in `scripts/e2e-cad-browser.mjs`, `src/components/planner/Plan3D.jsx`, `src/components/planner/DasInspector.jsx`, `src/components/planner/DasSchematic.jsx`, `src/infra/cellular/das.js`, `test/cellularDas.test.js`, `test/buildingCoords.test.js`, this file and `CAD_GEOMETRY_ROADMAP.md`.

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

## Partially complete / pending

- The current validated core includes authoritative wall topology, room detection, wall editing, snaps, openings, undo/redo, floor coordinate conversion, slabs/ceilings in export, DAS rendering and 2D cable schedules.
- Remaining CAD items needing implementation or verification include group/ungroup, copy/paste, editing persistent dimensions, full wall-chain vertex editing, 3D equipment/connector snapping, section/clipping views and direct curved-arc control.
- Architectural additions needing implementation include stairs, lift/service shafts, penetrations and associated editing controls.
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

Bring Wi-Fi cable rendering and length calculations onto one explicit 3D route using AP mounting heights, tray heights, rack elevations and rack drops. Preserve `estimated` status for routes with inferred elevations, then add horizontal, vertical and multi-floor regression tests and reconcile schedule/report lengths with the route's stated engineering basis.
