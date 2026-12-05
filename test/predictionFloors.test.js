// "Floors to predict": a cellular prediction can cover chosen floors only. The run
// (the DAS design input), the preview request and the checks before the run all
// follow the project's choice, so a fault on a floor not chosen does not block it.
import test from "node:test";
import assert from "node:assert/strict";
import { initialPlan } from "../src/models/plan.js";
import { newCable, newDasPart } from "../src/infra/cellular/das.js";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { dasDesignInput } from "../src/infra/cellular/designInput.js";
import { predictionFloorIds } from "../src/infra/cellular/model.js";
import { BAND_PRESETS, presetCarrierFields } from "../src/infra/cellular/bands.js";
import { cellularContractRequest } from "../src/infra/prediction/adapters.js";
import { preflight } from "../src/infra/prediction/preflight.js";
import { LEGACY_CAPABILITIES } from "../src/infra/prediction/capabilities.js";

const band = { id: "b3500", ...presetCarrierFields(BAND_PRESETS.find((p) => p.mhz === 3500) || BAND_PRESETS[0]) };
function plan(predictionFloorIds) {
  let p = {
    ...initialPlan(),
    projectType: "cellular",
    floors: [{ id: "f1", name: "Level 1", elevation: 0 }, { id: "f2", name: "Level2", elevation: 3.2 }, { id: "f3", name: "Level 3", elevation: 6.4 }],
    rooms: [
      { id: "r1", floorId: "f1", name: "Hall", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 },
      { id: "r1b", floorId: "f1", name: "Hall copy", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 }, // a fault on Level 1
      { id: "r2", floorId: "f2", name: "Office", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 },
    ],
    sources: [{ id: "a1", floorId: "f2", kind: "cellular", name: "A1", x: 10, z: 5, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1", inputPowerDbm: 15 }],
    cellular: { carriers: [band], ...(predictionFloorIds !== undefined && { settings: { predictionFloorIds } }) },
  };
  p = { ...p, sources: [...p.sources, { ...newDasPart(p, "source", "f2", { x: 1, z: 1 }, "src"), powerDbm: { b3500: 30 } }] };
  return { ...p, cellular: { ...p.cellular, cables: [newCable(p, "src", "a1", "c1")] } };
}
const checks = (p) => {
  const built = buildCellularRequest(p, "b3500");
  return preflight({ plan: p, request: cellularContractRequest(p, built.request, { requestId: "t" }), caps: LEGACY_CAPABILITIES, notes: [] });
};

test("the chosen floors: only existing ones, null for none or for every floor", () => {
  assert.equal(predictionFloorIds(plan()), null);
  assert.equal(predictionFloorIds(plan(null)), null);
  assert.deepEqual(predictionFloorIds(plan(["f2"])), ["f2"]);
  assert.deepEqual(predictionFloorIds(plan(["gone", "f3", "f2"])), ["f2", "f3"], "plan order, deleted floors dropped");
  assert.equal(predictionFloorIds(plan(["f1", "f2", "f3"])), null, "every floor is all floors");
  assert.equal(predictionFloorIds(plan(["gone"])), null);
});

test("the run and the preview request cover the chosen floors only", () => {
  assert.deepEqual(dasDesignInput(plan(["f2"]), "b3500", null).profile.settings.floorIds, ["f2"]);
  assert.equal(dasDesignInput(plan(), "b3500", null).profile.settings.floorIds, null);
  assert.deepEqual(dasDesignInput(plan(["f2"]), "b3500", "f3").profile.settings.floorIds, ["f3"], "a single-floor design keeps its floor");
  assert.deepEqual(buildCellularRequest(plan(["f2"]), "b3500").request.settings.floorIds, ["f2"]);
  assert.deepEqual(buildCellularRequest(plan(["f2"]), "b3500", { floorIds: null }).request.settings.floorIds, null);
});

test("a geometry fault on a floor not chosen does not block the run", () => {
  const all = checks(plan());
  assert.ok(all.findings.some((f) => f.code === "geometry" && /Level 1/.test(f.message)), "the Level 1 fault is found on all floors");
  const only2 = checks(plan(["f2"]));
  assert.equal(only2.findings.some((f) => /Level 1|Level 3/.test(f.message)), false);
  assert.equal(only2.blocking, false, only2.findings.filter((f) => f.severity === "error").map((f) => f.message).join(" / "));
});
