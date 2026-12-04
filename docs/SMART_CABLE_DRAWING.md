# Smart DAS cable drawing and the Cursor

The Cable tool on the cellular floor plan joins two physical RF ports with one cable. It uses the same cable record, port validation and RF engine as before (`physicalPorts.js`). This change covers the drawing itself and how to get out of it.

## Drawing workflow

1. **Turn the Cable tool on.** Press **C**, or use **Network › Cable** on the ribbon. Drawing starts at once; the "Select part" window no longer opens first. The tool bar shows the cable type, with **Change…** to pick another.
2. **Click where the cable starts.** This can be a part, an antenna or one of its ports.
   - If it has exactly one free, compatible port, that port is used.
   - If it has several, a small **port picker** opens beside it. A port is never guessed.
   - If it has none, the message says why, for example "SP-01 has no free compatible port (Used: from R-1 Out)".
3. **Move the pointer.** The preview line follows it, starting from the chosen connector.
4. **Optionally click bends.** How depends on the routing mode (below).
5. **Click the other end.** This can be the equipment or a port, and the same automatic choice applies. The cable is checked and saved.

**Either end may be clicked first.** The cable is always stored from the output to the input (`orientedEnds`). So clicking an antenna and then a splitter gives *splitter Out n → antenna Ant*.

**Continuous drawing:** after a cable is saved, the draft is cleared and the tool stays on, ready for the next cable.
- **Next output suggestion:** with **Suggest next output** ticked (the default), a cable from a splitter, coupler or combiner output offers that part's next free output as a button, for example **Next: SP-04 Out 2**.
- **Nothing is connected until you click.** The suggestion button only starts the next cable at that port; you still click the other end yourself.

**What is saved:** an unfinished cable is never saved. Only a completed, validated cable reaches the project, its history and autosave.

## Routing modes

Choose the mode in the tool bar under **Route**. The chosen mode stays for the next cables until you change it. Each new cable records its mode in `cable.routeMode`.

| Mode | Clicks on the plan | Saved route |
| --- | --- | --- |
| **Direct** | No bends on the start's floor; the message suggests Manual or Orthogonal | A straight line between the two ports. Bends on another floor (the route between floors) are kept |
| **Orthogonal** | Each click adds the 90° corner and the point | Horizontal and vertical runs only. The last leg to the port gets its corner too. **↔ then ↕** / **↕ then ↔** sets which way it turns first |
| **Manual** | Each click is a bend, exactly where you click | The clicked bends |

**Proposed geometry is not a verified pathway.** A direct or orthogonal route is a suggestion. The preview and the cable panel flag:
- walls the route crosses ("confirm the penetration on site");
- floor changes without a riser, shaft or route;
- estimated heights.

Nothing is rerouted automatically.

## Port snapping and colours

While the Cable tool is on, every port of every part and antenna on the floor is drawn:

| Colour | Meaning |
| --- | --- |
| Green | Free and compatible with the cable being drawn |
| Grey | Used by another cable, or switched off |
| Red with a cross | Valid on its own, but not for this cable: two outputs, the same part, a loop, or a legacy output of a BTS that uses radio-unit ports |
| Orange | The cable's start |

- **Hover text:** each port shows its readable name and the reason, for example "SP-01 · Out 1: Used: to A1 Ant".
- **Easier clicking:** the part under the pointer, the start and the part being picked open out (a splitter becomes a bar with its ports around it).
- **Hit area:** each port's click area is measured in screen pixels, so ports are as easy to hit at any zoom, while the drawn equipment keeps its size.
- **Snapping to ports:** near a part (not over its body), the pointer is pulled onto the nearest **compatible** port within 18 screen pixels (`PORT_SNAP_PX`). The port is ringed, and the chip by the pointer says "→ F4A Ant: click to connect". Port snapping comes before grid and CAD snapping.
- **Over a part's body:** a click there means that part. Its only port is used, or the picker opens; a port is never guessed.
- **Bends:** bends snap like other drawing to walls, wall ends, equipment and the grid.

**Supported ports:** radio unit ports (RU name and port), splitter outputs, coupler *Through* and *Tap*, combiner inputs and outputs, antenna inputs (multi-port antennas too), and riser *In* / *Out*.

**Validation:** every click goes through `connectionCheck`, and saving goes through `buildConnection`. Validation is never bypassed.

## Live preview

While a start port is chosen, the plan shows:
- the start connector (orange ring) and the confirmed bends (squares);
- the line to the pointer, shaped by the routing mode, which turns green on a compatible port.

The chip beside the pointer shows:
- the start port, and its floor when you are on another floor;
- the target port, or why the part under the pointer cannot take the cable;
- the estimated length, the cable type, the routing mode and the number of bends;
- up to two route checks.

**Length:** towards a port, the shown length is the length the saved cable will have (`cableLengthM` on the provisional cable). Towards empty plan, it is the plan length plus the floor-to-floor rise.

