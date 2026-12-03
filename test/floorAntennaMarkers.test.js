import test from "node:test";
import assert from "node:assert/strict";
import { floorAntennaMarkers } from "../src/infra/cellular/floorAntennaMarkers.js";

test("coincident antenna and coupler markers are independently selectable without moving the antenna in the plan", () => {
  const coupler = { id: "cp", kind: "das", x: 10, z: 10 };
  const antenna = { id: "a", kind: "cellular", x: 10, z: 10 };
  const nearby = { id: "b", kind: "cellular", x: 10, z: 10 };
  const other = { id: "c", kind: "cellular", x: 20, z: 20 };
  const radius = 0.4;
  const markers = floorAntennaMarkers([antenna, nearby, other, coupler], radius);
  const a = markers.get("a");
  const b = markers.get("b");
  const distance = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);
  assert.ok(distance(a, coupler) > radius * 2);
  assert.ok(distance(b, coupler) > radius * 2);
  assert.ok(distance(a, b) > radius * 2);
  assert.deepEqual(antenna, { id: "a", kind: "cellular", x: 10, z: 10 });
  assert.equal(markers.get("c"), other);
});
