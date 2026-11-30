# CAD geometry and topology upgrade roadmap

This is the working plan and status record for the CAD upgrade. Each phase is marked **done**, **partial** or **open**. "Done" means implemented *and* covered by automated tests; anything only checked by hand is called out.

## Existing architecture (audit)

- `src/models/plan.js` is the plan model: `rooms`, `interiorWalls` (loose walls), `doors`/`windows` (hosted by a room side via `roomId` + `wallSide`/`edgeIndex`, or by a loose wall via `wallId` + `offset`), `boundaries`, `furniture`, `sources`, `cellular.cables`, `wallTypes` (per-side material of rectangle rooms).
- `src/utils/wallGraph.js` `buildWalls()` turns room and boundary edges into merged wall segments. Every consumer (2D, 3D, ray-tracing scene/GLB export, cable router, AP candidates, reports) reads `buildWalls()` **plus** `interiorWalls`. That pair is the single wall model.
- `src/routes/PlannerPage.jsx` owns edits; `mutate()` snapshots the plan for undo/redo. `Plan2D.jsx` is the SVG editor, `Plan3D.jsx` the R3F view.

## Architecture decisions (topology phase)

1. **Walls are authoritative.** A room found from walls is a *face* of the planar wall graph, stored as a polygon room with `wallBound: true`, `wallIds` (the walls around it, outer loop and holes) and optional `holes`. Its walls stay in `interiorWalls` with their own material, height, RF fields and hosted openings. `buildWalls()` skips wall-bound rooms, so no wall is ever emitted twice and RF inputs are identical before/after room creation (tested byte-for-byte on the exported wall meshes).
2. **One transaction per edit** (`applyTopology` in `src/utils/geometryTopology.js`): planarize → faces → reconcile rooms. The result replaces the plan in one `mutate`, so undo/redo restores walls, rooms and openings together.
3. **Rooms are derived state.** After any mutation that touches walls/rooms/boundaries, `syncWallBoundRooms()` re-derives wall-bound outlines and holes from the walls (reshape only; never creates, removes or splits). This keeps 2D, 3D, RF and reports in step no matter which code path moved a wall (drag, rotate, move-with-contents, floor registration). Topology-changing work (splitting crossings, creating/splitting/merging rooms) happens only in explicit commits: wall placement, wall deletion, end of a drag, typed coordinates, rotation.
4. **Legacy rooms are untouched until needed.** Rooms drawn with the rectangle/polygon tools keep emitting their own walls and take part in the graph as read-only edges (as do building boundaries). A legacy room is *adopted* (converted to walls via the existing `wallsFromRoom`/`openingsOntoWalls`, keeping per-side materials, height, doors and windows) only when an edit creates a face inside it, e.g. a partition across it. Open areas (`walls: false`) never take part.
5. **Edits never renumber unrelated walls.** Wall records are split/snapped/deduplicated only where a wall changed in the transaction is involved; the graph itself is always fully planarized.
6. **Deterministic split/merge.** Faces are matched to rooms by (a) exact wall-set signature, else (b) sampled overlapping area (bbox-pruned), then by plan order. On a split the larger share keeps the room id/name/metadata and the other face gets a copy named `Name (2)`; on a merge the room with the largest share keeps its id, others are removed (`mergedInto` is returned).
7. **Schema version 2** (`src/utils/planSchema.js`). Version-1 data is valid version-2 data: migration only stamps `schemaVersion` and repairs malformed wall-bound fields. Nothing is converted silently; a newer schema is opened unchanged.

## Phase status

### 1. Robust topology transactions — done

| Requirement | Status | Where / test |
| --- | --- | --- |
| Endpoint-to-edge (T), L, X junctions, near-miss snapping (3 cm) | done | `planarizeWalls`; tests "T-junction", "cross-junction", "near-miss" |
| Collinear overlaps, partial shared walls, duplicate prevention | done | duplicate stretches dropped (earlier wall / boundary / legacy side wins), host re-joined; tests "collinear overlap", "partial shared", "duplicate" |
| Stable ids: first piece keeps the id, split map returned | done | `splits` in results |
| Rooms reference walls; walls never consumed | done | `wallBound`, `wallIds`; test "keep the walls" |
| Per-wall material, height, thickness, RF fields preserved | done | test "mixed materials and heights" |
| Hosted doors/windows follow splits, duplicates and moves | done | tests "survive splitting", "dropped as a duplicate", "neighbouring wall" |
| Room split by partition / merge on partition delete | done | tests "partition splits", "deleting the partition merges" |
| Moving shared walls / vertices updates adjacent rooms | done | `moveWalls` (T-ends slide along host walls), `moveWallEnds`; tests "moving a shared wall", "dragging a corner" |
| Dangling walls, bridges, disconnected and invalid boundaries | done | bridges removed (Tarjan) before the face walk; tests "dangling", "bridges", "open chains" |
| Holes, shafts, courtyards, nested loops | done | outer loops of separate components become holes of the enclosing face; `areaOf`/`inside` honour `holes`; 2D even-odd fill, 3D floor holes |
| Partitions across legacy rooms (adoption) | done | test "rectangle tool splits it" |
| Walls against a boundary or a legacy room | done | tests "building boundary", "existing room's side" |
| RF penetration identical before/after | done | test "RF scene walls are identical" (wall/door/window meshes byte-equal) |
| Validation | done | `validateTopology`, `topologyIssues` (logged on project open) |

