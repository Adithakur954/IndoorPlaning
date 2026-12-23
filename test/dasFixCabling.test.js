import test from "node:test";
import assert from "node:assert/strict";
import { autoDesign, designBase, designRequirements, readRequirements, throughShafts } from "../src/infra/cellular/autoDesign.js";
import { diagnoseFloor } from "../src/infra/cellular/dasDiagnosis.js";
import { eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { networkIssues } from "../src/infra/cellular/physicalPorts.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";

// a floor fed by a daisy chain of equal 2-way splitters: the last antennas starve
const room = (id, x) => ({ id, name: id, floorId: "f", x, z: 0, width: 15, depth: 12, height: 3, material: "drywall" });
const chainPlan = () => {
  const sources = [{ id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 1, heightM: 3, powerDbm: { c: 30 } }];
  const cables = [];
  let from = "bts";
  for (let i = 1; i <= 6; i++) {
    sources.push({ id: `sp${i}`, kind: "das", dasType: "splitter", partId: "s2", name: `SP${i}`, floorId: "f", x: i * 12, z: 6, heightM: 3 });
    sources.push({ id: `a${i}`, kind: "cellular", name: `A${i}`, floorId: "f", x: i * 12 + 2, z: 6, heightM: 3, antennaModelId: "builtin-omni-siso", mount: "ceiling" });
    cables.push({ id: `c${i}`, from, to: `sp${i}`, cableId: "1/2", extraM: 0, connectors: 2 }, { id: `d${i}`, from: `sp${i}`, to: `a${i}`, cableId: "1/2", extraM: 0, connectors: 2 });
    from = `sp${i}`;
  }
  return {
    floors: [{ id: "f", name: "Ground", elevation: 0 }],
    rooms: [0, 15, 30, 45, 60].map((x, i) => room(`r${i}`, x)),
    doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [], sources,
    cellular: { carriers: [{ id: "c", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 }], sectors: [{ id: "s1", name: "Sector 1" }], cables, settings: {} },
  };
};

test("the network check names the daisy chain and the starved antennas, and offers the fix", () => {
  const d = diagnoseFloor(chainPlan(), "f", { minEirpDbm: 10 });
  assert.ok(d.causes.some((c) => /Daisy chain/.test(c.text) && c.fix === "rebuild"), d.causes.map((c) => c.text).join("\n"));
  assert.ok(d.causes.some((c) => /below 0 dBm|below the 10 dBm/.test(c.text)));
  assert.equal(d.antennas.length, 6);
});

test("fix the cabling keeps every antenna in place and feeds them all at the minimum EIRP", async () => {
  await rfReady;
  const plan = chainPlan();
  const base = designBase(plan, "f", "rebuild");
  assert.deepEqual(base.removed.sort(), ["sp1", "sp2", "sp3", "sp4", "sp5", "sp6"]);
  assert.equal(base.plan.sources.filter((s) => s.kind === "cellular").length, 6);
  const { values } = readRequirements({ ...designRequirements(plan), start: "rebuild", minEirpDbm: 5, rsrpDbm: -90, coveragePct: 50 });
  const r = await autoDesign(plan, { floorId: "f", values });
  assert.equal(r.problem, undefined);
  assert.ok(r.design, r.status);
  const ants = r.plan.sources.filter((s) => s.kind === "cellular");
  assert.deepEqual(ants.map((a) => [a.id, a.x, a.z]), plan.sources.filter((s) => s.kind === "cellular").map((a) => [a.id, a.x, a.z]));
  const rows = eirpRows(r.plan).rows;
  assert.equal(rows.length, 6);
  for (const row of rows) assert.ok(row.eirpDbm >= 5 - 0.05, `${row.name} ${row.eirpDbm}`);
  assert.deepEqual(networkIssues(r.plan).filter((i) => i.level === "error"), []);
  assert.ok(!diagnoseFloor(r.plan, "f", { minEirpDbm: 5 }).causes.some((c) => c.level === "error"));
});

test("a designed cable from another floor goes through the building's shaft", () => {
  const plan = {
    floors: [{ id: "g", name: "G", elevation: 0 }, { id: "f", name: "F1", elevation: 3.5 }],
    sources: [
      { id: "cb", kind: "das", dasType: "combiner", partId: "cm21", name: "CB1", floorId: "g", x: 0, z: 0, heightM: 3 },
      { id: "rg", kind: "das", dasType: "riser", name: "R1", floorId: "g", x: 2, z: 0, heightM: 3, shaftId: "shaft", positionStatus: "verified", logicalRiser: true },
      { id: "rf", kind: "das", dasType: "riser", name: "R2", floorId: "f", x: 2.5, z: 0, heightM: 3, shaftId: "shaft", positionStatus: "verified", logicalRiser: true },
      { id: "sp", kind: "das", dasType: "splitter", partId: "s2", name: "SP1", floorId: "f", x: 10, z: 10, heightM: 3 },
    ],
    cellular: { physicalShafts: [{ id: "shaft", name: "Shaft", status: "verified",
      startFloorId: "g", endFloorId: "f", channels: [{ id: "primary", sequence: 1, name: "Feeder 1", primary: true }] }],
    cables: [{ id: "new", from: "cb", to: "sp", cableId: "7/8", connectors: 2 }] },
  };
  const r = throughShafts({ plan, added: { antennas: [], parts: [], cables: ["new"] } });
  const names = r.plan.cellular.cables.map((c) => `${c.from}>${c.to}`).sort();
  assert.equal(names.length, 3);
  assert.ok(names.includes("cb>rg"));
  assert.equal(r.added.cables.length, 3);
  assert.ok(r.shafts.length > 0);
  assert.equal(r.plan.cellular.cables.reduce((sum, cable) => sum + cable.connectors, 0), 2);
  assert.ok(r.plan.cellular.cables.every((cable) => cable.continuousFeederId === "new"));
  const unverified = { ...plan, cellular: { ...plan.cellular, physicalShafts:
    plan.cellular.physicalShafts.map((shaft) => ({ ...shaft, status: "proposed" })) } };
  assert.equal(throughShafts({ plan: unverified, added: { cables: ["new"] } }).plan, unverified);
});
