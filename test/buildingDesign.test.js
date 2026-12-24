import test from "node:test";
import assert from "node:assert/strict";
import { designFloors, designRequirements, readRequirements, shaftLinks } from "../src/infra/cellular/autoDesign.js";
import { installationAudit } from "../src/infra/cellular/designAudit.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { cellularAntennas, cellularOf } from "../src/infra/cellular/model.js";
import { rfReadiness } from "../src/infra/cellular/physicalPorts.js";
import { primaryChannel, riserPortId, isRiser } from "../src/infra/cellular/physicalShafts.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";
import { initialPlan } from "../src/models/plan.js";
import { c18, connect, ep } from "./helpers/rfPlans.js";

// Floors of offices along a corridor, concrete; one band (1800 MHz), BTS 43 dBm.
function building(levels) {
  const floors = levels.map((name, i) => ({ id: `L${i + 1}`, name, elevation: i * 3.5 }));
  const rooms = floors.flatMap((f) => [
    { id: `${f.id}-a`, floorId: f.id, name: "Office A", shape: "rectangle", x: 0, z: 0, width: 20, depth: 12, height: 3, material: "concrete" },
    { id: `${f.id}-b`, floorId: f.id, name: "Office B", shape: "rectangle", x: 20, z: 0, width: 20, depth: 12, height: 3, material: "concrete" },
    { id: `${f.id}-c`, floorId: f.id, name: "Corridor", shape: "rectangle", x: 0, z: 12, width: 40, depth: 3, height: 3, material: "concrete" },
  ]);
  let plan = { ...initialPlan(), projectType: "cellular", floors, rooms, sources: [], cellular: { carriers: [c18], cables: [], sectors: [{ id: "sector-1", name: "Sector 1" }], settings: {} } };
  plan = { ...plan, sources: [{ ...newDasPart(plan, "source", "L1", { x: 2, z: 13.5 }, "bts"), name: "BTS1", powerDbm: { c18: 43 } }] };
  return plan;
}
const add = (plan, part) => ({ ...plan, sources: [...plan.sources, part] });
const riser = (plan, id, floorId, x, z, channels = 1) => {
  const part = { ...newDasPart(plan, "riser", floorId, { x, z }, id), name: id.toUpperCase() };
  if (channels > 1) part.riserChannels = [{ ...primaryChannel(id), name: "Feeder 1" }, ...Array.from({ length: channels - 1 }, (_, i) => ({ id: `${id}-ch${i + 2}`, sequence: i + 2, name: `Feeder ${i + 2}`, enabled: true }))];
  return add(plan, part);
};
const values = (plan, patch = {}) => {
  const { values: v, problem } = readRequirements({ ...designRequirements(plan), rsrpDbm: -85, start: "add", ...patch });
  assert.equal(problem, undefined);
  return v;
};
const floorOf = (plan, id) => plan.sources.find((s) => s.id === id)?.floorId;
// no cable may change floor except riser to riser
function noCableOutsideShaft(plan) {
  for (const c of cellularOf(plan).cables) {
    const a = plan.sources.find((s) => s.id === c.from), b = plan.sources.find((s) => s.id === c.to);
    if (a.floorId !== b.floorId) assert.ok(isRiser(a) && isRiser(b), `${a.name} → ${b.name} changes floor outside the shaft`);
  }
}

