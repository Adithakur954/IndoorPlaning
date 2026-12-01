import assert from "node:assert/strict";
import test from "node:test";
import { initialPlan } from "../src/models/plan.js";
import { dasPowers, newDasPart } from "../src/infra/cellular/das.js";
import { newAntennaFields } from "../src/infra/cellular/model.js";
import { dasFloorBoq, dasFloorPowerComparison, optimizeDasFloor } from "../src/infra/cellular/optimizer.js";
import { dasPredictionComparison } from "../src/infra/cellular/optimizerComparison.js";
import { dasLayoutAlternatives, parseDasMounts } from "../src/infra/cellular/optimizerLayout.js";
import { confirmedFloorRoutes } from "../src/infra/cellular/optimizerRoutes.js";
import { dasFloorSeed } from "../src/infra/cellular/optimizerTopology.js";
import { passivePortLossDb } from "../src/infra/cellular/engine/ports.js";
import { addImportedParts, parseCsv, partsFromRows } from "../src/infra/cellular/partImport.js";

const floorId = "level-1";
const band = { id: "nr", freqMHz: 3500 };
const node = (x, z) => ({ floorId, x, z });

function fixture(withAntenna = true) {
  const initial = initialPlan();
  const source = { ...newDasPart(initial, "source", floorId, node(2, 2), "bts"), powerDbm: { nr: 12 } };
  const antenna = { ...newAntennaFields(initial), ...node(12, 2), id: "a1", name: "A1", heightM: 3 };
  return {
    ...initial,
    rooms: [{ id: "r1", floorId, shape: "rectangle", x: 0, z: 0, width: 20, depth: 20, height: 3 }],
    sources: withAntenna ? [source, antenna] : [source],
    cellular: {
      carriers: [band],
      cables: withAntenna ? [{ id: "c1", from: "bts", to: "a1", cableId: "1/2", specifiedLengthM: 12, connectors: 2 }] : [],
    },
    infrastructure: {
      pathways: [{ floorId, status: "confirmed", points: [node(2, 2), node(12, 2), node(17, 2)] }],
    },
  };
}

test("optimizer uses confirmed pathway lengths and leaves the manual topology and reference lengths intact", () => {
  const plan = fixture();
  const saved = structuredClone(plan);
  const run = optimizeDasFloor(plan, { floorId, carrierId: band.id });
  assert.deepEqual(plan, saved);
  assert.equal(run.routeChanges, 1);
  assert.equal(run.manual.lengthM, 12);
  assert.equal(run.optimized.lengthM, 10);
  assert.equal(plan.cellular.cables[0].specifiedLengthM, 12);
  assert.ok(run.comparison[0].optimizedDbm > run.comparison[0].manualDbm);
  assert.equal(run.comparison[0].manualDbm, dasPowers(plan, band).antennas.a1.powerDbm);
});

test("unknown routes and confirmed routes through exclusion areas leave the floor cable alone", () => {
  const plan = fixture();
  plan.infrastructure.restrictedAreas = [{ floorId, polygon: [node(6, 1), node(8, 1), node(8, 3), node(6, 3)] }];
  assert.equal(confirmedFloorRoutes(plan, floorId).route(node(2, 2), node(12, 2)), null);
  assert.strictEqual(optimizeDasFloor(plan, { floorId, carrierId: band.id }).plan, plan);
  plan.infrastructure.restrictedAreas = [];
  plan.infrastructure.pathways[0].status = "estimated";
  assert.equal(confirmedFloorRoutes(plan, floorId).route(node(2, 2), node(12, 2)), null);
});

test("a marked lift blocks a pathway even when the pathway was marked confirmed", () => {
  const plan = fixture();
  plan.rooms.push({ id: "lift", name: "Lift", floorId, shape: "rectangle", x: 6, z: 1, width: 2, depth: 2 });
  assert.equal(confirmedFloorRoutes(plan, floorId).route(node(2, 2), node(12, 2)), null);
});

