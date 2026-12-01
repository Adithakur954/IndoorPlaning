// Milestone 3: quality profiles, prediction areas and receiver masks.
import test from "node:test";
import assert from "node:assert/strict";
import { QUALITY_PROFILES, matchProfile, profileSettings, runSizeEstimate } from "../src/infra/prediction/profiles.js";
import { DEFAULT_AREA, areaFloorIds, areaMask, buildAreas, describeAreas, regionMode } from "../src/infra/prediction/areas.js";
import { LEGACY_CAPABILITIES } from "../src/infra/prediction/capabilities.js";
import { wifiContractRequest } from "../src/infra/prediction/adapters.js";
import { cellPlan } from "./fixtures/predictionPlans.js";

test("profiles: the four presets, matching settings, clamping reported", () => {
  assert.deepEqual(QUALITY_PROFILES.map((p) => p.id), ["quick", "standard", "detailed", "highPrecision"]);
  assert.equal(matchProfile({ resolutionM: 1, maxDepth: 5, samplesPerTx: 1e6 }), "standard");
  assert.equal(matchProfile({ resolutionM: 1, maxDepth: 6, samplesPerTx: 1e6 }), "custom");
  const ok = profileSettings("highPrecision", LEGACY_CAPABILITIES);
  assert.deepEqual(ok.patch, { resolutionM: 0.25, maxDepth: 12, samplesPerTx: 10_000_000 });
  assert.deepEqual(ok.clamped, []);
  const small = { limits: { resolutionM: [0.5, 10], maxDepth: [0, 6], samplesPerTx: [1e4, 2e6] } };
  const c = profileSettings("highPrecision", small);
  assert.deepEqual(c.patch, { resolutionM: 0.5, maxDepth: 6, samplesPerTx: 2e6 });
  assert.equal(c.clamped.length, 3);
  assert.deepEqual(runSizeEstimate({ cells: 1000, transmitters: 4, samplesPerTx: 1e6, maxDepth: 5 }), {
    cells: 1000, transmitters: 4, raySamples: 4e6, rayInteractions: 2e7, gridMemoryMb: 0,
  });
});

test("areas: whole floors by default (building outline, else rooms), rooms excluded on purpose", () => {
  const plan = cellPlan();
  const areas = buildAreas(plan, DEFAULT_AREA, null);
  assert.deepEqual(areas.map((a) => a.floorId), ["f0", "f1"]);
  const f1 = areas.find((a) => a.floorId === "f1");
  assert.equal(f1.source, "floor");
  assert.deepEqual(f1.exclude.map((p) => p.id), ["r2"], "a room set to 'excluded' is always excluded");
  const withExclusion = buildAreas(plan, { ...DEFAULT_AREA, excludeRoomIds: ["r1"] }, ["f1"]);
  assert.deepEqual(withExclusion[0].exclude.map((p) => p.id).sort(), ["r1", "r2"]);
});

test("areas: selected rooms, drawn regions and exclusions; floor scope", () => {
  const plan = cellPlan();
  const cfg = {
    ...DEFAULT_AREA,
    rooms: ["r0"],
    polygons: [{ id: "d1", floorId: "f1", points: [{ x: 0, z: 0 }, { x: 5, z: 0 }, { x: 5, z: 5 }] }],
    excludePolygons: [{ id: "x1", floorId: "f0", points: [{ x: 1, z: 1 }, { x: 2, z: 1 }, { x: 2, z: 2 }, { x: 1, z: 2 }] }],
  };
  const [f0, f1] = buildAreas(plan, cfg, null);
  assert.deepEqual(f0.include.map((p) => p.id), ["r0"]);
  assert.deepEqual(f0.exclude.map((p) => p.id), ["x1"]);
  assert.equal(f1.source, "drawn");
  assert.deepEqual(f1.include.map((p) => p.id), ["d1"]);
  assert.equal(areaFloorIds(plan, { ...DEFAULT_AREA, scope: "all" }, "f0"), null);
  assert.deepEqual(areaFloorIds(plan, { ...DEFAULT_AREA, scope: "current" }, "f1"), ["f1"]);
  assert.deepEqual(areaFloorIds(plan, { ...DEFAULT_AREA, scope: "selected", floorIds: ["f1", "gone"] }, "f0"), ["f1"]);
  assert.match(describeAreas(plan, cfg, "f0"), /2 floor\(s\) · 1 selected room\(s\) · 1 drawn region\(s\)/);
  // the request carries the chosen areas; the Wi-Fi run is limited to the chosen floors
  const req = wifiContractRequest(plan, { resolutionM: 1, maxDepth: 5, samplesPerTx: 1e6 }, { floorIds: ["f0"], requestId: "w", areas: buildAreas(plan, cfg, ["f0"]) });
  assert.deepEqual(req.receivers.areas[0].include.map((p) => p.id), ["r0"]);
  assert.equal(req.scene.floorScope, "selected");
});

test("receiver mask: 1 in the area, 0 outside, 2 excluded; room holes are outside", () => {
  const grid = { nx: 4, nz: 2, xCentersM: [0.5, 1.5, 2.5, 3.5], zCentersM: [0.5, 1.5] };
  const area = {
    floorId: "f",
    include: [{ outer: [{ x: 0, z: 0 }, { x: 3, z: 0 }, { x: 3, z: 2 }, { x: 0, z: 2 }], holes: [[{ x: 2, z: 1 }, { x: 3, z: 1 }, { x: 3, z: 2 }, { x: 2, z: 2 }]] }],
    exclude: [{ outer: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }, { x: 0, z: 1 }] }],
  };
  assert.deepEqual([...areaMask(grid, area)], [2, 1, 1, 0, 1, 1, 0, 0]);
  assert.deepEqual([...areaMask(grid, null)], [0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(regionMode(LEGACY_CAPABILITIES), "masked", "current workers simulate the floor, areas are applied when read");
});