## Editing a drawn cable

Select a cable by clicking its line (Select tool).

**On the plan:**
- **Moving a run:** an orthogonal cable's straight runs have a bar handle; drag it to move the whole run sideways. A run that ends at the equipment gets a new corner there, so the cable still reaches its port (`moveRouteSegment`).
- **Other routes:** drag a round handle to add a bend. Drag a square bend to move it. **Double-click or right-click** a bend to remove it.

**In the cable panel:**
- **Route:** change the routing mode. **Reset route…** asks first, then replaces the bends on the cable's own floors with what Direct or Orthogonal proposes; bends on other floors stay (`resetRouteBends`).
- **Reconnect** either end, and change the **cable type**, length and connectors, as before.

**What edits preserve:** the cable id, port ids, radio unit and cable type stay. The length, attenuation and RF results follow from the new route, and a route change makes the prediction stale.

**Not an RF input:** `routeMode` records how the route was drawn. It is removed from the RF network input (`rfCables`), so changing only the mode keeps predictions current.

## Footer Cursor

The status bar has a **Cursor** button with a pointer icon, before the Static / Measurements / view controls. It adds no height to the bar.
- **Shown as pressed:** while Select is the tool.
- **Tooltip:** "Select / Cursor — exit drawing mode (V)".
- **The ribbon:** the ribbon's **Select** button reads from the same tool state, so the two always agree.

Clicking it calls the planner's single `switchTool` function, which the ribbon, the **V** / **C** keys and the panels also use. It:
- switches the tool to Select;
- drops the unfinished cable draft and closes the port picker;
- ends a wall chain, a room / boundary / region outline and a rectangle being dragged;
- clears a pending CAD pick (curved wall, mirror, offset, align) and a pending wall split.

**What stays:** completed cables, walls and equipment, the selection, zoom, floor and camera. Nothing completed is ever deleted.

**Where it works:**
- **Views:** 2D, 3D and split view.
- **Tools:** every drawing tool (cable, wall, room, polygon, boundary, prediction region, equipment and antenna placement, measure and other CAD tools).
- **Design Plan:** its tool bar has the same Cursor button. It leaves **Connect** mode and drops a half-made connection; **V** and **Escape** do the same there.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| **V** | Select / Cursor: leave any drawing tool (the same as the footer button) |
| **C** | DAS Cable tool (cellular projects) |
| **Escape** | Cancel the unfinished drawing. The tool stays on |
| **Backspace** | Remove the last bend of the cable being drawn |
| **Delete** / **Backspace** | Delete the selection (only when no cable is being drawn) |
| **Shift** (held) | Draw straight: 0 / 45 / 90° from the last point |
| **Alt** (held) | No snapping for this point (ports, walls and grid) |
| **Right-click** | Cancel the unfinished cable route. On a bend of a selected cable: remove that bend |
| **Ctrl+Z / Ctrl+Y** | Undo / redo completed operations (a cable is one step) |

**Conflicts are avoided** (`drawingShortcuts.js`, tested):
- **Modifiers:** a letter with Ctrl, Cmd or Alt is never a drawing key. Ctrl+C stays copy and Ctrl+V stays paste.
- **Typing:** keys typed in an input, text area, drop-down, editable text or an open dialog go to that field.
- **3D view:** its keys (N, F, +, −, arrows) do not use V or C.
- **Wall drawing:** typing a length keeps the digit keys and Backspace.
- **Backspace:** with a cable being drawn, it never deletes the selected equipment.

## Cross-floor cables

- **The draft survives a floor change:** you can start a cable, click bends, change floor with the floor tabs, and continue. The start port and the confirmed bends are kept.
- **On another floor:** the tool bar and the chip show the start's floor, for example "From BTS-C RU-C P2 (First)". The equipment on the destination floor can then be clicked.
- **Shafts:** route through a riser or shaft by connecting to its ports, or click a bend at the shaft position on each floor.
- **Vertical length:** the floor-to-floor rise is part of the 3D route.
- **Cable type:** with **Auto**, a cable between floors gets the 7/8″ riser feeder.
- **No invented pathway:** a cable that changes floor without a riser, shaft or route is flagged. Its vertical run is estimated straight up at its start, as before.
- **Cancelling:** the Cursor, Escape and right-click cancel the unfinished route whichever floor is shown.

## Design Plan synchronization

- **One canonical record:** a cable completed on the floor plan is the same `plan.cellular.cables` record the Design Plan draws, so it appears there at once. The Design Plan's Connect mode builds the same record.
- **Shared state:** deletion, reconnection, equipment moves and port occupancy are shared, because both views read the same records.
- **One line per cable:** one physical cable is one line, however many carriers it carries. Carriers are never split into separate cables.

## Tests