test("layout alternatives use real spare ports and valid confirmed mounting routes", () => {
  const plan = fixture(false);
  const opts = { floorId, carrierId: band.id, sectorId: "sector-1", mounts: parseDasMounts("12,2\n17,9") };
  const alternatives = dasLayoutAlternatives(plan, opts);
  assert.ok(alternatives.length > 0);
  assert.equal(plan.sources.length, 1);
  assert.ok(alternatives.every(({ plan }) => plan.sources.at(-1).x === 12 && plan.sources.at(-1).z === 2));
  const design = alternatives[0].plan;
  assert.equal(design.cellular.cables[0].port, "out1");
  assert.ok(Number.isFinite(dasPowers(design, band).antennas[design.sources.at(-1).id].powerDbm));
  assert.deepEqual(dasLayoutAlternatives(fixture(), { ...opts, mounts: parseDasMounts("17,2") }), []);
});

test("a high-power feed gets an automatically inserted coupler and terminated spare output", () => {
  const plan = fixture(false);
  const saved = structuredClone(plan);
  plan.sources[0].powerDbm.nr = 26.54;
  saved.sources[0].powerDbm.nr = 26.54;
  const config = { floorId, carrierId: band.id, sectorId: "sector-1",
    mounts: parseDasMounts("12,2"), target: { min: 10, max: 15 } };
  assert.deepEqual(dasLayoutAlternatives(plan, config), []);
  const alternatives = dasLayoutAlternatives(plan, { ...config, equipmentMounts: parseDasMounts("2,2") });
  const selected = alternatives.find(({ plan }) => plan.sources.some((part) => part.partId === "cp0642-15"));
  assert.ok(selected);
  assert.deepEqual(plan, saved);
  const floorBoq = dasFloorBoq(selected.plan, floorId);
  assert.equal(floorBoq.find(({ group }) => group === "terminations").qty, 1);
  assert.equal(floorBoq.find(({ group }) => group === "jumpers").qty, 1);
  assert.equal(selected.plan.cellular.cables.at(-1).port, "tap");
  const power = dasFloorPowerComparison(plan, selected.plan, floorId, band.id)[0].optimizedEirpDbm;
  assert.ok(power >= 10 && power <= 15);
});

test("a generated splitter serves more than one antenna from the same physical feed", () => {
  const plan = fixture(false);
  plan.sources[0].powerDbm.nr = 16.5;
  const config = { floorId, carrierId: band.id, sectorId: "sector-1", equipmentMounts: parseDasMounts("2,2"),
    target: { min: 10, max: 15 } };
  const start = dasLayoutAlternatives(plan, { ...config, mounts: parseDasMounts("12,2") })
    .find(({ plan }) => plan.sources.some((item) => item.partId === "s2"));
  assert.ok(start);
  const next = dasLayoutAlternatives(start.plan, { ...config, mounts: parseDasMounts("17,2") })
    .find((candidate) => candidate.addedParts === 0);
  assert.ok(next);
  const splitter = next.plan.sources.find((item) => item.partId === "s2");
  assert.deepEqual(next.plan.cellular.cables.filter((edge) => edge.from === splitter.id).map((edge) => edge.port).sort(), ["out1", "out2"]);
  assert.equal(dasFloorBoq(next.plan, floorId).some(({ group }) => group === "terminations"), false);
});

test("approved legacy-imported parts produce a coupler and splitter feeding multiple antennas in one candidate", () => {
  const plan = fixture(false);
  plan.sources[0].powerDbm.nr = 28;
  const imported = partsFromRows(parseCsv(`type,model,ways,insertion_loss_db,coupling_db,through_loss_db,freq_min_mhz,freq_max_mhz,connector,max_power_w
splitter,DIST-A,2,3.5,,,698,3800,N female,100
coupler,TAP-A,,,15,0.5,698,3800,N female,100
coupler,LOW-BAND,,,15,0.5,698,2700,N female,100
coupler,WRONG-CONNECTOR,,,15,0.5,698,3800,4.3-10 female,100
`));
  assert.deepEqual(imported.errors, []);
  plan.cellular = addImportedParts(plan.cellular, imported.parts);
  plan.cellular.optimizationParts = {
    mode: "approved", antennas: [newAntennaFields(plan).antennaModelId],
    splitters: Object.keys(imported.parts.splitters), couplers: Object.keys(imported.parts.couplers),
    cables: ["1/2", "jumper"],
  };
  const opts = { floorId, carrierId: band.id, sectorId: "sector-1", equipmentMounts: parseDasMounts("2,2"),
    mounts: parseDasMounts("8,2\n10,2"), target: { min: 10, max: 15 } };
  const candidates = dasLayoutAlternatives(plan, opts);
  const grouped = candidates.find((candidate) => candidate.antennaIds?.length === 2 && candidate.addedParts === 2);
  assert.ok(grouped);
  const passiveIds = grouped.plan.sources.filter((part) => ["splitter", "coupler"].includes(part.dasType)).map((part) => part.partId);
  assert.deepEqual(passiveIds, ["imp-co-tap-a", "imp-sp-dist-a"]);
  assert.ok(candidates.every(({ plan }) => plan.sources.every((part) =>
    !part.partId || passiveIds.includes(part.partId))));
  assert.ok(grouped.plan.cellular.cables.every((cable) => plan.cellular.optimizationParts.cables.includes(cable.cableId)));
  assert.ok(dasFloorPowerComparison(plan, grouped.plan, floorId, band.id)
    .every((antenna) => antenna.optimizedEirpDbm >= 10 && antenna.optimizedEirpDbm <= 15));
  plan.cellular.optimizationParts.couplers = [];
  assert.deepEqual(dasLayoutAlternatives(plan, opts), []);
});

