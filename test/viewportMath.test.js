import test from "node:test";
import assert from "node:assert/strict";
import {
  clampPan,
  clampZoom,
  fractionsAtWorldPoint,
  normalizeWheelDelta,
  viewportBox,
  zoomAroundFraction,
  zoomFromWheel,
} from "../src/components/planner/viewport/viewportMath.js";

const bounds = { minX: -10, minZ: 5, width: 120, height: 80 };

test("wheel delta modes normalize pixels, lines and pages", () => {
  assert.equal(normalizeWheelDelta(12, 0, 900), 12);
  assert.equal(normalizeWheelDelta(2, 1, 900), 32);
  assert.equal(normalizeWheelDelta(-1, 2, 900), -900);
  assert.equal(normalizeWheelDelta(Number.NaN, 0), 0);
});

test("wheel zoom is exponential, reversible and bounded", () => {
  const start = 1.25;
  const zoomed = zoomFromWheel(start, -80);
  assert.ok(zoomed > start);
  assert.ok(Math.abs(zoomFromWheel(zoomed, 80) - start) < 1e-12);
  assert.equal(zoomFromWheel(3.99, -2000), 4);
  assert.equal(zoomFromWheel(0.26, 2000), 0.25);
  assert.equal(clampZoom(0), 0.25);
});

test("cursor anchoring preserves the world point at the center and corners", () => {
  for (const fraction of [
    { x: 0.5, y: 0.5 },
    { x: 0.02, y: 0.03 },
    { x: 0.98, y: 0.97 },
    { x: 0, y: 1 },
  ]) {
    const pan = zoomAroundFraction(bounds, 1, 2.5, { x: 0, z: 0 }, fraction);
    const before = viewportBox(bounds, 1, { x: 0, z: 0 });
    const after = viewportBox(bounds, 2.5, pan);
    assert.ok(Math.abs(before.x + before.width * fraction.x - (after.x + after.width * fraction.x)) < 1e-10);
    assert.ok(Math.abs(before.y + before.height * fraction.y - (after.y + after.height * fraction.y)) < 1e-10);
  }
});

test("zooming out at screen edges keeps the pointer anchored without unbounded pan", () => {
  for (const fraction of [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, { x: 0.5, y: 1 }]) {
    const pan = zoomAroundFraction(bounds, 1, 0.5, { x: 0, z: 0 }, fraction);
    const before = viewportBox(bounds, 1, { x: 0, z: 0 });
    const after = viewportBox(bounds, 0.5, pan);
    assert.ok(Math.abs(before.x + before.width * fraction.x - (after.x + after.width * fraction.x)) < 1e-10);
    assert.ok(Math.abs(before.y + before.height * fraction.y - (after.y + after.height * fraction.y)) < 1e-10);
  }
});

test("world points convert back to viewport fractions", () => {
  const box = viewportBox(bounds, 2, { x: 3, z: -2 });
  const point = { x: box.x + box.width * 0.17, z: box.y + box.height * 0.83 };
  const fraction = fractionsAtWorldPoint(box, point.x, point.z);
  assert.ok(Math.abs(fraction.x - 0.17) < 1e-12);
  assert.ok(Math.abs(fraction.y - 0.83) < 1e-12);
});

test("pan is clamped to the floor at min, max and reset zoom", () => {
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12);
  const atOne = clampPan(bounds, 1, { x: 90, z: -90 });
  near(atOne.x, 3.6); near(atOne.z, -2.4);
  const atTwo = clampPan(bounds, 2, { x: 90, z: -90 });
  near(atTwo.x, 33.6); near(atTwo.z, -22.4);
  const reset = zoomAroundFraction(bounds, 3, 1, { x: 24, z: -16 });
  near(reset.x, 3.6); near(reset.z, -2.4);
});

test("the 100 % view frames the building, panning still reaches the rest of the drawing sheet", () => {
  const bounds = { minX: 0, minZ: 0, width: 100, height: 40, extent: { minX: -150, maxX: 250, minZ: -100, maxZ: 140 } };
  const left = clampPan(bounds, 1, { x: -1e9, z: -1e9 });
  const right = clampPan(bounds, 1, { x: 1e9, z: 1e9 });
  // the view (100 x 40, centred on 50, 20) can slide to the sheet's edges
  assert.equal(left.x, -150 + 50 - 50); assert.equal(right.x, 250 - 50 - 50);
  assert.equal(left.z, -100 + 20 - 20); assert.equal(right.z, 140 - 20 - 20);
  // without an extent the old limits stand
  assert.equal(clampPan({ ...bounds, extent: null }, 1, { x: 1e9, z: 0 }).x, 3);
});
