# CAD implementation status

**Updated:** 2026-11-30  
**Base commit:** `0be480f89d3eb9a7fd1733aae890467fe3a811cc`  
**Working tree:** this session's changes are in `src/components/panels/CablingPanel.jsx`, `src/infra/wifi/route3d.js` (new), `src/infra/wifi/design.js`, `src/infra/wifi/racks.js`, `src/infra/wifi/exports.js`, `src/infra/core/excel.js`, `src/infra/core/pathway.js`, `src/infra/cellular/das.js`, `src/components/planner/Plan3D.jsx`, `src/components/planner/DasInspector.jsx`, `scripts/e2e-cad-browser.mjs`, `test/wifiRoute3d.test.js` (new), `test/dasRouteEdges.test.js` (new), this file and `CAD_GEOMETRY_ROADMAP.md`. The uncommitted DAS optimizer files (`src/infra/cellular/optimizer*.js`, `src/components/planner/DasOptimizer.jsx`, `src/hooks/useDasComparison.js`, `test/dasOptimizer.test.js`, and edits in `CellularPanel.jsx`, `useCellularPrediction.js`, `PlannerPage.jsx`) belong to separate in-progress work and were not touched.

## Completed milestone: authoritative Wi-Fi 3D cable engineering

- **One route model.** `src/infra/wifi/route3d.js` (`wifiHeights`, `wifiRoute3D`, `wifiLinkLengths`, `legPolyline`) is the Wi-Fi counterpart of DAS `cableRoute3D`. Each run is one 3D centre-line in building coordinates: rack patch-panel connector → tray (rack floor) → riser (vertical at the riser position, tray to tray) → tray (AP floor) → AP mount. The horizontal polyline is built from the router's own cells and Manhattan hops, so its length equals the router's `horizontalM` exactly, including edited waypoint routes.
- **Authoritative heights, estimates marked.** Tray height: `pathway.trayHeightsM[floorId]`, else ceiling − `trayBelowCeilingM`. AP: `ap.heightM`, else `DEFAULT_AP_HEIGHT_M` (2.7 m). Rack port: `rack.connectorHeightM`, else tray − `rackDropM`. Floor elevation: a missing floor or invalid elevation is reported. Every inferred value adds a reason to `run.heightNotes`, and the run's `lengthBasis` is `estimated`. All heights stated gives `route`; a measured `routeEdits[apId].installedLengthM` gives `installed` (with a warning when it differs from the routed length by more than 10 %).
- **Every consumer uses it.** Permanent link = (3D centre-line + AP and rack loops + `routeEdits[apId].extraM`) × (1 + slack). Length checks, PoE (channel length), BoQ cable metres/boxes/ties, the Excel and PowerPoint schedules (new "Length basis", "Extra cable", "Height notes" columns) and the 3D view all read the same run. Candidate ranking uses the same heights (riser vertical = tray-to-tray including different tray heights per floor). With default data the totals equal the previous formula (existing tests unchanged).
- **3D view.** `Plan3D.jsx` draws `run.route3d.points` (patch panel, tray, riser, AP drop), on other floors too in the building/exploded views. It is dashed when the length basis or pathway is an estimate. Results saved before this change keep the legacy drawing, which is documented as such.
- **Bend radius.** The cable minimum is the catalogue's `minBendRadiusMm`, else 4 × outside diameter (TIA-568 installed 4-pair UTP: 30 mm for Cat6A). It is checked against stated tray fitting radii (`catalogue.passive.tray.bendRadiusMm` or a drawn tray's `bendRadiusMm`). An undersized fitting is an error; with no fitting radius the result is `bendCheck.ok = null` (not checked). Bends are counted per run.
- **Rack suggestion** uses the same AP-height default instead of 0 m.
- **DAS edge cases** (`cableRoute3D`): missing floor references and invalid elevations are reported (`issues`) and make the route an estimate instead of silently using 0 m. A floor change between two different plan points is no longer a diagonal through the slab: the cable is taken vertically at the leaving point and the issue asks for a bend at the shaft. Stated per-port connector offsets (`part.connectors[port] = { dx, dz, dyM }`) move the cable ends to the ports. The DAS inspector shows the issues.

## Completed milestone: Wi-Fi route data inputs

