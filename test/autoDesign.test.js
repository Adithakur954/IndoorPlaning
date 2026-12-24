import test from "node:test";
import assert from "node:assert/strict";
import { autoDesign, designFloors, squareNewCables, defaultStart, designBase, designEquipment, designPreview, panelRoomIds, designRequirements, feedOptions, readRequirements } from "../src/infra/cellular/autoDesign.js";
import { nearestConnections } from "../src/infra/cellular/nearestConnection.js";
import { eirpRows } from "../src/infra/cellular/eirpOptimizer.js";
import { networkIssues, rfReadiness } from "../src/infra/cellular/physicalPorts.js";
import { cellularOf } from "../src/infra/cellular/model.js";
import { newDasPart } from "../src/infra/cellular/das.js";
import { rfReady } from "../src/infra/cellular/rfEngine.js";
import { networkVerification, rfVerification, uplinkCheck } from "../src/infra/cellular/dasVerify.js";

const room = (id, x, width) => ({ id, name: id, floorId: "f", x, z: 0, width, depth: 14, height: 3, material: "drywall" });
const building = () => ({
  floors: [{ id: "f", name: "Ground", elevation: 0 }],
  rooms: [room("r1", 0, 20), room("r2", 20, 20), room("r3", 40, 20)],
  doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [],
  sources: [{ id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 1, heightM: 3, powerDbm: { c: 30 } }],
  cellular: {
    carriers: [{ id: "c", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 }],
    sectors: [{ id: "s1", name: "Sector 1" }], cables: [], settings: {},
  },
});
const values = (plan, patch = {}) => {
  const { values: v, problem } = readRequirements({ ...designRequirements(plan), rsrpDbm: -80, start: "add", ...patch });
  assert.equal(problem, undefined);
  return v;
};

test("a designed floor meets every typed requirement and is a valid network", async () => {
  const plan = building();
  const v = values(plan, { minSpacingM: 8 });
  const r = await autoDesign(plan, { floorId: "f", values: v });
  assert.equal(r.status, "ok", r.problem);
  assert.ok(r.design.coveragePct >= 95);
  assert.ok(rfReadiness(r.plan).ready);
  assert.deepEqual(networkIssues(r.plan).filter((i) => i.level === "error"), []);
  const { rows } = eirpRows(r.plan);
  assert.equal(rows.length, r.design.antennas.length);
  for (const row of rows) assert.ok(row.eirpDbm >= v.minEirpDbm - 0.05 && (v.maxEirpDbm == null || row.eirpDbm <= v.maxEirpDbm + 0.05), `${row.name} ${row.eirpDbm}`);
  const ants = r.plan.sources.filter((s) => s.kind === "cellular");
  for (const a of ants) for (const b of ants) if (a !== b) assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 8 - 1e-6);
  // the plan given is untouched, and the preview draws every new item
  assert.equal(plan.sources.length, 1);
  const preview = designPreview(r, "f");
  assert.equal(preview.antennas.length + preview.parts.length + 1, r.plan.sources.length);
  assert.equal(preview.cables.length, cellularOf(r.plan).cables.length);
});

test("what the user types changes the design", async () => {
  const plan = building();
  const run = (patch) => autoDesign(plan, { floorId: "f", values: values(plan, patch) });
  const base = await run({});
  const strong = await run({ rsrpDbm: -70 });
  assert.ok(strong.design.antennas.length > base.design.antennas.length);
  // one antenna cannot cover the floor at -60 dBm (its 21 m feed is 7/8": thin cable is only for drops up to 20 m)
  const limited = await run({ rsrpDbm: -60, maxAntennas: 1 });
  assert.equal(limited.status, "coverage");
  assert.equal(limited.design.antennas.length, 1);
  const high = await run({ minEirpDbm: 18, maxEirpDbm: "" });
  assert.ok(high.minEirpDbm >= 18 - 0.05);
});