test("a floor hanging from an unfed feeder is fed through its own riser, not by a cable between floors", async () => {
  await rfReady;
  // like a real project: R1 has two feeders, Feeder 2 goes up to R2, its input is empty
  let plan = building(["Level 1", "Level 2"]);
  plan = riser(plan, "r1", "L1", 6, 13.5, 2);
  plan = riser(plan, "r2", "L2", 6, 13.5);
  plan = connect(plan, ep("bts", "out1"), ep("r1", "in"), "k1");
  plan = connect(plan, ep("r1", riserPortId({ id: "r1-ch2" }, "out")), ep("r2", "in"), "k2");
  const links = shaftLinks(plan, "L2");
  assert.equal(links.length, 1);
  assert.equal(links[0].entry.id, "r1");

  const b = await designFloors(plan, ["L1", "L2"], { values: values(plan) });
  assert.equal(b.problem, undefined, b.problem);
  for (const f of b.floors) assert.ok(f.met, `${f.name}: ${f.problem || "not met"}`);
  noCableOutsideShaft(b.plan);
  // Level 2 is fed from R2 (its riser), and R1 Feeder 2 now has an input
  assert.match(b.floors.find((f) => f.floorId === "L2").feed, /R2/);
  const ch2In = riserPortId({ id: "r1-ch2" }, "in");
  assert.ok(cellularOf(b.plan).cables.some((c) => c.to === "r1" && c.toPort === ch2In));
  // a backbone splitter at the shaft, not beside the BTS
  const backbone = b.plan.sources.filter((s) => s.backbone);
  for (const s of backbone) assert.ok(Math.hypot(s.x - 6, s.z - 13.5) <= 2.5, `${s.name} is beside the riser`);
  assert.equal(rfReadiness(b.plan).ready, true);
  assert.ok(b.network.verified, b.network.problems.join(" "));
  assert.ok(b.audit.ok, b.audit.problems.join(" "));
});

test("two shafts: the second shaft is fed on the floor the first one reaches", async () => {
  await rfReady;
  // shaft A: Level 1 -> Level 2; shaft B: Level 2 -> Level 3 and Level 4 (two feeders, inputs empty)
  let plan = building(["Level 1", "Level 2", "Level 3", "Level 4"]);
  plan = riser(plan, "ra1", "L1", 6, 13.5);
  plan = riser(plan, "ra2", "L2", 6, 13.5);
  plan = riser(plan, "rb2", "L2", 34, 13.5, 2);
  plan = riser(plan, "rb3", "L3", 34, 13.5);
  plan = riser(plan, "rb4", "L4", 34, 13.5);
  plan = connect(plan, ep("bts", "out1"), ep("ra1", "in"), "k1");
  plan = connect(plan, ep("ra1", "out"), ep("ra2", "in"), "k2");
  plan = connect(plan, ep("rb2", "out"), ep("rb3", "in"), "k3");
  plan = connect(plan, ep("rb2", riserPortId({ id: "rb2-ch2" }, "out")), ep("rb4", "in"), "k4");
  const b = await designFloors(plan, ["L1", "L2", "L3", "L4"], { values: values(plan) });
  assert.equal(b.problem, undefined, b.problem);
  noCableOutsideShaft(b.plan);
  for (const f of b.floors) assert.ok(f.met, `${f.name}: ${f.problem || "not met"} (${f.feed})`);
  // shaft B's feeders are fed on Level 2, from shaft A's floor output
  const ins = cellularOf(b.plan).cables.filter((c) => c.to === "rb2");
  assert.equal(ins.length, 2);
  for (const c of ins) assert.equal(floorOf(b.plan, c.from), "L2");
  assert.match(b.floors.find((f) => f.floorId === "L3").feed, /RB3/);
  assert.match(b.floors.find((f) => f.floorId === "L4").feed, /RB4/);
  assert.equal(rfReadiness(b.plan).ready, true);
  assert.ok(b.audit.ok, b.audit.problems.join(" "));
});

test("a floor no riser reaches says so; no cable is run between floors outside a shaft", async () => {
  await rfReady;
  const plan = building(["Level 1", "Level 2"]); // no riser at all
  const b = await designFloors(plan, ["L1", "L2"], { values: values(plan) });
  assert.equal(b.problem, undefined, b.problem);
  const l2 = b.floors.find((f) => f.floorId === "L2");
  assert.ok(!l2.met);
  assert.match(l2.problem, /riser|shaft/i);
  assert.equal(cellularAntennas(b.plan, "L2").length, 0, "nothing is added to a floor that cannot be fed");
  noCableOutsideShaft(b.plan);
  assert.ok(b.floors.find((f) => f.floorId === "L1").met);
});