### 2. Drawing, snapping and editing — partial

- **Done:** continuous connected wall drawing (click corner after corner; ends on Esc, right-click, "End walls" or closing the loop); central snapping engine `src/utils/cadSnap.js` (endpoint, midpoint, intersection, nearest-on-wall, perpendicular, 15° angle, grid; priority order; tolerance in screen pixels); Alt = temporary snap off, Shift = straight 0/90°; configurable grid 1 cm – 1 m (Ribbon "Grid", saved in preferences); snap indicators with labels, alignment guide, live length/angle; typed dimensions while drawing (`4.5`, `4.5<30`, `@dx,dz` + Enter, display units honoured); live preview of the rooms the wall would create or split (computed by the real engine, nothing committed); wall length / angle / height fields in Properties; dragging a wall end moves the junction; drag end commits topology in the same undo step (2D and 3D).
- **Open:** parallel/extension guides; snapping in the 3D view (3D room drag still uses the 0.5 m rounding); snapping for equipment, connectors and cable pathways; trim / extend / offset / mirror / align / group / measure tools; box selection and multi-select; vertex-edit mode for wall chains; curved walls.

### 3. Synchronized architectural geometry — partial

- **Done:** both views read the same walls; wall-bound room floors (with holes) in 3D; room metrics (area, perimeter, volume, wall lengths/materials, adjacent rooms, shared walls) in the room panel with per-wall material editing.
- **Open:** explicit junction (mitre) geometry instead of overlapping extrusions; per-wall thickness in 3D/RF (a `thickness` field is preserved but not yet rendered or exported — plan/material thickness still applies); slab/ceiling derivation per room; selection outlines in 3D; editing walls directly in 3D.

### 4. Floors, RF and cable integration — open

- Floor-local/global conversion helpers and tests; slabs, shafts, stairs, risers across floors.
- DAS sources are filtered out of the normal 3D source rendering (`Plan3D.jsx`, `s.kind !== "das"`); investigate and integrate without duplicating the DAS overlay.
- Invalidate prediction results on geometry change (prediction inputs already change, so hashed caches miss; explicit invalidation not yet audited).
- 3D cable routes and consistent lengths in schedules/reports.

### 5. Rendering and measured performance — partial

Measured with `node scripts/bench-topology.mjs N` (N×N grid of rooms, Node 24, this machine):

| Floor | build | add partition | drag frame | drag commit | delete wall |
| --- | --- | --- | --- | --- | --- |
| 10×10 (220 walls, 100 rooms) | 8 ms | ~45 ms* | ~35 ms* | ~33 ms* | ~31 ms* |
| 30×30 (1 860 walls, 900 rooms) | 37 ms | 46 ms | 19 ms | 17 ms | 15 ms |
| 60×60 (7 320 walls, 3 600 rooms) | 281 ms | 130 ms | 65 ms | 62 ms | 46 ms |

\* first calls include JIT warm-up. Before the signature/bbox fast path in reconcile, the 30×30 drag frame took 2.35 s.

- **Open:** dirty-region (incremental) planarization for very large floors (drag frames above ~50 ms past ~5 000 walls); the live room preview runs one full transaction per pointer position (throttle on large floors); instancing/batching, BVH raycasting, workers; visualization modes; WebGPU only as an optional experiment later.

### 6. Compatibility and validation — partial

- **Done:** schema v2 + migration tests (no geometry change, idempotent, newer schema untouched, broken references repaired); save/reload equality; floor duplication relinks `wallIds`; undo/redo atomicity (`src/utils/editHistory.js`, extracted from `PlannerPage` so it can be tested).
- **Open:** Tauri desktop build check for this phase; GLB/report visual check with wall-bound rooms on a real project; tests for multi-floor conversion and 3D cable length (phase 4).

## Known limitations

- Router wall policies use room `owners` from `buildWalls()`; walls of wall-bound rooms come through as loose walls without owners, so per-room `partitionToSlab` overrides do not apply to them yet.
- Adopting a legacy room next to another legacy room: the shared side stays with the neighbour (the adopted copy is dropped as a duplicate), so a differing material on the adopted side is lost for that stretch. The case is reported as a warning only when openings are involved.
- An opening crossed by a new wall stays on the piece holding its centre (clamped); a warning is returned but the opening is not resized.
- "Make room from walls" (manual legacy conversion) is refused for walls that already bound a room; rotating or moving a wall-bound room moves its shared walls, which reshapes neighbours.
- Undefined-identifier lint is not available in this repo (no ESLint/TypeScript); edited components were checked by SSR rendering only.

## Validation (this phase)

- `npm test` (2026-11-30): 496 tests, 496 passed, 0 failed, 0 skipped (baseline before this phase: 459).
- `npm run build`: passing; existing chunk-size warnings unchanged; no dependency added.
- New/changed tests: `test/geometryTopology.test.js` (32), `test/cadEditing.test.js` (13).