test("power refinement reuses approved cable types and preserves the antenna EIRP range", () => {
  const plan = fixture();
  const antenna = plan.sources.find(({ id }) => id === "a1");
  antenna.optimizedAntenna = true;
  plan.sources[0].powerDbm.nr = 11.5;
  plan.cellular.optimizationParts = {
    mode: "approved", antennas: [antenna.antennaModelId], splitters: [], couplers: [], cables: ["1/2", "7/8"],
  };
  const opts = { floorId, carrierId: band.id, sectorId: "sector-1", refinementOnly: true,
    mounts: parseDasMounts("12,2"), target: { min: 10, max: 15 } };
  const [balance] = dasLayoutAlternatives(plan, opts);
  assert.ok(balance.powerIncrease > 0);
  assert.equal(balance.plan.cellular.cables[0].cableId, "7/8");
  assert.equal(plan.cellular.cables[0].cableId, "1/2");
  assert.ok(dasFloorPowerComparison(plan, balance.plan, floorId, band.id)[0].optimizedEirpDbm <= 15);
  plan.cellular.optimizationParts.cables = ["1/2"];
  assert.deepEqual(dasLayoutAlternatives(plan, opts), []);
});

test("fresh floor seed preserves locked branches and upstream feeds for other floors", () => {
  const plan = fixture();
  plan.sources.push({ id: "next-floor", floorId: "another-floor", kind: "das", dasType: "riser" },
    { id: "trunk", floorId, kind: "das", dasType: "coupler" });
  plan.cellular.cables.push({ id: "trunk-input", from: "bts", to: "trunk" },
    { id: "trunk-output", from: "trunk", to: "next-floor" });
  assert.deepEqual(dasFloorSeed(plan, floorId).sources.map((item) => item.id), ["bts", "next-floor", "trunk"]);
  plan.cellular.cables[0].locked = true;
  assert.equal(dasFloorSeed(plan, floorId).cellular.cables.length, 3);
});

test("a port loss matrix distinguishes asymmetric outputs and rejects missing frequency data", () => {
  const part = { name: "Asymmetric splitter", portLosses: { in: {
    out1: 3, out2: [{ freqMHz: 2300, loss: 5 }, { freqMHz: 3500, loss: 6 }],
  } } };
  assert.equal(passivePortLossDb(part, "splitter", "in", "out1", 3500), 3);
  assert.equal(passivePortLossDb(part, "splitter", "in", "out2", 3500), 6);
  assert.throws(() => passivePortLossDb(part, "splitter", "in", "out2", 3800), /no datasheet loss/);
  assert.throws(() => passivePortLossDb(part, "splitter", "in", "out3", 3500), /no loss data/);
});

test("coverage and point agreement use paired positions and the same receiver exclusions", () => {
  const plan = fixture();
  plan.rooms.push({ id: "void", floorId, shape: "rectangle", x: 7, z: 1, width: 2, depth: 2, receiverGrid: "excluded" });
  const map = { xCentersM: [2, 4, 8], zCentersM: [2], cellSizeM: 1, bestDbm: [[-84, -85.5, -90]] };
  const alternative = { ...map, bestDbm: [[-83.5, -83, -70]] };
  const result = dasPredictionComparison(plan, floorId, map, alternative, { metric: "rsrp", threshold: -85 });
  assert.equal(result.manual.coveredPct, 50);
  assert.equal(result.optimized.coveredPct, 100);
  assert.equal(result.agreementPct, 50);
});
