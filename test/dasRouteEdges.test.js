// DAS cableRoute3D edge cases: invalid elevations, missing floors, connector
// positions and ambiguous (diagonal) floor changes.
import test from "node:test";
import assert from "node:assert/strict";
import { cableLengthEstimated, cableLengthM, cableRoute3D } from "../src/infra/cellular/das.js";

const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `expected ${b}, got ${a}`);
const base = (extra = {}) => ({
  floors: [
    { id: "g", name: "Ground", elevation: 0 },
    { id: "l1", name: "Level 1", elevation: 4 },
  ],
  sources: [
    { id: "src", floorId: "g", kind: "das", dasType: "source", name: "BTS", x: 0, z: 0, heightM: 2.5 },
    { id: "ant", floorId: "l1", kind: "cellular", name: "Ant", x: 6, z: 0, heightM: 2.5 },
  ],
  cellular: { cables: [] },
  ...extra,
});
const cable = (points, extra = {}) => ({ id: "c", from: "src", to: "ant", routeHeightM: 2.5, points, ...extra });

test("a vertical riser at one point: no issues, length is horizontal + rise", () => {
  const plan = base();
  const c = cable([{ floorId: "g", x: 3, z: 0, heightM: 2.5 }, { floorId: "l1", x: 3, z: 0, heightM: 2.5 }]);
  const route = cableRoute3D(plan, c);
  assert.deepEqual(route.issues, []);
  assert.equal(route.estimated, false);
  near(cableLengthM(plan, c), 3 + 4 + 3);
});

test("a diagonal floor change is not drawn through the slab: vertical at the leaving point, reported", () => {
  const plan = base();
  const c = cable([{ floorId: "g", x: 3, z: 0, heightM: 2.5 }, { floorId: "l1", x: 5, z: 0, heightM: 2.5 }]);
  const route = cableRoute3D(plan, c);
  assert.ok(route.issues.some((t) => /changes floor between/.test(t)));
  assert.equal(route.estimated, true);
  assert.equal(cableLengthEstimated(plan, c), true);
  // every segment is horizontal or vertical
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1],
      b = route.points[i];
    assert.ok(Math.abs(a.y - b.y) < 1e-9 || (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.z - b.z) < 1e-9));
  }
  // 3 along, 4 up at x = 3, then 2 + 1 across level 1 (not the 4.47 m diagonal)
  near(cableLengthM(plan, c), 3 + 4 + 2 + 1);
});

test("a missing floor or an invalid elevation is reported and the route is an estimate", () => {
  const missing = base({
    sources: [
      { id: "src", floorId: "g", kind: "das", dasType: "source", x: 0, z: 0, heightM: 2.5 },
      { id: "ant", floorId: "gone", kind: "cellular", x: 6, z: 0, heightM: 2.5 },
    ],
  });
  const r1 = cableRoute3D(missing, cable([]));
  assert.ok(r1.issues.some((t) => /floor "gone", which is not in the plan/.test(t)));
  assert.equal(r1.estimated, true);
  const invalid = base({ floors: [{ id: "g", name: "Ground", elevation: "x" }, { id: "l1", name: "Level 1", elevation: 4 }] });
  const r2 = cableRoute3D(invalid, cable([{ floorId: "g", x: 3, z: 0, heightM: 2.5 }, { floorId: "l1", x: 3, z: 0, heightM: 2.5 }]));
  assert.ok(r2.issues.some((t) => /Ground has no valid elevation/.test(t)));
  assert.equal(r2.estimated, true);
});

test("stated connector positions move the cable ends to the ports", () => {
  const plan = base({
    sources: [
      { id: "src", floorId: "g", kind: "das", dasType: "source", x: 0, z: 0, heightM: 2.5, connectors: { out1: { dx: 0.2, dz: 0, dyM: -0.1 } } },
      { id: "ant", floorId: "g", kind: "cellular", x: 6, z: 0, heightM: 2.5, connectors: { ant: { dx: 0, dz: 0.1, dyM: 0 } } },
    ],
  });
  const c = { id: "c", from: "src", to: "ant", routeHeightM: 2.5, points: [] };
  const route = cableRoute3D(plan, c);
  near(route.points[0].x, 0.2);
  near(route.points[0].y, 2.4);
  near(route.points.at(-1).z, 0.1);
  // 0.1 up to the route height, 5.8 along, 0.1 across to the antenna's port
  near(cableLengthM(plan, c), 0.1 + Math.hypot(5.8, 0.1));
});