test("antennas the user placed are cabled where they stand, and a new design replaces them", async () => {
  const plan = building();
  const antenna = (id, x) => ({ id, kind: "cellular", name: id, floorId: "f", x, z: 7, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "s1" });
  plan.sources.push(antenna("A1", 10), antenna("A2", 30), antenna("A3", 50));
  assert.equal(defaultStart(plan, "f"), "placed");
  const r = await autoDesign(plan, { floorId: "f", values: values(plan, { start: "placed" }) });
  assert.equal(r.problem, undefined);
  assert.equal(r.added.antennas.length, 0);
  assert.ok(r.minEirpDbm >= 10 - 0.05);
  assert.deepEqual(r.plan.sources.filter((s) => s.kind === "cellular").map((s) => [s.id, s.x]), [["A1", 10], ["A2", 30], ["A3", 50]]);
  // every output is used now: adding needs a new design, which frees the BTS again
  const done = r.plan;
  assert.equal(feedOptions(done, "f").filter((o) => o.portId === r.feeds[0].portId).length, 0);
  const again = designBase({ ...done, sources: done.sources.map((s) => (s.id === "A2" ? { ...s, locked: true } : s)) }, "f", "new");
  assert.ok(again.plan.sources.some((s) => s.id === "A2"));
  assert.ok(!again.plan.sources.some((s) => s.id === "A1"));
  const free = feedOptions(designBase(done, "f", "new").plan, "f");
  assert.ok(free.some((o) => o.portId === r.feeds[0].portId));
});

test("omnis and panels are mixed: panels on the walls of the ticked rooms, facing into them", async () => {
  const plan = building();
  plan.rooms.push({ ...room("corridor", 0, 60), z: 14, depth: 3 });
  const both = { antennaModelIds: ["builtin-omni-siso", "builtin-panel-siso"] };
  assert.deepEqual(panelRoomIds(plan, "f", both), ["corridor"]); // long and narrow: suggested
  const r = await autoDesign(plan, { floorId: "f", values: values(plan, both) });
  assert.equal(r.status, "ok", r.problem);
  const made = r.plan.sources.filter((s) => s.kind === "cellular");
  const panels = made.filter((s) => s.antennaModelId === "builtin-panel-siso");
  assert.ok(panels.length && panels.length < made.length);
  for (const a of made) assert.equal(a.mount, panels.includes(a) ? "wall" : "ceiling");
  for (const a of panels) {
    const az = (a.azimuthDeg * Math.PI) / 180;
    const [x, z] = [a.x + 2 * Math.cos(az), a.z + 2 * Math.sin(az)];
    assert.ok(a.z > 14 && a.z < 17 && x > 0 && x < 60 && z > 14 && z < 17, `${a.x},${a.z} faces ${a.azimuthDeg}`);
  }
  // none ticked in the corridor: omnis may serve it again
  assert.deepEqual(panelRoomIds(plan, "f", { ...both, panelRooms: { f: [] } }), []);
});

test("only ticked equipment is used", async () => {
  const plan = building();
  const all = designEquipment(plan);
  const without = { couplers: all.couplers.map((x) => x.id), cables: all.cables.map((x) => x.id).filter((id) => id !== "7/8") };
  const r = await autoDesign(plan, { floorId: "f", values: values(plan, { rsrpDbm: -70, without }) });
  assert.ok(r.design.parts.length && r.design.parts.every((p) => p.type !== "coupler"));
  assert.ok(r.design.cables.every((c) => c.cableId === "7/8"));
  assert.match(readRequirements({ ...designRequirements(plan), start: "new", antennaModelIds: [] }).problem, /antenna/);
  const none = await autoDesign(plan, { floorId: "f", values: values(plan, { without: { cables: all.cables.map((x) => x.id) } }) });
  assert.match(none.problem, /cable/);
});

test("locked items stay in a new design, and what is missing is added around them", async () => {
  const plan = building();
  const panel = { id: "P1", kind: "cellular", name: "P1", floorId: "f", x: 0.3, z: 7, heightM: 3, antennaModelId: "builtin-panel-siso", mount: "wall", azimuthDeg: 0, sectorId: "s1" };
  plan.sources.push({ ...panel, locked: true }, { ...panel, id: "A2", name: "A2", x: 30 });
  const r = await autoDesign(plan, { floorId: "f", values: values(plan, { start: "new", rsrpDbm: -75 }) });
  assert.equal(r.status, "ok", r.problem);
  assert.deepEqual(r.plan.sources.find((s) => s.id === "P1"), plan.sources.find((s) => s.id === "P1"));
  assert.ok(!r.plan.sources.some((s) => s.id === "A2"));
  assert.ok(cellularOf(r.plan).cables.some((c) => c.to === "P1"));
  assert.ok(r.added.antennas.length > 0);
  // a locked cable keeps both its ends and the way back to the BTS
  const cables = cellularOf(r.plan).cables.map((c) => (c.to === r.added.antennas[0] ? { ...c, locked: true } : c));
  const kept = designBase({ ...r.plan, cellular: { ...r.plan.cellular, cables } }, "f", "new").plan;
  let at = r.added.antennas[0];
  while (at !== "bts") {
    const c = cellularOf(kept).cables.find((x) => x.to === at);
    assert.ok(c, `nothing feeds ${at}`);
    at = c.from;
  }
});

