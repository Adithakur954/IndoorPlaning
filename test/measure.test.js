// Measurements kept on the plan: distance, angle and area dimensions.
import assert from "node:assert/strict";
import test from "node:test";
import {
  angleAt,
  dimensionPoints,
  dimensionValue,
  moveDimension,
  polygonMeasure,
  setDimensionPoint,
} from "../src/utils/measure.js";

const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) <= e, `expected ${b}, got ${a}`);

test("angle at a vertex, in degrees 0..180", () => {
  near(angleAt({ x: 1, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 1 }), 90);
  near(angleAt({ x: 1, z: 0 }, { x: 0, z: 0 }, { x: -1, z: 0 }), 180);
  near(angleAt({ x: 2, z: 0 }, { x: 0, z: 0 }, { x: 1, z: Math.sqrt(3) }), 60, 1e-9);
  assert.equal(angleAt({ x: 0, z: 0 }, { x: 0, z: 0 }, { x: 1, z: 0 }), null);
});

test("area and perimeter of a closed polygon, either winding", () => {
  const sq = [{ x: 0, z: 0 }, { x: 4, z: 0 }, { x: 4, z: 3 }, { x: 0, z: 3 }];
  assert.deepEqual(polygonMeasure(sq), { area: 12, perimeter: 14 });
  assert.deepEqual(polygonMeasure([...sq].reverse()), { area: 12, perimeter: 14 });
});

test("distance, angle and area dimensions: values, editing a point, moving", () => {
  const dist = { id: "d", floorId: "f", x1: 0, z1: 0, x2: 3, z2: 4 };
  assert.equal(dimensionValue(dist).value, 5);
  const longer = setDimensionPoint(dist, 1, { x: 6, z: 8 });
  assert.equal(dimensionValue(longer).value, 10);
  assert.deepEqual(dimensionPoints(moveDimension(dist, 1, 1)), [{ x: 1, z: 1 }, { x: 4, z: 5 }]);
  const ang = { id: "a", floorId: "f", kind: "angle", points: [{ x: 1, z: 0 }, { x: 0, z: 0 }, { x: 0, z: 2 }] };
  near(dimensionValue(ang).value, 90);
  near(dimensionValue(setDimensionPoint(ang, 2, { x: -1, z: 1 })).value, 135);
  const area = { id: "r", floorId: "f", kind: "area", points: [{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 2 }] };
  near(dimensionValue(area).value, 2);
  near(dimensionValue(area).perimeter, 4 + Math.SQRT2 * 2);
  const moved = moveDimension(area, 10, 0);
  near(dimensionValue(moved).value, 2);
  assert.equal(dimensionPoints(moved)[0].x, 10);
});
