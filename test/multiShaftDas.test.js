import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cableLengthM, cableLossAt, newDasPart } from "../src/infra/cellular/das.js";
import { componentPorts, connectionCheck, networkIssues, rfReadiness } from "../src/infra/cellular/physicalPorts.js";
import { physicalFeederGroups, primaryChannel, resizeChannels, riserPortId, savePhysicalShaft, configureRiserChannels } from "../src/infra/cellular/physicalShafts.js";
import { reviewLegacyFeeder, routeThroughShaft, shaftChoices } from "../src/infra/cellular/shaftRouting.js";
import { rfSignalContract, rfSignalFlow } from "../src/infra/cellular/rfSignals.js";
import { dasFloorBoq } from "../src/infra/cellular/optimizer.js";
import { rfReady, rfSignalFlowRust } from "../src/infra/cellular/rfEngine.js";
import { migratePlan } from "../src/utils/planSchema.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";
import { throughShafts } from "../src/infra/cellular/autoDesign.js";
import { feederTrace } from "../src/infra/cellular/rfInspection.js";
import { reportSectorStyles, trunkBranches } from "../src/infra/cellular/reportTopology.js";
import { antenna, c18, c21, ep, legacyPlan, multiOperator } from "./helpers/rfPlans.js";
import { same } from "./helpers/rfCompare.js";

const floors = [0, 3.5, 8, 11.5, 16].map((elevation, i) => ({ id: `f${i}`, name: `Level ${i}`, elevation }));
const ids = (prefix) => { let n = 0; return () => `${prefix}-${++n}`; };
const verify = (result) => {
  assert.equal(result.problem, undefined, result.problem);
  return result.plan;
};
const find = (plan, id) => plan.sources.find((item) => item.id === id);
const total = (values) => values.reduce((sum, value) => sum + value, 0);
const near = (actual, want) => assert.ok(Math.abs(actual - want) < 1e-7, `expected ${want}, received ${actual}`);

function addShaft(plan, id, from, to, count) {
  const channels = resizeChannels([primaryChannel(id)], count, ids(id));
  const shaft = { id, name: `Shaft ${id}`, startFloorId: floors[from].id, endFloorId: floors[to].id, status: "verified", channels };
  const entries = floors.slice(from, to + 1).map((floor, i) => ({
    ...newDasPart(plan, "riser", floor.id, { x: 2 + i, z: id === "A" ? 0 : 4 }, `${id}-${floor.id}`),
    name: `${id} ${floor.name}`, logicalRiser: true, positionStatus: "verified",
  }));
  return { plan: verify(savePhysicalShaft(plan, shaft, entries)), shaft };
}

function fixture() {
  const base = multiOperator();
  const srcA = { ...find(base, "btsA"), x: 0, z: 0 };
  const srcB = { ...find(base, "btsB"), floorId: "f3", x: 0, z: 0 };
  const unplaced = { ...base, floors, sources: [srcA, srcB, antenna("up", "f4", 8, 0), antenna("down", "f1", 8, 0)], cellular: {
    ...base.cellular, cables: [
      { id: "rise", from: "btsA", fromUnitId: "ruA", port: "ruA-p1", to: "up", toPort: "ant", cableId: "7/8", connectors: 2 },
      { id: "drop", from: "btsB", fromUnitId: "ruB", port: "ruB-p1", to: "down", toPort: "ant", cableId: "7/8", connectors: 2 },
    ],
  } };
  const a = addShaft(unplaced, "A", 0, 4, 4);
  const b = addShaft(a.plan, "B", 1, 3, 1);
  return { plan: b.plan, a: a.shaft, b: b.shaft };
}

function routedFixture() {
  const { plan, a, b } = fixture();
  const rise = verify(routeThroughShaft(plan, "rise", { riserId: "A-f0", channelId: a.channels[0].id, newId: ids("rise") }));
  const drop = verify(routeThroughShaft(rise, "drop", { riserId: "A-f3", channelId: a.channels[1].id, newId: ids("drop") }));
  return { plan: drop, a, b };
}

