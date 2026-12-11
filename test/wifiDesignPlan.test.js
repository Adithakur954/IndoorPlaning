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
const assertLinesAvoidBoxes = (diagram) => {
  for (const edge of diagram.edges) for (const segment of axisSegments(edge.path)) for (const node of diagram.nodes) {
    const horizontal = segment.y1 === segment.y2 && segment.y1 > node.y + 0.1 && segment.y1 < node.y + node.h - 0.1
      && Math.min(Math.max(segment.x1, segment.x2), node.x + node.w) - Math.max(Math.min(segment.x1, segment.x2), node.x) > 0.1;
    const vertical = segment.x1 === segment.x2 && segment.x1 > node.x + 0.1 && segment.x1 < node.x + node.w - 0.1
      && Math.min(Math.max(segment.y1, segment.y2), node.y + node.h) - Math.max(Math.min(segment.y1, segment.y2), node.y) > 0.1;
    assert.equal(horizontal || vertical, false, `${edge.id} passes through ${node.key}`);
  }
};
const assertLabelsClear = (diagram) => {
  const labels = diagram.edges.map((edge) => ({ edge, left: edge.labelX - edge.label.length * 2.8, right: edge.labelX + edge.label.length * 2.8, top: edge.labelY - 10, bottom: edge.labelY + 2 }));
  for (const label of labels) {
    assert.ok(label.left >= 132, `${label.edge.id} label stays out of floor header`);
    for (const node of diagram.nodes) {
      const overlap = label.left < node.x + node.w && label.right > node.x && label.top < node.y + node.h && label.bottom > node.y;
      assert.equal(overlap, false, `${label.edge.id} label overlaps ${node.key}`);
    }
  }
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const a = labels[i], b = labels[j];
    const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    assert.equal(overlap, false, `${a.edge.id} label overlaps ${b.edge.id}`);
  }
};
const multiApPlan = ({ rackFloor = "f1", apFloor = "f2", count = 1, floorCount = 2 } = {}) => {
  const floors = [
    { id: "f1", name: "Ground Floor", elevation: 0 },
    { id: "f2", name: "Level 1", elevation: 4 },
    { id: "f3", name: "Level 2", elevation: 8 },
    { id: "f4", name: "Roof", elevation: 12 },
  ].slice(0, floorCount);
  const plan = { floors, sources: [], cabling: { racks: [{ id: "rack1", name: "Network Rack", floorId: rackFloor }], risers: [{ id: "rise1", name: "Main Riser", floorIds: floors.map((f) => f.id) }] } };
  plan.sources = Array.from({ length: count }, (_, i) => ({ id: `ap-${i + 1}`, kind: "wifi", floorId: apFloor, name: `AP-${String(i + 1).padStart(2, "0")}` }));
  const runs = plan.sources.map((ap, i) => ({ apId: ap.id, apName: ap.name, floorId: apFloor, rackId: "rack1", riserId: rackFloor === apFloor ? null : "rise1", cableName: "Cat6A", permanentLinkM: 35 + i, check: "ok", portPowerW: 17 }));
  const design = { runs, racks: [{ rackId: "rack1", switches: 1, patchPanels: 2, apCount: count, poeAllocatedW: count * 17 }], riserUse: [{ id: "rise1", cables: count }] };
  return { plan, design };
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
  const apPath = diagram.edges.filter((edge) => edge.apIds.includes("ap1"));
  assert.ok(apPath.some((edge) => edge.segment === "rack-to-riser-trunk"));
  assert.ok(apPath.some((edge) => edge.segment === "between-floors-trunk" && edge.crossFloor));
  assert.ok(apPath.some((edge) => edge.segment === "riser-branch-trunk"));
  assert.ok(apPath.some((edge) => edge.kind === "branch" && edge.label === "62.0 m"));
  assert.ok(!diagram.edges.some((edge) => edge.from === "rack:rack1" && edge.to === "ap:ap1"), "cross-floor path never skips the riser");
  assert.equal(diagram.edges.filter((edge) => edge.kind === "trunk" && edge.segment === "between-floors-trunk")[0].label, "6 cables");
  assert.equal(diagram.edges.filter((edge) => edge.kind === "branch").length, 6);
  assert.ok(diagram.svg.includes('data-wifi-cable-ids="ap1,ap2,ap3,ap4,ap5,ap6"'));
  assertLinesAvoidBoxes(diagram);
  assertLabelsClear(diagram);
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

test("same-floor Wi-Fi cables share one count-labelled trunk and separate AP branches", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f2", apFloor: "f2", count: 5 });
  const diagram = buildWifiBuildingSvg({ plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers });
  const trunk = diagram.edges.find((edge) => edge.segment === "same-floor-trunk");
  const branches = diagram.edges.filter((edge) => edge.kind === "branch");
  assert.equal(trunk.label, "5 cables");
  assert.equal(branches.length, 5);
  assert.ok(branches.every((edge) => edge.segment === "same-floor-branch" && /^\d+\.\d m$/.test(edge.label)));
  assertLinesAvoidBoxes(diagram);
  assertLabelsClear(diagram);
  const selected = buildWifiBuildingSvg({ plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers, selected: { type: "ap", id: "ap-1" } });
  assert.ok(selected.svg.includes('data-wifi-edge-id="trunk:same:rack1:f2"'));
  assert.match(selected.svg, /data-wifi-edge-id="branch:ap-1"[^>]*opacity="1"/);
  assert.match(selected.svg, /data-wifi-edge-id="branch:ap-2"[^>]*opacity="0\.18"/);
});

test("cross-floor cable trunks route through a riser with the rack above the AP floor", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f2", apFloor: "f1", count: 3 });
  const diagram = buildWifiBuildingSvg({ plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.deepEqual(diagram.bands.map((band) => band.floorId), ["f2", "f1"]);
  assert.ok(diagram.edges.some((edge) => edge.segment === "between-floors-trunk" && edge.label === "3 cables"));
  assert.equal(diagram.edges.filter((edge) => edge.kind === "branch").length, 3);
  assertLinesAvoidBoxes(diagram);
  assertLabelsClear(diagram);
});

test("40 Wi-Fi AP branches keep their length labels separated from each other and the boxes", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f2", apFloor: "f2", count: 40 });
  const diagram = buildWifiBuildingSvg({ plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.equal(diagram.edges.filter((edge) => edge.kind === "trunk").length, 1);
  assert.equal(diagram.edges.find((edge) => edge.kind === "trunk").label, "40 cables");
  assert.equal(diagram.edges.filter((edge) => edge.kind === "branch").length, 40);
  assert.equal(new Set(diagram.edges.filter((edge) => edge.kind === "branch").map((edge) => edge.apId)).size, 40);
  assert.ok(diagram.bands.find((band) => band.floorId === "f2").height > 3000);
  assertLinesAvoidBoxes(diagram);
  assertLabelsClear(diagram);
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
