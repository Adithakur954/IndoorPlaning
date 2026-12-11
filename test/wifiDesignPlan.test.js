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
const axisSegments = (path) => {
  const commands = [...path.matchAll(/[MHV](-?\d+(?:\.\d+)?),?(-?\d+(?:\.\d+)?)?/g)];
  let x = 0, y = 0;
  return commands.flatMap((match) => {
    const command = match[0][0], a = Number(match[1]), b = match[2] == null ? null : Number(match[2]);
    const nx = command === "M" || command === "H" ? a : x;
    const ny = command === "M" ? b : command === "V" ? a : y;
    const segment = command === "M" ? [] : [{ x1: x, y1: y, x2: nx, y2: ny }];
    x = nx; y = ny;
    return segment;
  });
};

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

test("all-floor Wi-Fi diagram uses cellular boxes and routes every cable through risers", () => {
  const plan = planFixture();
  const moreAps = Array.from({ length: 5 }, (_, i) => ({ id: `ap${i + 2}`, kind: "wifi", floorId: "f2", name: `AP-${i + 2}` }));
  const manyRuns = [...designFixture.runs, ...moreAps.map((ap) => ({ ...designFixture.runs[0], apId: ap.id, apName: ap.name }))];
  const diagram = buildWifiBuildingSvg({ plan: { ...plan, sources: [...plan.sources, ...moreAps] }, design: { ...designFixture, runs: manyRuns }, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.deepEqual(diagram.bands.map((band) => band.floorId), ["f2", "f1"]);
  for (const type of ["ap", "riser", "rack"]) assert.ok(diagram.nodes.some((node) => node.type === type), `has ${type}`);
  assert.ok(diagram.nodes.every((node) => ["ap", "riser", "rack"].includes(node.type)));
  const rack = diagram.nodes.find((node) => node.type === "rack");
  assert.deepEqual(rack.detailLines, ["Switches: 1", "Patch panels: 1"]);
  const apPath = diagram.edges.filter((edge) => edge.apId === "ap1");
  assert.deepEqual(apPath.map((edge) => edge.segment).sort(), ["between-floors", "rack-to-riser", "riser-to-ap"].sort());
  assert.ok(!apPath.some((edge) => edge.from === "rack:rack1" && edge.to === "ap:ap1"), "cross-floor path never skips the riser");
  assert.ok(apPath.some((edge) => edge.label === "62.0 m"));
  assert.ok(apPath.find((edge) => edge.segment === "between-floors").crossFloor);
  const linePaths = diagram.edges.map((edge) => edge.path);
  assert.equal(new Set(linePaths).size, linePaths.length, "each cable segment gets a separate line path");
  for (let i = 0; i < diagram.edges.length; i++) for (let j = i + 1; j < diagram.edges.length; j++) {
    if (diagram.edges[i].apId === diagram.edges[j].apId) continue;
    for (const a of axisSegments(diagram.edges[i].path)) for (const b of axisSegments(diagram.edges[j].path)) {
      const horizontal = a.y1 === a.y2 && b.y1 === b.y2 && a.y1 === b.y1;
      const vertical = a.x1 === a.x2 && b.x1 === b.x2 && a.x1 === b.x1;
      if (horizontal) assert.ok(Math.min(Math.max(a.x1, a.x2), Math.max(b.x1, b.x2)) <= Math.max(Math.min(a.x1, a.x2), Math.min(b.x1, b.x2)), "different cables do not share horizontal lanes");
      if (vertical) assert.ok(Math.min(Math.max(a.y1, a.y2), Math.max(b.y1, b.y2)) <= Math.max(Math.min(a.y1, a.y2), Math.min(b.y1, b.y2)), "different cables do not share vertical lanes");
    }
  }
  for (const band of diagram.bands) assert.ok(band.height >= 112);
  for (const band of diagram.bands) {
    const nodes = diagram.nodes.filter((node) => node.floorId === band.floorId);
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      const overlap = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlap, false, `${a.key} overlaps ${b.key}`);
    }
  }
});

test("legacy cable and riser positions remain safe; new riser positions can be floor-scoped", () => {
  const plan = { ...planFixture(), wifiDesignPlan: { version: 1, pos: {
    "ap:ap1": { floorId: "f2", x: 970, dy: 75 },
    "cable:ap1": { floorId: "f2", x: 780, dy: 75 },
    "riser:rise1": { floorId: "f1", x: 400, dy: 64 },
  }, hidden: [], hiddenCables: ["cable:ap1"] } };
  const loaded = cleanWifiDesignPlan(plan).wifiDesignPlan;
  assert.deepEqual(loaded.pos["cable:ap1"], { floorId: "f2", x: 780, dy: 75 });
  assert.deepEqual(loaded.pos["riser:rise1"], { floorId: "f1", x: 400, dy: 64 });
  const moved = withWifiDesignPosition(plan, "riser:rise1@f2", { floorId: "f2", x: 520, dy: 88 });
  assert.deepEqual(cleanWifiDesignPlan(moved).wifiDesignPlan.pos["riser:rise1@f2"], { floorId: "f2", x: 520, dy: 88 });
});

test("missing cross-floor riser data never falls back to a direct rack-to-AP cable", () => {
  const plan = planFixture();
  const run = { ...designFixture.runs[0], riserId: null };
  const diagram = buildWifiBuildingSvg({ plan, design: { ...designFixture, runs: [run] }, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.equal(diagram.edges.length, 0);
  assert.ok(diagram.nodes.some((node) => node.type === "rack"));
  assert.ok(diagram.nodes.some((node) => node.type === "ap"));
  assert.doesNotMatch(diagram.svg, /data-wifi-type="cable"/);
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