test("multiple shafts keep separate ranges, positions and stable paired ports", () => {
  const { plan, a, b } = fixture();
  assert.equal(plan.cellular.physicalShafts.length, 2);
  assert.equal(b.startFloorId, "f1");
  assert.equal(find(plan, "A-f4").x, 6);
  assert.equal(find(plan, "B-f4"), undefined);
  const ports = componentPorts(plan, "A-f1");
  assert.equal(ports.length, 8);
  assert.equal(ports.find((p) => p.id === "in").pairedPortId, "out");
  const second = ports.find((p) => p.id === riserPortId(a.channels[1], "in"));
  assert.equal(second.pairedPortId, riserPortId(a.channels[1], "out"));
  assert.equal(second.connector, null);
  const resized = [...a.channels.slice(0, 2), { ...a.channels[3], name: "Spare", enabled: false }];
  const next = verify(configureRiserChannels(plan, "A-f1", resized));
  assert.equal(componentPorts(next, "A-f4").find((p) => p.id === second.id).pairedPortId, second.pairedPortId);
  assert.equal(componentPorts(next, "A-f4").find((p) => p.channelId === a.channels[3].id).enabled, false);
  const expanded = resizeChannels(resized, 4, ids("replacement"));
  assert.ok(!expanded.some((c) => c.id === a.channels[2].id));
  assert.equal(resizeChannels(resized, 65), null);
});

test("legacy migration and explicit conversion preserve Standard Riser endpoints and signal levels", () => {
  const before = legacyPlan();
  before.sources = before.sources.map((item) => item.dasType === "riser" ? { ...item, shaftId: "legacy", shaftName: "Legacy" } : item);
  const migrated = migratePlan(before).plan;
  assert.deepEqual(migratePlan(migrated).plan, migrated);
  assert.deepEqual(migrated.cellular.cables, before.cellular.cables);
  assert.deepEqual(componentPorts(migrated, "r0").map((port) => port.id), ["in", "out"]);
  const channels = resizeChannels([primaryChannel("legacy")], 2, ids("upgrade"));
  const converted = verify(configureRiserChannels(migrated, "r0", channels));
  assert.deepEqual(converted.cellular.cables, before.cellular.cables);
  assert.deepEqual(rfSignalFlow(converted).antennas, rfSignalFlow(migrated).antennas);
});

test("upward and downward continuous feeders share three entries with no RF leakage or connector duplication", () => {
  const { plan, a } = routedFixture();
  assert.equal(rfReadiness(plan).ready, true);
  const groups = physicalFeederGroups(plan.cellular.cables);
  assert.deepEqual([...groups.keys()], ["rise", "drop"]);
  const rise = groups.get("rise"), drop = groups.get("drop");
  assert.deepEqual(rise.map((c) => c.from), ["btsA", "A-f0", "A-f1", "A-f2", "A-f3", "A-f4"]);
  assert.deepEqual(drop.map((c) => c.from), ["btsB", "A-f3", "A-f2", "A-f1"]);
  assert.deepEqual(rise.map((c) => c.connectors), [1, 0, 0, 0, 0, 1]);
  assert.equal(total(drop.map((c) => c.connectors)), 2);
  near(total(rise.map((c) => cableLengthM(plan, c))), 24);
  near(total(drop.map((c) => cableLengthM(plan, c))), 20);
  const flow = rfSignalFlow(plan);
  const trace = feederTrace(flow, [rise[2].id]);
  assert.deepEqual(trace.wireIds, new Set(rise.map((cable) => cable.id)));
  const rows = (id) => Object.values(flow.antennas[id].ports).flat().filter((signal) => signal.evaluated);
  assert.deepEqual(rows("up").map((signal) => signal.carrierId), ["c18"]);
  assert.deepEqual(rows("down").map((signal) => signal.carrierId), ["c21"]);
  assert.equal(rows("up")[0].radioUnitId, "ruA");
  assert.equal(rows("down")[0].radioUnitId, "ruB");
  for (const [runs, carrier, destination] of [[rise, c18, "up"], [drop, c21, "down"]]) {
    const losses = runs.map((c) => cableLossAt(plan, c, carrier.freqMHz));
    near(rows(destination)[0].pathLossDb, total(losses.map((loss) => loss.totalDb)));
    assert.ok(total(losses.map((loss) => loss.connectorsDb)) > 0);
    assert.ok(rows(destination)[0].chain.filter((step) => step.kind === "riser").every((step) => step.lossDb === 0));
  }
  assert.ok(cableLossAt(plan, rise[1], c21.freqMHz).cableDb > cableLossAt(plan, rise[1], c18.freqMHz).cableDb);
  const boq = dasFloorBoq(plan, null);
  assert.equal(total(boq.filter((line) => line.group === "connectors").map((line) => line.qty)), 4);
  assert.equal(boq.some((line) => line.group === "risers"), false);
  assert.match(configureRiserChannels(plan, "A-f1", a.channels.filter((channel) => channel.id !== a.channels[1].id)).problem, /Disconnect/);
  assert.match(configureRiserChannels(plan, "A-f1", a.channels.map((channel) =>
    channel.id === a.channels[1].id ? { ...channel, enabled: false } : channel)).problem, /Disconnect/);
});