| Test | Covers |
| --- | --- |
| `test/smartCableDrawing.test.js` (16) | Automatic choice of a single compatible port and the picker for several (never guessed). Direct port-to-port cables from either end, keeping radio units. Rejection of occupied, disabled and incompatible ports (two outputs, same part, loop, legacy BTS output). Orthogonal routes (corners, horizontal- or vertical-first, clicks), manual and direct bends, Shift constraint. The draft reducer (start, bends, undo, pick, cancel; the plan untouched). Continuous drawing and the next-output suggestion. Keyboard shortcuts and their conflicts (Ctrl, text fields, dialogs, 3D keys). Cross-floor cables (draft across floors, 7/8″, vertical length, flags, wall crossing). Route editing (moving a run, reset, same ids, ports and radio unit, length recalculated, prediction stale; routing mode not an RF input). Design Plan: one edge per physical cable, shared occupancy. Undo and redo. Legacy cables. Connector layout and screen-space snapping. The footer Cursor and ribbon Select rendered for each tool, and the Design Plan Cursor |
| Full suite (`npm test`) | 829 tests, all passing; production build OK |
| `scripts/e2e-smart-cable-drawing.mjs` (headless Chrome, dev server, API, temporary project) | **62/62** on a floor with a BTS with a radio unit, combiners, splitters, a coupler, a shaft and several antennas. See the list below |
| Ravinder copy, `worker/out/rf-signal-flow/ravinder_check.mjs` against the previous commit | 38/38: stamps, prediction requests and antenna powers unchanged for every carrier |
| Ravinder copy, `worker/out/smart-cable-drawing/ssr_check.mjs` | The floor plan with the Cable tool and port picker, the tool bar, the cable panel, the footer and the Design Plan render with the real project |

The browser test (`scripts/e2e-smart-cable-drawing.mjs`) checks:
- **Shortcuts:** C turns the tool on without a dialog.
- **Ports:** green and grey ports; the start port; the inputs shown as incompatible from an input.
- **Starting:** a one-click start at an antenna; the live preview and chip.
- **Port picker:** the picker on a splitter and on a BTS with a radio unit.
- **Continuous drawing:** the next-output suggestion.
- **Routes:** an orthogonal cable with only horizontal and vertical runs; manual bends with Backspace.
- **Refusals:** a used splitter refused with a reason.
- **Snapping:** a click beside a port connects it.
- **Cancelling:** right-click and Escape cancel; the footer Cursor cancels, matches the ribbon and leaves completed cables. **V** ends a wall chain.
- **Cross floors:** a cable from First to Ground through a shaft point.
- **Editing:** moving an orthogonal run, then Ctrl+Z.
- **Design Plan:** one edge per cable; its Cursor and **V** leave Connect.
- **Errors:** no page errors.

**Screenshots** in `worker/out/smart-cable-drawing/` (not committed):
- **Before** (the previous commit): `before-1-select-tool.png`, `before-2-cable-tool-dialog.png`, `before-3-cable-tool-pick.png`, `before-4-splitter-ends.png`.
- **After:** `1-select-tool.png`, `2-live-preview.png`, `3-port-picker.png`, `4-orthogonal-cable.png`, `5-drawing-then-cursor.png`, `6-after-cursor.png`, `7-cross-floor.png`, `8-route-edited.png`, `9-design-plan.png`.

## Code

| File | Role |
| --- | --- |
| `src/infra/cellular/cableDrawing.js` | Port choices, the automatic port, orientation, the draft reducer, routing modes, the preview path, length, route flags, the next-output suggestion and route editing |
| `src/utils/drawingShortcuts.js` | Shortcut table, text-field detection and `drawingShortcut` |
| `src/components/planner/connectorLayout.js` | Connector positions as drawn, and screen-space port snapping |
| `src/components/planner/CableDrawingControls.jsx` | Routing controls, port picker and pointer chip (Tailwind) |
| `src/components/planner/Plan2D.jsx` | Port colours, snapping, live preview, right-click cancel, run handles |
| `src/routes/PlannerPage.jsx` | Draft state, `switchTool`, the V / C / Escape / Backspace keys, completion through `buildConnection` |
| `src/components/planner/WorkspaceFooter.jsx` | `CursorButton` |
| `src/components/planner/DasInspector.jsx` | Cable tool bar and cable route fields |
| `src/components/planner/DasSchematic.jsx` | Design Plan Cursor |

## Known limitations

- **No pathway routing:** the orthogonal route is geometric only. It does not avoid walls or follow trays or ceilings; it flags wall crossings instead.
- **3D view:** it keeps the port picker in the tool bar and has no pointer chip or port snapping. Ports are clicked as before.
- **Moving runs:** only orthogonal cables have run handles. On other cables, add or move bends.
- **Mode not changed by an edit:** dragging a bend of an orthogonal cable can make a run diagonal, and the cable stays marked Orthogonal until **Reset route…**.
- **Session settings:** the routing mode and *Suggest next output* last for the session and are not saved in the project.
- **Cursor scope:** the footer Cursor is not shown on the Design Plan, which has its own Cursor in its tool bar.
