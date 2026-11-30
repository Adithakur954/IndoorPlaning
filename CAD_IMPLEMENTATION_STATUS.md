# CAD implementation status

**Updated:** 2026-11-30  
**Base commit:** `7aa5e2b10f78411c934f384b579fc4ce0bf9780b`  
**Working tree (this session):** `src/utils/clipboard.js` (new), `src/utils/groups.js` (new), `src/utils/measure.js` (new), `src/components/panels/CablingPanel.jsx`, `src/infra/wifi/route3d.js`, `src/infra/wifi/design.js`, `src/components/planner/Plan2D.jsx`, `test/measure.test.js` (new), `test/wifiRoute3d.test.js`, `src/routes/PlannerPage.jsx`, `src/components/planner/Ribbon.jsx`, `src/components/panels/DesignPanel.jsx`, `scripts/e2e-cad-browser.mjs`, `test/clipboardGroups.test.js` (new), this file and `CAD_GEOMETRY_ROADMAP.md`.

## Completed milestone: copy / paste and groups (CAD editing, milestone 1)

- **Copy / cut / paste / duplicate** (`src/utils/clipboard.js`: `copySelection`, `pasteClipboard`). Supported objects:
  - walls, with their doors and windows;
  - rooms drawn with the room tools, with their openings and per-side materials (`wallTypes`);
  - rooms found from walls, copied through their walls (each wall once, even when shared by copied rooms); the room is made again by the topology, and its name, height, AP-mounting and receiver settings follow it ("… (copy)");
  - furniture;
  - APs, antennas and DAS parts, with the DAS cables between copied parts (bends and floor references remapped);
  - curved walls, which stay one (new) curve.

  Every object gets a new id and every link is relinked. Pasted walls go through `addWalls` in the same transaction, so crossings split and enclosed rooms appear. Pasting walls exactly on themselves is refused with nothing changed. Each paste on the same floor is offset by two grid steps (at least 1 m); a paste on another floor lands in place.
- **Groups** (`src/utils/groups.js`, `plan.groups = [{ id, floorId, name, members }]`):
  - **Selecting:** clicking any member selects the whole group (and a box touching a member selects it whole).
  - **Moving:** dragging a member moves every member: walls through `moveWalls` (junctions and hosted openings follow), and the topology is committed at drag end in the same undo step.
  - **Rotating:** the rotate controls turn the group about its centre (`rotateItems`: `rotateParts` plus `applyTopology`).
  - **Copy, duplicate and delete:** copying a member copies the whole group, and the paste is grouped again. Delete removes the group in one transaction (`deleteItems`; walls through `deleteWalls`, DAS cables to deleted parts removed).
  - **Group / ungroup:** grouping merges the groups it touches.
  - **Keeping groups consistent:** `followGroupEdits` runs inside `mutate`. When a later edit splits a grouped wall, every piece stays in the group, and deleted members leave it (a group under two members goes).
- **Shortcuts:**

  | Keys | Action |
  | --- | --- |
  | Ctrl+C | copy |
  | Ctrl+X | cut |
  | Ctrl+V | paste |
  | Ctrl+D | duplicate |
  | Ctrl+G | group |
  | Ctrl+Shift+G | ungroup |

  Text fields keep their own shortcuts.
- **Controls:** a Ribbon Home "Edit" group (Copy, Paste, Duplicate, Group, Ungroup), and selection actions in the properties panel (Group/Ungroup, Duplicate, Copy, Delete all).
- **Undo:** every paste, cut, group, ungroup, group move or turn and group delete is one undo step.

### Validation (milestone 1)

- `npm test`: **567 tests, 567 passed, 0 failed** (8 new in `test/clipboardGroups.test.js`; the rest of the growth is other in-progress work in the tree).
- `npm run build`: passed.
- Browser E2E (`node scripts/e2e-cad-browser.mjs`, GPU): **27/27**. New checks: Ctrl+G groups a box selection; clicking one member selects the group; Ctrl+C / Ctrl+V paste (walls through the topology); Ctrl+Z removes the whole paste; dragging a member moves the group; the group drag is one undo step. Temporary test projects were removed.