test("every room is held to the per-room minimum, and each room's coverage is reported", async () => {
  const plan = building();
  const r = await autoDesign(plan, { floorId: "f", values: values(plan, { coveragePct: 60, roomMinPct: 90 }) });
  assert.equal(r.status, "ok", r.problem);
  assert.deepEqual(r.rooms.map((x) => x.id), ["r1", "r2", "r3"]);
  for (const x of r.rooms) assert.ok(x.coveredPct >= 90 - 0.05 && !x.short, `${x.name} ${x.coveredPct}`);
  // without it, a 60 % floor goal can leave a room short
  const loose = await autoDesign(plan, { floorId: "f", values: values(plan, { coveragePct: 60 }) });
  assert.ok(loose.design.antennas.length <= r.design.antennas.length);
});

test("network verified only when every band's link budget passes; RF verified only from a real prediction", async () => {
  const plan = building();
  const v = values(plan);
  const r = await autoDesign(plan, { floorId: "f", values: v });
  assert.equal(r.network.verified, true, r.network.problems.join(" | "));
  // a stricter minimum than the design was made for: named per antenna and band
  const strict = networkVerification(r.plan, "f", { ...v, minEirpDbm: 40 }, r.carriers);
  assert.equal(strict.verified, false);
  assert.match(strict.problems[0], /below the 40 dBm minimum/);
  // an unfed antenna fails the check
  const cut = structuredClone(r.plan);
  const a1 = r.added.antennas[0];
  cut.cellular.cables = cut.cellular.cables.filter((c) => c.to !== a1);
  assert.ok(networkVerification(cut, "f", v, r.carriers).problems.some((t) => /no signal/.test(t)));
  // RF: a synthetic map, rooms r1 and r2 strong, r3 weak
  const xs = Array.from({ length: 60 }, (_, i) => i + 0.5), zs = Array.from({ length: 14 }, (_, i) => i + 0.5);
  const map = { xCentersM: xs, zCentersM: zs, cellSizeM: 1, bestDbm: zs.map(() => xs.map((x) => (x < 40 ? -60 : -100))) };
  const rf = rfVerification(plan, "f", map, { rsrpDbm: -80, coveragePct: 60, roomMinPct: 50 });
  assert.ok(Math.abs(rf.coveredPct - 66.7) < 1);
  assert.equal(rf.verified, false);
  assert.deepEqual(rf.rooms.filter((x) => x.short).map((x) => x.id), ["r3"]);
  assert.equal(rfVerification(plan, "f", map, { rsrpDbm: -80, coveragePct: 60, roomMinPct: null }).verified, true);
  assert.equal(rfVerification(plan, "f", null, v), null);
  // SINR and leakage, only when asked
  const wide = { xCentersM: [-5.5, ...xs, 65.5], zCentersM: zs, cellSizeM: 1 };
  wide.bestDbm = zs.map(() => wide.xCentersM.map((x) => (x < 0 || x > 60 ? -70 : -60)));
  wide.bestSinrDb = zs.map(() => wide.xCentersM.map((x) => (x < 30 ? 15 : 2)));
  const asked = { rsrpDbm: -80, coveragePct: 60, roomMinPct: null };
  const both = rfVerification(plan, "f", wide, { ...asked, sinrDb: 10, leakDbm: -90 });
  assert.equal(both.verified, false);
  assert.ok(Math.abs(both.sinrPct - 50) < 2 && both.leakDbm === -70);
  assert.ok(both.problems.some((t) => /SINR/.test(t)) && both.problems.some((t) => /leakage/.test(t)));
  assert.equal(rfVerification(plan, "f", wide, { ...asked, sinrDb: 1, leakDbm: -60 }).verified, true);
  // uplink: the passive loss cancels; a strong BTS and a weak phone make the uplink the limit
  const up = uplinkCheck(r.plan, ["f"], v, r.carriers);
  assert.equal(up.rows.length, r.design.antennas.length);
  assert.equal(uplinkCheck(r.plan, ["f"], { ...v, uePowerDbm: -60 }, r.carriers).verified, false);
});

