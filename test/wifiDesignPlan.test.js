import test from "node:test";
import assert from "node:assert/strict";
import { buildWifiBuildingSvg } from "../src/infra/wifi/buildingSvg.js";
import { currentWifiDesignPlan, cleanWifiDesignPlan, withWifiDesignPosition, withWifiDesignVisibility } from "../src/infra/wifi/wifiDesignPlanView.js";
import { duplicateFloor } from "../src/utils/duplicateFloor.js";
import { migratePlan } from "../src/utils/planSchema.js";

const planFixture = () => ({
  floors: [{ id: "f1", name: "Ground", elevation: 0 }, { id: "f2", name: "First", elevation: 3 }],
  sources: [{ id: "ap1", kind: "wifi", floorId: "f2", name: "AP-1" }],
  cabling: { racks: [{ id: "rack1", name: "IDF", floorId: "f1" }], risers: [{ id: "rise1", name: "Riser A", floorIds: ["f1", "f2"] }] },
});
const designFixture = { runs: [{ apId: "ap1", apName: "AP-1", floorId: "f2", rackId: "rack1", riserId: "rise1", cableName: "Cat6", permanentLinkM: 62, check: "near limit", portPowerW: 17 }], racks: [{ rackId: "rack1", switches: 1, patchPanels: 1, apCount: 1, poeAllocatedW: 17 }], riserUse: [{ id: "rise1", cables: 1 }] };

test("wifi design places stay presentation-only and floor-relative through save migration", () => {
  const base = planFixture();
  const placed = withWifiDesignPosition(base, "ap:ap1", { floorId: "f2", x: 1000, dy: 96 });
  assert.equal(placed.sources[0].floorId, "f2");
  assert.deepEqual(placed.wifiDesignPlan.pos["ap:ap1"], { floorId: "f2", x: 1000, dy: 96 });
  const loaded = migratePlan(placed).plan;
  assert.deepEqual(loaded.wifiDesignPlan.pos["ap:ap1"], placed.wifiDesignPlan.pos["ap:ap1"]);
});

test("cleaner prunes wifi layout references for deleted floors and components", () => {
  const plan = { ...planFixture(), wifiDesignPlan: { version: 1, pos: { "ap:ap1": { floorId: "f2", x: 900, dy: 80 }, "rack:rack1": { floorId: "f1", x: 200, dy: 50 } }, hidden: ["ap:ap1", "rack:rack1"], hiddenCables: ["ap1"] } };
  const removed = { ...plan, floors: [plan.floors[0]], sources: [], cabling: { ...plan.cabling, racks: [] } };
  const cleaned = cleanWifiDesignPlan(removed).wifiDesignPlan;
  assert.deepEqual(cleaned.pos, {});
  assert.deepEqual(cleaned.hidden, []);
  assert.deepEqual(cleaned.hiddenCables, []);
});

test("duplicating a floor remaps AP positions and visibility to the copied AP id", () => {
  const source = { ...planFixture(), wifiDesignPlan: { version: 1, pos: { "ap:ap1": { floorId: "f2", x: 970, dy: 75 }, "cable:ap1": { floorId: "f2", x: 780, dy: 75 } }, hidden: ["ap:ap1"], hiddenCables: ["cable:ap1"] } };
  let n = 0;
  const copied = duplicateFloor(source, "f2", { id: "f3", name: "Second", elevation: 6, building: false, components: true, image: false }, () => `new-${++n}`);
  assert.equal(copied.sources.at(-1).id, "new-1");
  assert.deepEqual(copied.wifiDesignPlan.pos["ap:new-1"], { floorId: "f3", x: 970, dy: 75 });
  assert.deepEqual(copied.wifiDesignPlan.pos["cable:new-1"], { floorId: "f3", x: 780, dy: 75 });
  assert.ok(copied.wifiDesignPlan.hidden.includes("ap:new-1"));
  assert.ok(copied.wifiDesignPlan.hiddenCables.includes("cable:new-1"));
});

test("all-floor Wi-Fi diagram has top-first bands, selectable path nodes, cable lanes, and dynamic height", () => {
  const plan = planFixture();
  const moreAps = Array.from({ length: 5 }, (_, i) => ({ id: `ap${i + 2}`, kind: "wifi", floorId: "f2", name: `AP-${i + 2}` }));
  const manyRuns = [...designFixture.runs, ...moreAps.map((ap) => ({ ...designFixture.runs[0], apId: ap.id, apName: ap.name }))];
  const diagram = buildWifiBuildingSvg({ plan: { ...plan, sources: [...plan.sources, ...moreAps] }, design: { ...designFixture, runs: manyRuns }, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.deepEqual(diagram.bands.map((band) => band.floorId), ["f2", "f1"]);
  for (const type of ["ap", "cable", "riser", "patchPanel", "switch", "rack"]) assert.ok(diagram.nodes.some((node) => node.type === type), `has ${type}`);
  assert.ok(diagram.edges.some((edge) => edge.id === "riser-rack:ap1"));
  const cableLanes = diagram.nodes.filter((node) => node.type === "cable").map((node) => node.y);
  assert.equal(new Set(cableLanes).size, cableLanes.length);
  for (const band of diagram.bands) assert.ok(band.height >= 52 + 5 * 58 || band.floorId === "f1");
  for (const band of diagram.bands) {
    const nodes = diagram.nodes.filter((node) => node.floorId === band.floorId);
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `${a.key} overlaps ${b.key}`);
    }
  }
});

test("all-floor Wi-Fi diagram keeps an empty band for every floor before equipment is added", () => {
  const plan = { floors: [{ id: "l1", name: "Ground", elevation: 0 }, { id: "l2", name: "Level 2", elevation: 3 }, { id: "l3", name: "Terrace", elevation: 6 }], sources: [] };
  const diagram = buildWifiBuildingSvg({ plan, design: { runs: [], racks: [], riserUse: [] } });
  assert.deepEqual(diagram.bands.map((band) => band.floorId), ["l3", "l2", "l1"]);
  assert.equal(diagram.nodes.length, 0);
  for (const band of diagram.bands) assert.ok(band.height > 90);
  for (const floor of plan.floors) assert.match(diagram.svg, new RegExp(`>${floor.name}<`));
});

test("visibility changes are isolated to wifi design presentation state", () => {
  const plan = planFixture();
  const hidden = withWifiDesignVisibility(plan, { hide: ["ap:ap1"], hideCables: ["ap1"] });
  assert.deepEqual(hidden.sources, plan.sources);
  assert.deepEqual(currentWifiDesignPlan(hidden).hidden, ["ap:ap1"]);
  assert.deepEqual(currentWifiDesignPlan(hidden).hiddenCables, ["cable:ap1"]);
  assert.deepEqual(currentWifiDesignPlan(withWifiDesignVisibility(hidden, { showAll: true })).hidden, []);
});
