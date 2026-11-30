// Topology engine timings on a synthetic large floor: an N x N grid of rooms
// (shared walls, T and X junctions), as drawn wall by wall into one floor.
//   node scripts/bench-topology.mjs [N]
import {
  addWalls,
  applyTopology,
  deleteWalls,
  moveWalls,
  syncWallBoundRooms,
} from "../src/utils/geometryTopology.js";
import { snapPoint, snapSettings, snapTargets } from "../src/utils/cadSnap.js";
import { floorWallSegments, floorWallSolids, wallFootprints } from "../src/utils/wallSolids.js";

const N = Number(process.argv[2]) || 30;
const S = 4; // room size, metres
let n = 0;
const makeId = () => `w${++n}`;
const walls = [];
// full-length grid lines: each crossing is split by the engine
for (let i = 0; i <= N; i++) {
  walls.push({
    id: makeId(),
    floorId: "f",
    x1: 0,
    z1: i * S,
    x2: N * S,
    z2: i * S,
    material: "drywall",
    height: 3,
  });
  walls.push({
    id: makeId(),
    floorId: "f",
    x1: i * S,
    z1: 0,
    x2: i * S,
    z2: N * S,
    material: "concrete",
    height: 3,
  });
}
const empty = {
  floors: [{ id: "f", elevation: 0 }],
  interiorWalls: [],
  rooms: [],
  doors: [],
  windows: [],
  boundaries: [],
};
const time = (label, fn) => {
  const t = performance.now();
  const out = fn();
  console.log(
    `${label.padEnd(46)} ${(performance.now() - t).toFixed(1).padStart(8)} ms`,
  );
  return out;
};

const built = time(`build ${N}x${N} grid in one transaction`, () =>
  addWalls(empty, walls, makeId),
);
const plan = built.plan;
console.log(
  `  walls after splitting: ${plan.interiorWalls.length}, rooms: ${plan.rooms.length}`,
);
const mid = plan.interiorWalls[Math.floor(plan.interiorWalls.length / 2)];
time("add one partition (split a room)", () =>
  addWalls(
    plan,
    [
      {
        id: "p",
        floorId: "f",
        x1: mid.x1 + 0.01,
        z1: 1,
        x2: mid.x1 + 0.01,
        z2: 3,
        material: "glass",
      },
    ],
    makeId,
  ),
);
time("drag frame: move one wall + re-derive rooms (dirty region)", () =>
  syncWallBoundRooms(moveWalls(plan, [mid.id], 0.1, 0.1), plan),
);
time("drag frame, whole floor (before the dirty region)", () =>
  applyTopology(moveWalls(plan, [mid.id], 0.1, 0.1), "f", { preview: true }),
);
time("wall footprints with joined corners (2D)", () =>
  wallFootprints(floorWallSegments(plan, "f", [])),
);
const solids = time("wall solids batched per material (3D)", () =>
  floorWallSolids(plan, "f", { merged: [] }),
);
console.log(
  `  3D: ${solids.length} draw calls for walls, ${solids.reduce((n, g) => n + g.positions.length / 9, 0)} triangles`,
);
time("drag end: commit topology", () =>
  applyTopology(moveWalls(plan, [mid.id], 0.1, 0.1), "f", {
    makeId,
    changedIds: [mid.id],
  }),
);
time("delete one wall (merge two rooms)", () =>
  deleteWalls(plan, [mid.id], makeId),
);
const targets = time("snap targets (ends, midpoints, crossings)", () =>
  snapTargets(plan, "f"),
);
time("1000 snap queries", () => {
  const settings = snapSettings({});
  for (let i = 0; i < 1000; i++)
    snapPoint({ x: (i * 0.37) % (N * S), z: (i * 0.53) % (N * S) }, targets, {
      settings,
      from: { x: 1, z: 1 },
    });
});
