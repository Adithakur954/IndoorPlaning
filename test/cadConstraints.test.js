import assert from "node:assert/strict";
import test from "node:test";
import { applyWallConstraints, createWallConstraint } from "../src/utils/cadConstraints.js";

const wall = (id, x1, z1, x2, z2) => ({ id, floorId: "f1", x1, z1, x2, z2 });
const makeId = (() => { let i = 0; return () => `c${++i}`; })();
const angle = (w) => Math.atan2(w.z2 - w.z1, w.x2 - w.x1);
const near = (a, b) => Math.abs(a - b) < 1e-8;

test("parallel and perpendicular wall constraints persist and follow their reference", () => {
  const plan = { interiorWalls: [wall("ref", 0, 0, 4, 0), wall("target", 0, 2, 0, 5)] };
  const parallel = createWallConstraint(plan, "parallel", "target", "ref", makeId);
  assert.equal(parallel.plan.constraints[0].type, "parallel");
  assert.ok(near(angle(parallel.plan.interiorWalls[1]), 0));
  const moved = { ...parallel.plan, interiorWalls: [wall("ref", 0, 0, 0, 4), parallel.plan.interiorWalls[1]] };
  const updated = applyWallConstraints(moved, "ref");
  assert.ok(near(angle(updated.interiorWalls[1]), Math.PI / 2));

  const perpendicular = createWallConstraint(plan, "perpendicular", "target", "ref", makeId);
  assert.ok(near(Math.abs(angle(perpendicular.plan.interiorWalls[1])), Math.PI / 2));
});

test("dimensional constraint keeps the wall length during endpoint edits", () => {
  const plan = { interiorWalls: [wall("w", 0, 0, 4, 0)] };
  const constrained = createWallConstraint(plan, "dimension", "w", null, makeId).plan;
  const dragged = { ...constrained, interiorWalls: [wall("w", 0, 0, 3, 4)] };
  const projected = applyWallConstraints(dragged, "w");
  assert.ok(near(Math.hypot(projected.interiorWalls[0].x2, projected.interiorWalls[0].z2), 4));
  assert.equal(projected.constraints[0].lengthM, 4);
});