test("bad or missing numbers are named, not guessed", () => {
  const form = { ...designRequirements(building()), start: "add" };
  assert.match(readRequirements({ ...form, minEirpDbm: "" }).problem, /Minimum EIRP/);
  assert.match(readRequirements({ ...form, coveragePct: 120 }).problem, /Coverage/);
  assert.match(readRequirements({ ...form, minEirpDbm: 12, maxEirpDbm: 8 }).problem, /below the minimum/);
  assert.match(readRequirements({ ...form, roomMinPct: 0 }).problem, /Every room/);
  assert.equal(readRequirements({ ...form, roomMinPct: "", balanceDb: "" }).values.roomMinPct, null);
});

test("the Cable tool offers the nearest free connections, those keeping the minimum EIRP first", async () => {
  await rfReady;
  const plan = building();
  const splitter = (id, x) => ({ id, kind: "das", dasType: "splitter", name: id, partId: "s2", floorId: "f", x, z: 7, heightM: 3 });
  plan.sources.push(splitter("SP1", 14), splitter("SP2", 24),
    { id: "A1", kind: "cellular", name: "A1", floorId: "f", x: 10, z: 7, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "s1" });
  // SP2 is fed, the nearer SP1 is not: SP1 has no power to judge yet, so distance decides
  plan.cellular.cables = [{ id: "k", from: "bts", port: "out1", to: "SP2", toPort: "in", cableId: "7/8", connectors: 2, extraM: 0 }];
  const list = nearestConnections(plan, { id: "A1", port: "ant", dir: "in", radioUnitId: null, floorId: "f" }, { routeMode: "direct" });
  assert.deepEqual(list.map((n) => n.id), ["SP1", "SP2"]);
  assert.ok(Math.abs(list[0].lengthM - 4) < 1e-6);
  assert.ok(Number.isFinite(list[1].eirpDbm) && list[1].meets);
});

test("several floors are designed with one power budget: a backbone feeds the floors without a network", async () => {
  await rfReady;
  const plan = building();
  plan.floors.push({ id: "g", name: "First", elevation: 3.5 });
  plan.rooms.push(...plan.rooms.map((r) => ({ ...r, id: `${r.id}g`, floorId: "g" })));
  // the signal goes up only through the shaft: a riser on each floor, joined, the first one unfed
  plan.sources.push(newDasPart(plan, "riser", "f", { x: 2, z: 2 }, "rf"), newDasPart(plan, "riser", "g", { x: 2, z: 2 }, "rg"));
  plan.cellular.cables = [{ id: "up", from: "rf", port: "out", to: "rg", toPort: "in", cableId: "7/8", connectors: 2, extraM: 0 }];
  const v = values(plan);
  const b = await designFloors(plan, ["f", "g"], { values: v });
  assert.equal(b.problem, undefined, b.problem);
  assert.deepEqual(b.floorIds, ["f", "g"]);
  for (const f of b.floors) assert.ok(f.met, JSON.stringify(f));
  assert.equal(b.network.verified, true, b.network.problems.join("\n"));
  const ants = b.plan.sources.filter((s) => s.kind === "cellular");
  assert.ok(ants.some((a) => a.floorId === "f") && ants.some((a) => a.floorId === "g"));
  assert.deepEqual(networkIssues(b.plan).filter((i) => i.level === "error"), []);
  for (const row of eirpRows(b.plan).rows) assert.ok(row.eirpDbm >= v.minEirpDbm - 0.05, `${row.name} ${row.eirpDbm}`);
});

