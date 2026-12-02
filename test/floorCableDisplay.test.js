import test from "node:test";
import assert from "node:assert/strict";
import { floorCableDisplay } from "../src/infra/cellular/floorCableDisplay.js";

test("overlapping return runs separate visually while retaining their cable endpoints and lengths", () => {
  const shaft = { x: 0, z: 0 };
  const coupler = { x: 0.2, z: 4.4 };
  const route = [coupler, shaft];
  const outgoing = { id: "ground-feed", otherFloor: true, runs: [route], route, lengthM: 9.14 };
  const local = { id: "local", otherFloor: false, runs: [[shaft, { x: 0.17, z: 3.7 }, coupler]], lengthM: 4.41 };
  const crossing = { id: "cross", otherFloor: false, runs: [[{ x: -2, z: 2 }, { x: 2, z: 2 }]] };
  const [feed, sameFloor, cross] = floorCableDisplay([outgoing, local, crossing], 0.5);
  assert.deepEqual(sameFloor.runs, local.runs);
  assert.deepEqual(cross.runs, crossing.runs);
  assert.equal(feed.runs[0].length, 4);
  assert.equal(feed.runs[0][0], coupler);
  assert.equal(feed.runs[0].at(-1), shaft);
  assert.equal(feed.route, route);
  assert.equal(feed.lengthM, 9.14);
  assert.ok(Math.abs(feed.anchor.x - 0.1) > 0.49);
});