test("routing and network check reject conflicting, incompatible and incomplete channels", () => {
  const { plan, a, b } = fixture();
  assert.ok(shaftChoices(plan, plan.cellular.cables[0], { verifiedOnly: true }).some((choice) => choice.channelId === a.channels[1].id));
  assert.match(routeThroughShaft(plan, "rise", { riserId: "A-f0" }).problem, /Choose the feeder channel/);
  const withRise = verify(routeThroughShaft(plan, "rise", { riserId: "A-f0", channelId: a.channels[0].id, newId: ids("rise") }));
  assert.match(routeThroughShaft(withRise, "drop", { riserId: "A-f3", channelId: a.channels[0].id }).problem, /already carries/);
  assert.match(connectionCheck(plan, ep("A-f0", "out"), ep("B-f1", riserPortId(b.channels[0], "in"))).errors.join(" "), /same physical shaft/);
  assert.match(connectionCheck(plan, ep("A-f0", "out"), ep("A-f1", riserPortId(a.channels[1], "in"))).errors.join(" "), /matching feeder/);
  const missing = { ...plan, sources: plan.sources.filter((item) => item.id !== "A-f2") };
  assert.match(routeThroughShaft(missing, "rise", { riserId: "A-f0", channelId: a.channels[0].id }).problem, /missing shaft entries/);
  const locked = { ...plan, sources: plan.sources.map((item) => item.id === "A-f2" ? { ...item, locked: true } : item) };
  assert.match(routeThroughShaft(locked, "rise", { riserId: "A-f0", channelId: a.channels[0].id }).problem, /locked/);
  const missingRun = { ...withRise, cellular: { ...withRise.cellular, cables: withRise.cellular.cables.filter((c) => c.id !== "rise-2") } };
  assert.ok(networkIssues(missingRun).some((issue) => issue.code === "feeder-continuity"));
});

test("five-floor multi-shaft project round trips and has matching JavaScript and Rust RF evaluation", async () => {
  const { plan } = routedFixture();
  const reopened = migratePlan(JSON.parse(JSON.stringify(plan))).plan;
  assert.deepEqual(reopened.cellular.physicalShafts, plan.cellular.physicalShafts);
  const input = rfSignalContract(reopened).input;
  await rfReady;
  same(JSON.parse(JSON.stringify(rfSignalFlow(reopened))), rfSignalFlowRust(input), "multi-shaft plan");
});

