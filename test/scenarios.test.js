import test from "node:test";
import assert from "node:assert/strict";
import { clearDasDesign, liveScenario, makeLive, networkOf, saveScenario, scenarioChanges, scenarioJobIds, scenariosOf, deleteScenario, updateScenario } from "../src/infra/cellular/scenarios.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";
import { initialPlan } from "../src/models/plan.js";
import { antenna, c18, connect, ep } from "./helpers/rfPlans.js";

// one floor: BTS -> 2-way splitter -> two antennas
function network() {
  let plan = { ...initialPlan(), projectType: "cellular", floors: [{ id: "L1", name: "Level 1", elevation: 0 }],
    rooms: [{ id: "r", floorId: "L1", name: "Office", shape: "rectangle", x: 0, z: 0, width: 30, depth: 12, height: 3, material: "concrete" }],
    sources: [], cellular: { carriers: [c18], cables: [], sectors: [{ id: "sector-1", name: "Sector 1" }], settings: {} } };
  plan = { ...plan, sources: [{ ...newDasPart(plan, "source", "L1", { x: 1, z: 6 }, "bts"), name: "BTS1", powerDbm: { c18: 40 } }] };
  plan = { ...plan, sources: [...plan.sources, { ...newDasPart(plan, "splitter", "L1", { x: 15, z: 6 }, "sp", { partId: "s2" }), name: "SP1" }, antenna("a1", "L1", 8, 6), antenna("a2", "L1", 22, 6)] };
  plan = connect(plan, ep("bts", "out1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("a1", "ant"), "k2");
  plan = connect(plan, ep("sp", "out2"), ep("a2", "ant"), "k3");
  return plan;
}
let n = 0;
const ids = () => `s${++n}`;

test("stages of a design are saved, compared and made live again; nothing is lost", async () => {
  await rfReady;
  let plan = network();
  // 1. the optimised design
  ({ plan } = saveScenario(plan, { name: "Optimised", kind: "optimised", makeId: ids, savedAt: "2026-12-24T10:00:00Z" }));
  assert.equal(liveScenario(plan).name, "Optimised");
  const opt = scenariosOf(plan)[0];
  assert.equal(opt.figures.antennas, 2);
  assert.equal(opt.figures.parts, 1);
  assert.ok(Number.isFinite(opt.figures.minEirpDbm));
  // saving the same network again does not make a second scenario
  assert.equal(saveScenario(plan, { name: "again", makeId: ids }).existing, true);

  // 2. as built: the client moved A2 and the splitter became a 3-way
  plan = { ...plan, sources: plan.sources.map((s) => (s.id === "a2" ? { ...s, x: 25 } : s.id === "sp" ? { ...s, partId: "s3" } : s)) };
  assert.equal(liveScenario(plan), null, "the live design has unsaved changes");
  ({ plan } = saveScenario(plan, { name: "As built", kind: "asBuilt", makeId: ids }));
  const built = liveScenario(plan);
  const changes = scenarioChanges(plan, opt, built).map((c) => c.text);
  assert.ok(changes.some((t) => /A2.*moved 3(\.0)? m/.test(t)), changes.join(" | "));
  assert.ok(changes.some((t) => /SP1.*→/.test(t)), changes.join(" | "));

  // 3. make the optimised design live again: the network comes back exactly
  const back = makeLive(plan, opt.id);
  assert.equal(back.problem, undefined);
  assert.deepEqual(networkOf(back.plan), opt.network);
  assert.equal(liveScenario(back.plan).id, opt.id);
  assert.equal(scenariosOf(back.plan).length, 2, "both stages stay saved");

  // unsaved changes are saved before switching
  const edited = { ...back.plan, sources: back.plan.sources.map((s) => (s.id === "a1" ? { ...s, x: 9 } : s)) };
  const switched = makeLive(edited, built.id, { makeId: ids, savedAt: "2026-12-24T11:00:00Z" });
  assert.equal(scenariosOf(switched.plan).length, 3);
  assert.match(switched.kept.name, /Unsaved changes/);

  // rename, delete
  const renamed = updateScenario(switched.plan, built.id, { name: "As built (site visit 1)" });
  assert.equal(scenariosOf(renamed).find((s) => s.id === built.id).name, "As built (site visit 1)");
  const fewer = deleteScenario(renamed, opt.id);
  assert.equal(scenariosOf(fewer).length, 2);
  assert.ok(networkOf(fewer).sources.length > 0, "deleting a scenario never touches the live design");
});

test("a scenario keeps the prediction made for its network, so its maps are not deleted", async () => {
  await rfReady;
  let plan = network();
  // a prediction whose stamp does not match the network is not taken
  plan = { ...plan, savedResults: { cellular: { runs: { c18: { jobId: "job-old", stamp: "other", finishedAt: "x" } } } } };
  ({ plan } = saveScenario(plan, { name: "A", makeId: ids }));
  assert.deepEqual(scenarioJobIds(plan), []);
  assert.equal(scenariosOf(plan)[0].figures.predicted, false);
});

test("a prediction made for exactly this network is linked to the scenario, with its coverage", async () => {
  await rfReady;
  const { cellularStamp } = await import("../src/utils/savedResults.js");
  const { dasDesignInput } = await import("../src/infra/cellular/designInput.js");
  const { cellularRunProblems } = await import("../src/infra/cellular/rfSignals.js");
  let plan = network();
  const stamp = cellularStamp(plan, cellularRunProblems(plan, "c18").length ? null : dasDesignInput(plan, "c18", null));
  plan = { ...plan, savedResults: { cellular: { runs: { c18: { jobId: "job-1", stamp, finishedAt: "2026-12-24T09:00:00Z" } } } },
    predictionHistory: [{ id: "job-1", network: "cellular", jobId: "job-1", carrierId: "c18", floors: [{ floorId: "L1", weakFraction: 0.04 }] }] };
  ({ plan } = saveScenario(plan, { name: "Predicted", makeId: ids }));
  const s = scenariosOf(plan).at(-1);
  assert.deepEqual(scenarioJobIds(plan), ["job-1"]);
  assert.equal(s.figures.floors[0].coverage.c18, 96);
  // after a change the old prediction no longer belongs to the live network
  const moved = { ...plan, sources: plan.sources.map((x) => (x.id === "a1" ? { ...x, x: 5 } : x)) };
  assert.equal(saveScenario(moved, { name: "Moved", makeId: ids }).scenario.figures.predicted, false);
});

test("removing the DAS design keeps the BTS and what feeds other floors, and saves the design first", async () => {
  await rfReady;
  let plan = network();
  plan = { ...plan, sources: plan.sources.map((s) => (s.id === "sp" ? { ...s, locked: false } : s)) };
  const r = clearDasDesign(plan, ["L1"], { makeId: ids, savedAt: "2026-12-24T12:00:00Z" });
  const left = r.plan.sources.filter((s) => ["cellular", "das"].includes(s.kind)).map((s) => s.id);
  assert.deepEqual(left, ["bts"], "antennas, splitter and their cables are gone; the BTS stays");
  assert.equal(r.plan.cellular.cables.length, 0);
  assert.equal(r.scenario.name, "Before removing the DAS design");
  // brought back exactly
  const back = makeLive(r.plan, r.scenario.id).plan;
  assert.deepEqual(networkOf(back), networkOf(plan));
  // nothing to remove: the plan is unchanged and nothing is saved
  const again = clearDasDesign(r.plan, ["L1"]);
  assert.equal(again.plan, r.plan);
  assert.equal(again.removed.length, 0);
});
