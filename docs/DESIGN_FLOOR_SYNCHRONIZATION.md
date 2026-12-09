# Design Plan ↔ Floor Plan synchronization

The cellular Design Plan and the floor plans are two views of one physical DAS network. Both read the same records. Nothing is copied between them, and nothing needs to be imported.

## Architecture

| Record | Role |
| --- | --- |
| `plan.sources` (kind `das`, `cellular`) | Every BTS (with its radio units and ports), splitter, coupler, combiner, riser and antenna, with its installation `floorId` and plan x / z |
| `plan.cellular.cables` | Every physical cable with its port endpoints, type and route points |
| `plan.floors` | The floor bands (highest elevation first) and floor levels |
| `plan.designPlan` | **Presentation only** (version 2): `pos` (schematic places), `hidden`, `hiddenCables`, `feedColors` |

The code is split across four modules:

- **`src/infra/cellular/designPlanView.js`:** visibility (`designPlanIds`, `designPlanCableIds`, `withDesignPlanVisibility`, `hiddenOnDesignPlan`), the floor-band layout (`designPlanLayout`, `bandAt`, `schematicDrop`, `withSchematicPosition`), cleanup (`cleanDesignPlan`), the version-1 migration (`migrateDesignPlan`) and the filters (`downstreamOf`, `networkBranch`).
- **`src/infra/cellular/floorReassignment.js`:** `reassignFloor` is the **single** floor-change implementation, used by Design Plan drag-and-drop, the Design Plan floor field, the floor-plan part panel and the antenna panel. It also provides `placementStatus` and `cableRouteReview`.
- **`src/components/planner/DesignPlanControls.jsx`:** the visibility filters and the drop-destination indicator, in Tailwind.
- **`src/components/planner/DasSchematic.jsx`:** renders the view and calls the modules above.

## Automatic visibility

- **What is shown:** every DAS item on an existing floor, and every cable whose two ends are shown, unless that item or cable has been hidden. Wi-Fi equipment is never shown.
- **New equipment:** a part or antenna placed on a floor plan, pasted, duplicated with a floor, imported from an IDA file or added by an optimisation appears at once. It needs no import or refresh. So does a new cable from either view.
- **Equipment added from the Design Plan:** it is created as a normal physical component on the floor chosen in **Add to**.
- **Hide from Design Plan** (in the inspector) is presentation only. The item stays on its floor plan, in the network and in every calculation, and prediction stamps do not change. Hidden items are counted in **Hidden (n)**, which opens the picker to show them again; **Show all** shows everything.
- **Delete** removes the item from the project, on both views, with its cables. It asks for confirmation first, and the dialog names the floor and the number of cables.
- **Filters:** floor, equipment type, BTS (everything a BTS feeds), operator or carrier (from the RF signal engine), and *selected branch only* (the path to the sources plus everything downstream). They change only what is drawn, and are kept for the session; they are not saved.

## Floor reassignment workflow

**Dragging a node**

- While dragging, the band under the node's centre is highlighted. The node's real rendered height counts, so a tall BTS box is placed by its own centre. A status line names the destination.
- If the destination is a different floor, the band is shown amber and the status line reads "Drop to move SP-01 from First to Second…".
- **Same band:** only the schematic place is saved, as `{ floorId, x, dy }`. Physical x / z, height and prediction stamps do not change.
- **Another band:** `reassignFloor` sets the item's `floorId` and its schematic place in the new band, as **one** mutation, so one undo restores both. The floor plans update at once, because they draw from `floorId`.
- **The floor field:** the field in the Design Plan inspector, the floor-plan part panel ("Installation floor") and the antenna panel ("Floor") all call the same function. With no schematic place given, the item is arranged automatically in its new band.

**Preserved by a floor move**

- the component id, model and settings
- the radio units and radio-unit port ids
- the physical port ids
- every cable: its id, endpoints, cable type and route points

## Schematic coordinates

- **Saved places are floor-relative.** `x` is a drawing coordinate and `dy` is measured from the top of the item's floor band. Adding or removing parts, bands growing or shrinking, elevation changes, floor reordering and a BTS gaining radio units therefore never push a node into another floor's band.
- **A stale place is ignored.** A saved place whose `floorId` is no longer the item's floor is ignored and the item is arranged automatically.
- **Layout: a riser schematic.** Dragged nodes keep their places. Automatic nodes sit on a grid of columns and rows:
  - A cable to a lower floor (a riser run) goes **straight down**. The fed part takes the same column, on the first row of its floor, and the cable leaves the bottom of its part and enters the top of the next. Riser runs are drawn dashed.
  - A cable on the same floor goes **one column to the right**. Its siblings take the rows below.
  - A second riser from the same part (CB1 Out 2, Out 3 …) takes the first column that is clear on every floor it passes. A vertical run keeps its column free on those floors, so no line crosses a part.
  - Parts laid out from a dragged part keep their place relative to it: a riser stays straight under a dragged combiner.
  - An automatic node moves to the first free row when a dragged node is in the way. Nodes never overlap and never cover the floor names (x ≥ `MIN_X`). Each band grows to hold all of its nodes, including tall BTS boxes.
- **Connecting snaps the fed part into the layout.** A cable made with Connect on the Design Plan clears the saved place of the part it feeds, so that part goes straight under (or beside) the part feeding it. Drag it afterwards to put it anywhere else.
- **Insert before** (in the inspector of a selected part or antenna) puts a splitter, coupler or combiner in front of it, as one undo step (`insertBefore`, `src/infra/cellular/insertPart.js`). The new part goes on the same floor, 1 m before the part. The cable that fed the part now feeds the new part, with the same id, type and route. A new cable runs from the new part's main output (a coupler's Through, a splitter's Out 1) to the part's input. On the Design Plan the new part takes the part's place, and the part with everything after it moves one step on.
- **Auto arrange** clears the schematic places only. It never changes installation floors or plan positions. On a project whose parts were placed by hand, one Auto arrange lays out the whole riser.
- **Floor duplication** copies the originals' places to the copies' new band.