test("automatic repair allocates the next channel and the route can be undone as one operation", () => {
  const { plan, a } = fixture();
  const once = verify(routeThroughShaft(plan, "rise", { riserId: "A-f0", channelId: a.channels[0].id, newId: ids("rise") }));
  const repaired = throughShafts({ plan: once, added: { cables: ["drop"] } });
  const dropRuns = repaired.plan.cellular.cables.filter((c) => c.continuousFeederId === "drop");
  assert.equal(dropRuns.length, 4);
  assert.equal(dropRuns.find((c) => c.from === "A-f3").port, riserPortId(a.channels[1], "out"));
  const history = createHistory();
  recordEdit(history, once, { now: 1000 });
  assert.equal(stepHistory(history, "past", repaired.plan), once);
  assert.equal(stepHistory(history, "future", once), repaired.plan);
});

test("legacy modeled joints change only after reviewing the complete coaxial path", () => {
  const before = legacyPlan();
  before.sources = before.sources.map((item) => item.dasType === "riser" ? { ...item, shaftId: "legacy", shaftName: "Legacy" } : item);
  const migrated = migratePlan(before).plan;
  const ids = ["c6", "c7", "c8"];
  const sameType = { ...migrated, cellular: { ...migrated.cellular, cables: migrated.cellular.cables.map((cable) =>
    ids.includes(cable.id) ? { ...cable, cableId: "7/8" } : cable) } };
  const result = reviewLegacyFeeder(sameType, "c7", 2);
  const updated = verify(result);
  const groups = physicalFeederGroups(updated.cellular.cables);
  assert.deepEqual(groups.get("c6").map((cable) => cable.id), ids);
  assert.deepEqual(groups.get("c6").map((cable) => cable.connectors), [1, 0, 1]);
  assert.ok(sameType.cellular.cables.filter((cable) => ids.includes(cable.id)).every((cable) => cable.connectors === 2));
  assert.equal(rfReadiness(updated).ready, true);
  assert.match(result.changes[0], /previously 6/);
});

test("trunking lanes and sector colors follow separate channels at shared entries", () => {
  const { plan } = routedFixture();
  const nodes = new Map(plan.sources.map((node) => [node.id, node]));
  nodes.set("up", { ...nodes.get("up"), sectorId: "up-sector" });
  nodes.set("down", { ...nodes.get("down"), sectorId: "down-sector" });
  const contract = rfSignalContract(plan).input;
  const cables = plan.cellular.cables.map((cable) => {
    const edge = contract.cables.find((entry) => entry.id === cable.id);
    return { ...cable, rfFrom: edge.from.componentId, rfTo: edge.to.componentId,
      fromNode: nodes.get(cable.from), toNode: nodes.get(cable.to) };
  });
  const branches = trunkBranches(cables);
  assert.deepEqual(branches.map((branch) => [...new Set(branch.map((cable) => cable.continuousFeederId))]), [["rise"], ["drop"]]);
  const styles = reportSectorStyles(nodes, cables, [{ id: "up-sector" }, { id: "down-sector" }]);
  for (const cable of cables) assert.deepEqual(styles.forCable(cable.id).map(({ id }) => id),
    [cable.continuousFeederId === "rise" ? "up-sector" : "down-sector"]);
});

const python = ["../worker/.venv/Scripts/python.exe", "../worker/.venv/bin/python"].map((file) =>
  fileURLToPath(new URL(file, import.meta.url))).find(existsSync);
test("Python and JavaScript agree for opposing continuous feeders", { skip: !python && "worker virtual environment unavailable" }, () => {
  const { plan } = routedFixture();
  const input = rfSignalContract(plan).input;
  const result = spawnSync(python, ["-m", "cellular_worker", "--rf-signal-flow"], {
    cwd: fileURLToPath(new URL("../worker/", import.meta.url)),
    input: JSON.stringify({ cases: [{ contract: input }] }), encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  same(JSON.parse(JSON.stringify(rfSignalFlow(plan))), JSON.parse(result.stdout).results[0].flow, "multi-shaft plan");
});
