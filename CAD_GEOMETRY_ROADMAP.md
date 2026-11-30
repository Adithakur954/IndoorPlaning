# CAD geometry and topology upgrade roadmap

This roadmap records the repository audit and the first safe geometry-engine increment. It is the working plan for the broader CAD upgrade request; completion of the initial topology slice does not mean the full upgrade is complete.

## Existing architecture found

- `src/models/plan.js` is the plan's source model. Rooms and loose interior walls are stored separately in `rooms` and `interiorWalls`; hosted doors and windows are in `doors` and `windows`.
- `src/components/planner/Plan2D.jsx` is an SVG editor. The wall tool takes a start click and an end click for each segment. `src/routes/PlannerPage.jsx` owns placement and edit history; `mutate` snapshots the plan for undo and redo.
- `src/utils/geometry.js` provides room points, area, containment, bounds and room-content geometry. `src/utils/wallRoom.js` converts a manually selected wall chain to a room, splits/merges loose walls, and moves hosted openings between loose walls and rooms.
- `src/utils/wallGraph.js` merges room and building-boundary edges into a shared wall representation. `Plan3D.jsx` and the scene export consume the plan geometry; Three.js, React Three Fiber and Drei remain the 3D stack.
- `src/utils/sceneExport.js` builds the simulation scene and GLB. RF prediction, Wi-Fi/DAS planning, cable routing, reports, and Tauri are separate consumers that depend on the existing plan shape.
- Automatic room creation was absent. The existing manual wall-chain helper stops at ambiguous branches and may close an open chain with a straight edge, which is unsuitable as an automatic topology rule.

## Implemented in this increment

- Added `src/utils/geometryTopology.js`, a planar half-edge face walker over endpoint-connected segments. It clusters endpoints within a configurable tolerance, rejects degenerate segments, removes duplicate graph edges, and returns bounded faces with source wall IDs.
- Added `addWallAndDetectRooms` and connected it to wall placement. Newly closed triangles, rectangles, irregular polygons, and loops adjoining an already-created room boundary become polygon room records in the existing plan model.
- Converted doors and windows hosted by consumed loose walls to room-edge placement, then removed those consumed loose walls. This keeps 2D, 3D, wall exports, and reports on their existing shared plan data.
- Added `test/geometryTopology.test.js` covering triangular, rectangular, irregular, adjacent, tolerant endpoint, disconnected, duplicate, floor-isolation, opening-migration, and degenerate cases.
- Existing rooms contribute boundary edges when detecting a newly adjoining loop. Faces fully contained by an existing room are not auto-created, so this increment does not silently duplicate a room during a partition operation.

## Remaining implementation phases

### 1. Robust topology transactions

- Split segments at endpoint-on-edge and edge-edge intersections; preserve stable wall IDs and return the subsegment mapping.
- Handle T-junctions, cross-junctions, overlapping/collinear segments, duplicate walls, and near-degenerate geometry with a documented tolerance policy.
- Detect faces at branches deterministically; support holes, shafts, courtyards, nested loops, and disconnected components.
- Add room splitting and merging transactions. Preserve room IDs/names/metadata deterministically and migrate hosted openings and wall materials without losing placements.
- Do not auto-create faces inside an existing room until the room-split transaction can replace the original safely.

### 2. Drawing, snapping, and editing

- Keep the wall tool active for connected multi-segment drawing and show a live face preview before commit.
- Add centralized configurable grid, endpoint, midpoint, intersection, perpendicular, parallel, wall, equipment, and cable snapping with guides and numeric coordinates.
- Route create, move, split, merge, trim, extend, offset, rotate, duplicate, and delete through validated geometry transactions.
- Group pointer-drag edits into predictable undo/redo operations; keep plan, openings, and connected objects in one transaction.

### 3. Synchronized architectural geometry

- Derive both views from the same validated plan geometry; add explicit wall junction and opening geometry instead of relying on overlapping extrusions.
- Support hosted door/window movement and wall edits with preserved opening offsets, bounds checks, and wall splitting/merging migration.
- Add slab/ceiling and selection geometry as derived views, not a second editable model.
- Extend room metadata with computed perimeter, volume, adjacency, and shared-wall references only after schema and migration behavior are defined.

### 4. Floors, RF, and cable integration

- Define floor-local/global coordinate conversion and test floor elevations, slabs, shafts, stairs, risers, and duplicated floors.
- Verify RF prediction and DAS geometry consume the same wall/opening graph after topology edits.
- Extend cable routes to connected 3D coordinates and verify displayed length, attenuation, schedules, exports, and reports agree.

### 5. Rendering and measured performance

- Preserve WebGL, on-demand rendering, CPU fallback, heatmap textures, camera controls, GLB/image exports, and report generation.
- Profile representative large plans before introducing caching, instancing, spatial indexes, BVH raycasting, workers, or WASM geometry.
- Add CAD, wireframe, x-ray, clipping, cable-only, equipment-only, and multi-floor visualization modes after geometry correctness is stable.
- Evaluate WebGPU only as an optional experiment after profiling and core topology work.

### 6. Compatibility and validation

- Define and version the saved-plan schema before changing stored geometry; migrate existing rooms, walls, openings, equipment, and cable data without changing IDs unnecessarily.
- Add automated coverage for the 25 geometry, snapping, history, synchronization, multi-floor, RF, migration, and export scenarios in the upgrade request.
- Verify desktop/Tauri builds and exports in addition to JavaScript tests. Record performance measurements on representative plans.

## Current boundaries and decisions

- Automatic closure currently requires connected wall endpoints (within 3 cm by default). A crossing or endpoint landing in the middle of a wall is not split into graph vertices yet, so it will not reliably create a room.
- Automatic room creation is for closed loops. It intentionally does not close three-sided chains, split existing rooms with partitions, merge rooms after deletion, or infer holes.
- Exact/near duplicate loose segments are rejected. Partial collinear overlap and intersection resolution remain for the robust-topology phase.
- New rooms use the existing polygon room shape and preserve source material by majority and height by maximum. No saved-project schema migration was needed for this increment.
- No performance benchmark was run; there is not yet a representative large-building fixture for the new topology engine.

## Validation

- `npm test`: 459 tests, 458 passed, 1 existing test skipped, 0 failed.
- `npm run build`: passed. Existing dependency/chunk-size warnings remain; this increment adds no dependency.
- `npx prettier --check src/utils/geometryTopology.js test/geometryTopology.test.js`: passed. `PlannerPage.jsx` has pre-existing formatting differences and was not reformatted wholesale.