test("the whole-building start: rebuild every floor's cabling keeps the antennas", async () => {
  await rfReady;
  let plan = building(["Level 1", "Level 2"]);
  plan = riser(plan, "r1", "L1", 6, 13.5, 2);
  plan = riser(plan, "r2", "L2", 6, 13.5);
  plan = connect(plan, ep("bts", "out1"), ep("r1", "in"), "k1");
  plan = connect(plan, ep("r1", riserPortId({ id: "r1-ch2" }, "out")), ep("r2", "in"), "k2");
  // a target that needs several antennas per floor, so there is floor cabling to rebuild
  const first = await designFloors(plan, ["L1", "L2"], { values: values(plan, { rsrpDbm: -70 }) });
  assert.ok(first.floors.every((f) => f.antennas >= 2), first.floors.map((f) => `${f.name} ${f.antennas}`).join(", "));
  const ants = (p) => p.sources.filter((s) => s.kind === "cellular").map((s) => `${s.id}@${s.x},${s.z}`).sort();
  const again = await designFloors(first.plan, ["L1", "L2"], { values: values(first.plan, { rsrpDbm: -70 }), start: "rebuild" });
  assert.equal(again.problem, undefined, again.problem);
  assert.deepEqual(ants(again.plan), ants(first.plan));
  for (const f of again.floors) {
    assert.equal(f.start, "rebuild");
    assert.ok(f.met, `${f.name}: ${f.problem}`);
  }
  noCableOutsideShaft(again.plan);
  assert.ok(installationAudit(again.plan).counts.crossFloor === 0);
});

test("a floor fed by a cable outside the shaft is re-cabled through its riser; the leftover backbone splitter goes", async () => {
  await rfReady;
  // like a plan from an older design: BTS -> SP (backbone) -> riser R1 -> R2, but SP also feeds a Level 2 splitter directly
  let plan = building(["Level 1", "Level 2"]);
  plan = riser(plan, "r1", "L1", 6, 13.5);
  plan = riser(plan, "r2", "L2", 6, 13.5);
  plan = add(plan, { ...newDasPart(plan, "splitter", "L1", { x: 4, z: 13.5 }, "sp", { partId: "s2" }), name: "SP7", backbone: true });
  plan = add(plan, { ...newDasPart(plan, "splitter", "L2", { x: 10, z: 13.5 }, "sp2", { partId: "s2" }), name: "SP8" });
  plan = add(plan, { id: "a1", floorId: "L2", kind: "cellular", name: "A1", x: 10, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1" });
  plan = add(plan, { id: "a2", floorId: "L2", kind: "cellular", name: "A2", x: 30, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "sector-1" });
  plan = connect(plan, ep("bts", "out1"), ep("sp", "in"), "k1");
  plan = connect(plan, ep("sp", "out1"), ep("r1", "in"), "k2");
  plan = connect(plan, ep("r1", "out"), ep("r2", "in"), "k3");
  plan = connect(plan, ep("sp", "out2"), ep("sp2", "in"), "k4");
  plan = connect(plan, ep("sp2", "out1"), ep("a1", "ant"), "k5");
  plan = connect(plan, ep("sp2", "out2"), ep("a2", "ant"), "k6");

  const b = await designFloors(plan, ["L1", "L2"], { values: values(plan) });
  assert.equal(b.problem, undefined, b.problem);
  noCableOutsideShaft(b.plan);
  assert.match(b.floors.find((f) => f.floorId === "L2").feed, /R2/);
  assert.ok(["rebuild", "new"].includes(b.floors.find((f) => f.floorId === "L2").start));
  assert.ok(!b.plan.sources.some((s) => s.id === "sp"), "the backbone splitter with one used output is taken out");
  assert.ok(cellularOf(b.plan).cables.some((c) => c.from === "bts" && c.to === "r1"), "BTS feeds the riser directly");
  assert.ok(b.network.verified, b.network.problems.join(" "));
  assert.ok(b.audit.ok, b.audit.problems.join(" "));
});
