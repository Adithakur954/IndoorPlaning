import test from "node:test";
import assert from "node:assert/strict";
import { wallsFullyInsideBox } from "../src/utils/boxSelection.js";

test("wall-only marquee includes only complete walls on the active floor", () => {
  const walls = [
    { id: "inside", floorId: "f1", x1: 1, z1: 1, x2: 4, z2: 4 },
    { id: "crosses-edge", floorId: "f1", x1: 1, z1: 1, x2: 11, z2: 1 },
    { id: "other-floor", floorId: "f2", x1: 1, z1: 1, x2: 4, z2: 4 },
  ];
  assert.deepEqual(
    wallsFullyInsideBox(walls, "f1", { minX: 0, minZ: 0, maxX: 5, maxZ: 5 }).map((wall) => wall.id),
    ["inside"],
  );
});