test("installation rules: thin cable only for drops, parts spread out, few bends, corridors as the route", async () => {
  const { DROP_MAX_M, TURN_M, designRequest } = await import("../src/infra/cellular/autoDesign.js");
  const { cableLengthM, dasCatalogue, isThickCable } = await import("../src/infra/cellular/das.js");
  // three offices and a long corridor along them
  const plan = building();
  plan.rooms = plan.rooms.map((r) => ({ ...r, material: "concrete" }));
  plan.rooms.push({ id: "cor", name: "Corridor", floorId: "f", x: 0, z: 14, width: 60, depth: 3, height: 3, material: "concrete" });
  const v = values(plan, { rsrpDbm: -75 });
  const job = designRequest(plan, "f", v);
  assert.equal(job.request.turnM, TURN_M);
  const thin = job.request.cables.filter((c) => !isThickCable(dasCatalogue(plan).cables[c.id]));
  assert.ok(thin.length && thin.every((c) => c.maxRunM === DROP_MAX_M), "a thin cable is limited to drops");
  assert.ok(job.request.cables.some((c) => c.maxRunM == null), "the thick feeder has no limit");
  assert.ok(job.request.grid.tray.some(Boolean), "the corridor is the cable route");

  const r = await autoDesign(plan, { floorId: "f", values: v });
  assert.equal(r.problem, undefined);
  const catalogue = dasCatalogue(r.plan);
  const cables = cellularOf(r.plan).cables;
  for (const c of cables) {
    const type = catalogue.cables[c.cableId];
    if (!isThickCable(type) && !type.fixedLengthM) assert.ok(cableLengthM(r.plan, c) <= DROP_MAX_M + 1.5, `${c.id} ${c.cableId} ${cableLengthM(r.plan, c)} m`);
    assert.ok((c.points || []).length <= 4, `${c.id} has ${(c.points || []).length} bends`);
  }
  // parts at least 3 m apart, unless one feeds the other beside it (mounted together at one branch point)
  const parts = r.plan.sources.filter((s) => s.kind === "das" && r.added.parts.includes(s.id));
  const joined = (a, b) => cables.some((c) => (c.from === a.id && c.to === b.id) || (c.from === b.id && c.to === a.id));
  for (const a of parts) for (const b of parts)
    if (a !== b && !joined(a, b)) assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 3 - 0.05, `${a.name} and ${b.name} too close`);
  // no new branch point piled at the BTS
  const bts = r.plan.sources.find((s) => s.dasType === "source");
  assert.ok(parts.filter((p) => Math.hypot(p.x - bts.x, p.z - bts.z) < 3 - 0.05).length <= 1);
});

test("a several-floor design shows what changes on each floor before it is added", async () => {
  const { planDiffPreview } = await import("../src/infra/cellular/autoDesign.js");
  const plan = building();
  const r = await autoDesign(plan, { floorId: "f", values: values(plan) });
  const pv = planDiffPreview(plan, r.plan, "f");
  assert.equal(pv.antennas.length, r.added.antennas.length);
  assert.equal(pv.parts.length, r.added.parts.length);
  assert.equal(pv.cables.length, r.added.cables.length);
  assert.equal(pv.removed.size, 0);
  assert.equal(planDiffPreview(plan, plan, "f").cables.length, 0);
});

test("an antenna close to the feed: the branch point keeps away from it, not on top of it", async () => {
  await rfReady;
  const plan = building();
  const antenna = (id, x, z) => ({ id, kind: "cellular", name: id, floorId: "f", x, z, heightM: 3, antennaModelId: "builtin-omni-siso", sectorId: "s1" });
  // A1 2.8 m from the BTS: no place on its cable is 3 m from both
  plan.sources.push(antenna("A1", 1, 3.8), antenna("A2", 30, 7), antenna("A3", 50, 7));
  const r = await autoDesign(plan, { floorId: "f", values: values(plan, { start: "placed" }) });
  assert.equal(r.problem, undefined, r.problem);
  const parts = r.plan.sources.filter((s) => r.added.parts.includes(s.id));
  const ants = r.plan.sources.filter((s) => s.kind === "cellular");
  for (const p of parts) for (const a of ants)
    assert.ok(Math.hypot(p.x - a.x, p.z - a.z) >= 1, `${p.name} stands ${Math.hypot(p.x - a.x, p.z - a.z).toFixed(2)} m from ${a.name}`);
});

test("new cables without a route get right-angled runs; cables already there are left alone", () => {
  const plan = building();
  plan.sources.push({ id: "sp", kind: "das", dasType: "splitter", partId: "s2", name: "SP1", floorId: "f", x: 5, z: 6, heightM: 3 });
  const old = { id: "old", from: "bts", port: "out", to: "sp", toPort: "in", cableId: "1/2" };
  const made = { id: "new", from: "bts", port: "out", to: "sp", toPort: "in", cableId: "1/2" };
  const before = { ...plan, cellular: { ...plan.cellular, cables: [old] } };
  const after = squareNewCables(before, { ...plan, cellular: { ...plan.cellular, cables: [old, made] } });
  const [o, n] = after.cellular.cables;
  assert.equal(o.points, undefined, "an existing cable is not changed silently");
  assert.ok(n.points.length >= 1 && n.routeMode === "orthogonal");
  const run = [{ x: 1, z: 1 }, ...n.points, { x: 5, z: 6 }];
  for (let i = 1; i < run.length; i++) assert.ok(Math.abs(run[i].x - run[i - 1].x) < 1e-6 || Math.abs(run[i].z - run[i - 1].z) < 1e-6, "every leg is horizontal or vertical");
});