## Milestone 2 (remaining CAD geometry tools) — in progress

Done and verified:
- **Tray bend radius:** each drawn tray in the Cabling panel has a "Bend radius of fittings (mm)" field (`pathway.trays[].bendRadiusMm`, clearable). The Wi-Fi bend check already reads it.
- **Riser controls:** each riser has an "Extra vertical length (m)" (`riser.extraVerticalM`, cable climbing above or below the trays in the shaft) and floor tick-boxes for the floors it joins (`riser.floorIds`; none ticked = every floor). The extra length is added to each run's riser segment, 3D centre-line and permanent link, and to the candidate ranking (`test/wifiRoute3d.test.js`, which also checks a riser that does not join the AP's floor is not used).
- **Dimension editing in place:** selecting a stored dimension shows a handle on each of its points. Dragging a handle moves that point with the drawing snaps (wall ends, crossings, on-wall, grid; Alt = free), and the drag is one undo step.
- **Angle and area measurement:** Draw → Modify "Angle" (3 clicks) and "Area" (corners, then click the first corner) keep `{ kind: "angle" | "area", points }` dimensions on the plan, shown with value, arc or outline, area and perimeter. They can be moved, deleted and point-edited like distances (`src/utils/measure.js`, `test/measure.test.js`).
- **Validation:** `npm test` **572/572**; build passes; browser E2E **33/33**. New browser checks: dragging a dimension end re-measures it (7.21 → 5.66 m), angle 90°, area 2.25 m², and three dimensions on the plan.

Still open in milestone 2: direct curved-wall handles (radius / through point), wall-chain vertex editing beyond the existing junction drag, parallel/perpendicular/dimensional constraints, 3D equipment connector snapping.

Dev note: the patch tool writes a file block by block, so the Vite dev server can cache an intermediate transform. After a scripted edit, `touch` the edited source files before a browser run (seen twice this session; the production build is unaffected).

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

- CAD tools still to implement or verify: editing persistent dimensions in place, full wall-chain vertex editing, direct curved-arc control handles, constraint editing.
- Architecture: stairs, lift/service shafts as objects, penetrations (slab/wall) with editing controls.
- 3D: connector snapping for equipment ports, section/clipping tools, broader visualization modes (wireframe, X-ray, cable-only, equipment-only, ceiling view).
- Performance: large-floor topology commit (~100–145 ms at 60×60) and 1,000 snap queries (~0.5–1 s); 2D SVG DOM size on 3,600-room floors.
- Wi-Fi: riser positions have no height data of their own (risers run tray to tray); tray fitting radii can be stated on drawn trays only through data (`bendRadiusMm`), not yet in the tray UI.

## Architectural decisions preserved

- `geometryTopology.js` remains the authoritative wall/room engine; topology edits stay atomic for undo/redo.
- Wi-Fi and DAS cables each have one 3D route that is the single source of length and drawing.
- RF calculations, project schema and saved-result stamps are unchanged; WebGL remains the 3D backend; no dependencies added.

## Exact next task

Finish milestone 2:
1. Curved-wall handles. A selected curve (`wall.curve`) shows its start, end and through points; dragging one rebuilds the curve's chords in one transaction (`deleteWalls` of the old chords + `addArcWall`, same curve properties, openings re-hosted or flagged). A radius field in Properties does the same.
2. Constraints on a selected wall pair: make parallel or perpendicular (reuse `alignWalls`; add a perpendicular variant), and a fixed length/distance applied through `moveWallEnds` + `applyTopology`.
3. 3D connector snapping: in `Plan3D` equipment drags, snap to other equipment and DAS port connector offsets (`part.connectors`), using `snapTargets(plan, floorId, { equipment: true })`.

Then milestone 3 (architectural objects: stairs, lift/service shafts, slab openings, wall penetrations, vertical pathways), milestone 4 (3D section/clipping and view modes) and milestone 5 (performance), as listed in `CAD_GEOMETRY_ROADMAP.md`.