- Cabling panel (`src/components/panels/CablingPanel.jsx`): per rack "Patch panel height" (`rack.connectorHeightM`); per floor "Tray height on <floor>" (`pathway.trayHeightsM[floorId]`); per selected AP "Extra cable" (`routeEdits[apId].extraM`) and "Installed (measured) length" (`installedLengthM`). Each set value has a "use the planning default" / "clear" action. The label says which default applies when nothing is stated.
- The selected AP shows its length basis and height notes. The run table has a "Length" column (measured / stated heights / estimated, with the notes as a tooltip). An edit holding only extra or measured lengths is kept.
- 3D: the rack cabinet shows its patch panel at the stated height (where the cable route starts).
- Browser check (`WIFI=1`): Cabling page opens, tray height input shown, patch panel shows the stated 1.2 m, no page errors.

## Validation (this milestone)

- `npm test` (final): **553 tests, 553 passed, 0 failed, 0 skipped.** (Mid-milestone, 2 tests in the separate uncommitted `test/dasOptimizer.test.js` failed identically with and without this work; they pass now after that work was updated.)
- New tests: `test/wifiRoute3d.test.js` (8: horizontal, stated heights, missing AP height, multi-floor riser with different tray heights and no diagonal segments, extra cable and installed length, waypoint routes, invalid elevation, bend radius) and `test/dasRouteEdges.test.js` (4).
- `npm run build`: passed (existing chunk-size warnings).
- Worker: `worker/.venv/Scripts/python.exe -m unittest discover -s tests`: **106 tests, OK**. `shapely` is installed in the project venv; the earlier failure came from using another interpreter.
- Rust: `cargo test --manifest-path service/Cargo.toml`: **27 passed**. `cargo test --release --manifest-path capacity/Cargo.toml`: **22 passed** (crates available here).
- Browser E2E (`node scripts/e2e-cad-browser.mjs`, Chrome headless, GPU ANGLE/D3D11): **20/20**. `WIFI=1`: Wi-Fi route uses stated heights, starts at the 1.2 m patch panel, ends at the AP, cables drawn in 3D, no page errors. `SOFTWARE_GL=1 WIFI=1`: same checks pass on SwiftShader (renderer reported). The only console message is the known React warning on 3D unmount, also present on cc63377.

## Blockers

- **Chrome GPU process "access denied" (-1073741790):** does not reproduce in this environment (GPU and SwiftShader runs both pass). It belongs to the restricted sandbox of the earlier session. For such environments, run the driver with `SOFTWARE_GL=1`: WebGL on SwiftShader, browser sandbox left on, functional results only (not GPU performance).
- **Tauri desktop build:** still requires the publisher licensing keys (`DESKTOP_LICENSE_PUBLIC_KEY_FILE` and private keys) for `prepare-desktop.mjs`. Keys were not generated or modified. Not run.
- **Sionna / sample scenes:** needed for full-scene worker simulation runs; the unit suite passes.

## Partially complete / pending

- CAD tools still to implement or verify: group/ungroup, copy/paste, editing persistent dimensions in place, full wall-chain vertex editing, direct curved-arc control handles, constraint editing.
- Architecture: stairs, lift/service shafts as objects, penetrations (slab/wall) with editing controls.
- 3D: connector snapping for equipment ports, section/clipping tools, broader visualization modes (wireframe, X-ray, cable-only, equipment-only, ceiling view).
- Performance: large-floor topology commit (~100–145 ms at 60×60) and 1,000 snap queries (~0.5–1 s); 2D SVG DOM size on 3,600-room floors.
- Wi-Fi: riser positions have no height data of their own (risers run tray to tray); tray fitting radii can be stated on drawn trays only through data (`bendRadiusMm`), not yet in the tray UI.

## Architectural decisions preserved

- `geometryTopology.js` remains the authoritative wall/room engine; topology edits stay atomic for undo/redo.
- Wi-Fi and DAS cables each have one 3D route that is the single source of length and drawing.
- RF calculations, project schema and saved-result stamps are unchanged; WebGL remains the 3D backend; no dependencies added.

## Exact next task

CAD tools milestone: copy/paste of the current selection (single or Shift/box multi-selection: walls, rooms, furniture, equipment) and group/ungroup. Pasted walls must go through `addWalls` in one transaction (crossings split, rooms found), with hosted doors/windows copied and relinked. Groups (`plan.groups: [{ id, floorId, members }]`) must select and move as one, through `moveWalls` plus `endDrag` for walls. Add unit tests for paste topology and undo atomicity, and extend `scripts/e2e-cad-browser.mjs`. After that: a bend-radius field on drawn trays in the Cabling panel, then section/clipping in 3D.
