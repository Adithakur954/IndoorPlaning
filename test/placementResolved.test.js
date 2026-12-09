// A part on a room's wall line is on its floor, and the "outside" banner about a
// part becomes "resolved" once it is placed (instead of staying until closed).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PLACEMENT_TOLERANCE_M,
  misplacedItems,
  placementResolvedMessage,
  placementStatus,
} from "../src/infra/cellular/floorReassignment.js";

const plan = (parts) => ({
  floors: [{ id: "f2", name: "Level 2", elevation: 3.2 }],
  rooms: [
    {
      id: "r1",
      floorId: "f2",
      name: "Floor",
      shape: "polygon",
      polygonPoints: [
        { x: 0, z: 0 },
        { x: 10, z: 0 },
        { x: 10, z: 5 },
        { x: 0, z: 5 },
      ],
    },
  ],
  sources: parts.map(([id, x, z]) => ({ id, name: id, kind: "das", dasType: "splitter", floorId: "f2", x, z })),
});

test("a part on the wall line, or just beside it, is on the floor; further out it needs placing", () => {
  const p = plan([["SP6", 10, 2], ["SP7", 10 + PLACEMENT_TOLERANCE_M - 0.05, 2], ["SP8", 12, 2], ["SP9", 5, 2]]);
  const status = (id) => placementStatus(p, p.sources.find((s) => s.id === id)).status;
  assert.equal(status("SP9"), "inside");
  assert.equal(status("SP6"), "inside", "on the wall line");
  assert.equal(status("SP7"), "inside", "within the tolerance");
  assert.equal(status("SP8"), "outside");
  assert.deepEqual([...misplacedItems(p).keys()], ["SP8"]);
});

test("the outside warning becomes resolved when the part is placed", () => {
  const before = plan([["SP8", -2.5, -1]]);
  const after = plan([["SP8", 4, 2]]);
  const stale = "SP8 moved to Level 2. Check: SP8 is outside every room and outline of Level 2 (-2.5, -1.0 m): place it on the floor plan Undo moves it back.";
  const m = placementResolvedMessage(after, misplacedItems(before), misplacedItems(after), stale);
  assert.equal(m, "Resolved: SP8 is now inside the floor plan of Level 2.");
  // no message shown: the resolved note appears
  assert.equal(placementResolvedMessage(after, misplacedItems(before), misplacedItems(after), ""), m);
});

test("a message about something else stays, nothing fixed changes nothing, others still outside are counted", () => {
  const before = plan([["SP6", -3, -3], ["SP8", -2.5, -1]]);
  const after = plan([["SP6", -3, -3], ["SP8", 4, 2]]);
  assert.equal(placementResolvedMessage(after, misplacedItems(before), misplacedItems(after), "Cable added."), "Cable added.");
  assert.equal(
    placementResolvedMessage(after, misplacedItems(before), misplacedItems(after), ""),
    "Resolved: SP8 is now inside the floor plan of Level 2. 1 item still needs placing.",
  );
  assert.equal(placementResolvedMessage(before, misplacedItems(before), misplacedItems(before), "x"), "x");
  // a part deleted is not "resolved"
  const gone = plan([["SP6", -3, -3]]);
  assert.equal(placementResolvedMessage(gone, misplacedItems(before), misplacedItems(gone), ""), "");
});