## Physical placement policy

Schematic pixels are never converted to metres.

- **Plan position:** every floor shares the building's x / z frame, so a moved item keeps its plan x / z and its mounting height above its floor.
- **Placement check:** `placementStatus` checks the position against the destination floor's rooms and building outlines, or against the floor drawing's extent when the floor has neither.
  - **outside:** the item is marked **Needs placement**, with a badge on its node and a note in its panels. Use *Show on floor* and drag it into place. Nothing is moved automatically.
  - **unverified:** the floor has no geometry, so the position cannot be checked.
- **Height check:** a mounting height above the destination floor's clear height is reported.

## Cable routing

- **Unchanged by a move:** cables keep their ids, port and radio-unit endpoints, cable types and valid route points. A cable is never deleted or retyped because an end changed floor.
- **Recalculated:** endpoint coordinates, horizontal and vertical lengths, attenuation and RF results follow from the new floor level (`cableRoute3D`, `cableLengthM`).
- **Flagged, never rerouted:** `cableRouteReview` flags, without inventing a pathway, a cable that now changes floor with no riser, shaft or route points. Its vertical run is estimated straight up at its start. It also flags a cable whose ends are on one floor but whose route still passes another, and route points on floors that no longer exist.

## RF calculation implications

These all derive from `floorId` and the cables, so they follow a floor move immediately:

- cable lengths, losses and link budget
- the multi-operator RF signal flow
- RF readiness and prediction inputs
- BOQ floor allocation, cable schedules and trunking

The prediction stamps include the floors and cable lengths, so a physical floor move makes the affected predictions stale. Schematic dragging, hiding, filtering and Auto arrange change only `plan.designPlan`, which is not part of any stamp, so predictions stay current.

## Legacy compatibility

Version 1 projects are migrated on opening (`migratePlan` → `migrateDesignPlan`). Version 1 stored `ids` and `cableIds` for imported items and absolute `pos` `{x, y}` places.

- **Visibility:** every DAS item and cable is shown, so `ids` and `cableIds` are dropped.
- **Saved places:** each absolute place is resolved against the band layout of that time (the items then imported, with automatic rows). It is kept as a floor-relative place only if the node's centre was inside **its own** floor's band.
- **Inconsistent places:** a place over another floor's band is dropped, with a note in the migration changes, and the item is arranged automatically. It is never taken as a floor move.
- **No equipment changes:** the migration never changes or deletes equipment, cables or floors.

Stale references are removed on opening, after a floor deletion and after an item deletion (`cleanDesignPlan`). These are places or hidden marks of items, cables or floors that no longer exist.

Undo and redo, SQLite autosave, reopening, copy and paste, project and floor duplication, floor deletion and IDA export and import all carry the same records. Version 2 passes through unchanged.

## Tests performed

| Test | Covers |
| --- | --- |
| `test/designFloorSync.test.js` (14) | Automatic visibility (no Wi-Fi). Version 1 migration: consistent place kept, inconsistent place not taken as a move, equipment unchanged, idempotent on reopening. Floor-plan, pasted, duplicated-floor and new-cable items appear. Same-floor drag (no physical change, stamps kept). Cross-floor drop (band under the real node centre; ids, radio units, ports, cables and type kept; lengths recalculated; route flagged). Stale predictions and changed RF powers after a move; link budget equals prediction input; one undo step. Property floor change. Placement validation (inside, outside, unverified, clear height). Cable route review. Floor-relative places under band growth, shrinking, elevation reorder and BTS growth. Overlap-free automatic layout; Auto arrange changes nothing physical. Hiding vs deletion with cleanup. Branch filter. Migration of a project without a design plan and of a Wi-Fi project. |
| `test/portableProject.test.js` | IDA round trip of design plan version 2 (places, hidden items, colours), unchanged after reopening |
| Ravinder copy, `worker/out/design-floor-sync/ravinder_sync_check.mjs` | 10/10 checks. All 261 DAS items and 257 valid cables shown. Migration changed no equipment. Every node in its own band. A splitter moved Basement → 7th floor keeps its id, ports and cables, its cable lengths are recalculated and its prediction goes stale; a schematic drag keeps the prediction current. The copy itself was unchanged. |
| Browser, `scripts/e2e-design-plan-sync.mjs` (headless Chrome, dev server and API, temporary project) | 25/25 checks, with screenshots in `worker/out/design-floor-sync/`. Everything shown without import. Same-floor drag saved as a floor-relative place with no equipment change. Destination named while dragging. Drop changes the saved `floorId` with id, position and cables kept, and the node is redrawn in the new band. Ctrl+Z restores in one step. The inspector floor field moves the item. Hide and Show all. No page errors. |

## Known limitations

- **Cross-floor routes:** a cross-floor cable without a riser is flagged, but no riser is proposed or placed for it.
- **Out-of-geometry positions:** an item outside the destination floor's geometry keeps its x / z until the user places it. There is no destination-position picker in the drop flow itself; *Show on floor* is used instead.
- **Filters are not saved:** the visibility filters are per session.
- **Older app versions:** they ignore design plan version 2 and show only their own imported `ids`. Opening a project in an older version therefore shows an empty Design Plan, but never changes equipment.
