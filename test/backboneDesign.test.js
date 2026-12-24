import test from "node:test";
import assert from "node:assert/strict";
import { designFloors, designRequirements, readRequirements, upstreamDiagnosis } from "../src/infra/cellular/autoDesign.js";
import { installationAudit } from "../src/infra/cellular/designAudit.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { cellularOf } from "../src/infra/cellular/model.js";
import { isRiser } from "../src/infra/cellular/physicalShafts.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";
import { initialPlan } from "../src/models/plan.js";
import { c18, connect, ep } from "./helpers/rfPlans.js";

// Two floors of concrete offices; BTS on Level 1. A 20 dB coupler at the shaft
// sends almost everything to Level 1 (through) and very little up to Level 2 (tap).
function starvedBuilding(btsDbm = 33) {
  const floors = [{ id: "L1", name: "Level 1", elevation: 0 }, { id: "L2", name: "Level 2", elevation: 3.5 }];
  const rooms = floors.flatMap((f) => [
    { id: `${f.id}-a`, floorId: f.id, name: "Office A", shape: "rectangle", x: 0, z: 0, width: 20, depth: 12, height: 3, material: "concrete" },
    { id: `${f.id}-b`, floorId: f.id, name: "Office B", shape: "rectangle", x: 20, z: 0, width: 20, depth: 12, height: 3, material: "concrete" },
    { id: `${f.id}-c`, floorId: f.id, name: "Corridor", shape: "rectangle", x: 0, z: 12, width: 40, depth: 3, height: 3, material: "concrete" },
  ]);
  let plan = { ...initialPlan(), projectType: "cellular", floors, rooms, sources: [], cellular: { carriers: [c18], cables: [], sectors: [{ id: "sector-1", name: "Sector 1" }], settings: {} } };
  const add = (p, part) => ({ ...p, sources: [...p.sources, part] });
  plan = add(plan, { ...newDasPart(plan, "source", "L1", { x: 2, z: 13.5 }, "bts"), name: "BTS1", powerDbm: { c18: btsDbm } });
  plan = add(plan, { ...newDasPart(plan, "coupler", "L1", { x: 6, z: 13.5 }, "cpb", { partId: "c20" }), name: "CPB" });
  plan = add(plan, { ...newDasPart(plan, "riser", "L1", { x: 8, z: 13.5 }, "r1"), name: "R1" });
  plan = add(plan, { ...newDasPart(plan, "riser", "L2", { x: 8, z: 13.5 }, "r2"), name: "R2" });
  plan = connect(plan, ep("bts", "out1"), ep("cpb", "in"), "k1");
  plan = connect(plan, ep("cpb", "tap"), ep("r1", "in"), "k2");
  plan = connect(plan, ep("r1", "out"), ep("r2", "in"), "k3");
  return plan;
}
const values = (plan, patch = {}) => {
  const { values: v, problem } = readRequirements({ ...designRequirements(plan), rsrpDbm: -80, start: "new", ...patch });
  assert.equal(problem, undefined);
  return v;
};

test("a floor short of power gets it from the backbone: designed for what it needs, the coupler before it re-tuned", async () => {
  await rfReady;
  const plan = starvedBuilding();
  const v = values(plan);
  // Level 2 alone, as it is fed now: short of power
  const alone = await designFloors(plan, ["L2"], { values: v, start: "new" });
  const l2alone = alone.floors.find((f) => f.floorId === "L2");
  assert.equal(l2alone.met, false, "with the 20 dB tap Level 2 cannot be covered");

  const b = await designFloors(plan, ["L1", "L2"], { values: v, start: "new" });
  assert.equal(b.problem, undefined, b.problem);
  for (const f of b.floors) assert.ok(f.met, `${f.name}: ${f.note || f.problem || "not met"} (${f.coveragePct} %, ${f.minEirpDbm} dBm)`);
  // the backbone coupler is no longer the 20 dB one, and every antenna keeps the minimum EIRP
  assert.notEqual(b.plan.sources.find((s) => s.id === "cpb").partId, "c20");
  for (const row of eirpRows(b.plan).rows) assert.ok(row.eirpDbm >= v.minEirpDbm - 0.05, `${row.name}: ${row.eirpDbm}`);
  assert.ok(b.network.verified, b.network.problems.join(" "));
  // signal changes floor only in the shaft, installation rules met
  const by = new Map(b.plan.sources.map((s) => [s.id, s]));
  for (const c of cellularOf(b.plan).cables) {
    const x = by.get(c.from), y = by.get(c.to);
    if (x.floorId !== y.floorId) assert.ok(isRiser(x) && isRiser(y), `${x.name} → ${y.name}`);
  }
  assert.ok(b.audit.ok, b.audit.problems.join(" "));
});

test("when the whole building has too little power, the floor says how much it lacks and where the loss is", async () => {
  await rfReady;
  const plan = starvedBuilding(14);
  const v = values(plan);
  const b = await designFloors(plan, ["L1", "L2"], { values: v, start: "new" });
  const short = b.floors.filter((f) => !f.met);
  assert.ok(short.length, "a 14 dBm BTS cannot cover two concrete floors");
  for (const f of short) assert.ok(f.note || f.problem, `${f.name} says why`);
  // the diagnosis names the dB missing and the biggest loss on the way
  const text = upstreamDiagnosis(plan, { floorId: "L2", feedId: "r2", feedPort: "out" }, v, 6);
  assert.match(text, /Needs about 6\.0 dB more/);
  assert.match(text, /CPB/);
});

test("the splitter and coupler spacing is the user's setting", async () => {
  await rfReady;
  const plan = starvedBuilding(43);
  const tight = values(plan, { partSpacingM: 0 });
  const b = await designFloors(plan, ["L1"], { values: tight, start: "new" });
  assert.equal(b.problem, undefined, b.problem);
  assert.equal(installationAudit(b.plan, ["L1"], { partApartM: 0 }).counts.crowded, 0);
  assert.equal(readRequirements({ ...designRequirements(plan), partSpacingM: -1 }).problem != null, true, "a negative distance is refused");
  assert.equal(designRequirements(plan).partSpacingM, 3, "3 m unless the user types another");
});
