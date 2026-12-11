import test from "node:test";
import assert from "node:assert/strict";
import { buildWifiBuildingSvg } from "../src/infra/wifi/buildingSvg.js";
import { currentWifiDesignPlan, cleanWifiDesignPlan, withWifiDesignPosition, withWifiDesignVisibility } from "../src/infra/wifi/wifiDesignPlanView.js";
import { duplicateFloor } from "../src/utils/duplicateFloor.js";
import { migratePlan } from "../src/utils/planSchema.js";
import { reassignWifiApFloor, wifiFloorMoveWarnings } from "../src/infra/wifi/floorReassignment.js";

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
const routeIsContinuous = (diagram, apId) => {
  const route = diagram.edges.filter((edge) => edge.apIds.includes(apId));
  const segments = route.flatMap((edge) => axisSegments(edge.path));
  if (!segments.length) return false;
  const points = segments.map((segment) => [{ x: segment.x1, y: segment.y1 }, { x: segment.x2, y: segment.y2 }]);
  const key = (p) => `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`;
  const graph = new Map();
  const connect = (a, b) => {
    const ka = key(a), kb = key(b);
    if (!graph.has(ka)) graph.set(ka, new Set());
    if (!graph.has(kb)) graph.set(kb, new Set());
    graph.get(ka).add(kb); graph.get(kb).add(ka);
  };
  const onSegment = (p, segment) => segment.x1 === segment.x2
    ? p.x === segment.x1 && p.y >= Math.min(segment.y1, segment.y2) && p.y <= Math.max(segment.y1, segment.y2)
    : p.y === segment.y1 && p.x >= Math.min(segment.x1, segment.x2) && p.x <= Math.max(segment.x1, segment.x2);
  const all = new Set(points.flat().map(key));
  segments.forEach((segment, i) => segments.slice(i + 1).forEach((other) => {
    const a = { x: segment.x1, y: segment.y1 }, b = { x: segment.x2, y: segment.y2 };
    const c = { x: other.x1, y: other.y1 }, d = { x: other.x2, y: other.y2 };
    if (segment.x1 === segment.x2 && other.y1 === other.y2) {
      const p = { x: segment.x1, y: other.y1 };
      if (onSegment(p, segment) && onSegment(p, other)) all.add(key(p));
    } else if (segment.y1 === segment.y2 && other.x1 === other.x2) {
      const p = { x: other.x1, y: segment.y1 };
      if (onSegment(p, segment) && onSegment(p, other)) all.add(key(p));
    }
    if (key(a) === key(c) || key(a) === key(d)) all.add(key(a));
    if (key(b) === key(c) || key(b) === key(d)) all.add(key(b));
  }));
  segments.forEach((segment) => {
    const on = [...all].map((value) => { const [x, y] = value.split(",").map(Number); return { x, y }; }).filter((p) => onSegment(p, segment));
    on.sort((a, b) => segment.x1 === segment.x2 ? a.y - b.y : a.x - b.x);
    for (let i = 1; i < on.length; i++) connect(on[i - 1], on[i]);
  });
  const rackId = route.find((edge) => edge.run)?.run.rackId;
  const rack = diagram.nodes.find((node) => node.type === "rack" && node.id === rackId);
  const ap = diagram.nodes.find((node) => node.type === "ap" && node.id === apId);
  if (!rack || !ap) return false;
  const boundaryPoints = (node) => [...all].filter((value) => {
    const [x, y] = value.split(",").map(Number);
    return x >= node.x - .01 && x <= node.x + node.w + .01 && y >= node.y - .01 && y <= node.y + node.h + .01
      && (Math.abs(x - node.x) < .01 || Math.abs(x - (node.x + node.w)) < .01 || Math.abs(y - node.y) < .01 || Math.abs(y - (node.y + node.h)) < .01);
  });
  for (const node of diagram.nodes) {
    const boundary = boundaryPoints(node);
    const point = (value) => { const [x, y] = value.split(",").map(Number); return { x, y }; };
    for (let i = 1; i < boundary.length; i++) connect(point(boundary[i - 1]), point(boundary[i]));
  }
  const starts = boundaryPoints(rack), targets = new Set(boundaryPoints(ap));
  const seen = new Set(starts), pending = [...starts];
  while (pending.length) {
    const at = pending.pop();
    if (targets.has(at)) return true;
    for (const next of graph.get(at) || []) if (!seen.has(next)) { seen.add(next); pending.push(next); }
  }
  return false;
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
    for (const edge of diagram.edges) for (const segment of axisSegments(edge.path)) {
      const horizontalCrosses = segment.y1 === segment.y2 && segment.y1 > label.top && segment.y1 < label.bottom
        && Math.min(Math.max(segment.x1, segment.x2), label.right) - Math.max(Math.min(segment.x1, segment.x2), label.left) > 0.1;
      const verticalCrosses = segment.x1 === segment.x2 && segment.x1 > label.left && segment.x1 < label.right
        && Math.min(Math.max(segment.y1, segment.y2), label.bottom) - Math.max(Math.min(segment.y1, segment.y2), label.top) > 0.1;
      assert.equal(horizontalCrosses || verticalCrosses, false, `${edge.id} wire passes through ${label.edge.id} label`);
    }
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

test("moving a Wi-Fi AP to another floor preserves identity and plan coordinates in one source update", () => {
  const source = { ...planFixture(), sources: [{ id: "ap1", kind: "wifi", floorId: "f1", name: "GF-AP-04", modelId: "ap-model", x: 12.5, z: 7.25 }], wifiDesignPlan: { version: 1, pos: { "ap:ap1": { floorId: "f1", x: 800, dy: 50 }, "rack:rack1": { floorId: "f1", x: 900, dy: 30 } } } };
  const moved = reassignWifiApFloor(source, "ap1", "f2");
  assert.equal(moved.changed, true);
  assert.deepEqual(moved.plan.sources[0], { id: "ap1", kind: "wifi", floorId: "f2", name: "GF-AP-04", modelId: "ap-model", x: 12.5, z: 7.25 });
  assert.deepEqual(moved.plan.wifiDesignPlan.apOrder.f2, ["ap1"]);
  assert.equal(moved.plan.wifiDesignPlan.pos["ap:ap1"], undefined, "old floor-specific drawing position is removed");
  assert.deepEqual(moved.plan.wifiDesignPlan.pos["rack:rack1"], { floorId: "f1", x: 900, dy: 30 }, "other drawing positions remain intact");
  assert.equal(reassignWifiApFloor(moved.plan, "missing", "f2").problem, "That access point is not in the project.");
  assert.equal(reassignWifiApFloor(moved.plan, "ap1", "missing").problem, "Choose an existing floor.");
});

test("Wi-Fi floor reassignment review flags placement, route, length, rack and manual-route changes", () => {
  const plan = {
    ...planFixture(),
    sources: [{ id: "ap1", kind: "wifi", floorId: "f2", name: "GF-AP-04", x: 100, z: 100 }],
    rooms: [{ id: "r1", floorId: "f2", points: [{ x: 0, z: 0 }, { x: 5, z: 0 }, { x: 5, z: 5 }, { x: 0, z: 5 }] }],
    cabling: { ...planFixture().cabling, pathway: { routeEdits: { ap1: { waypoints: [{ x: 3, z: 3 }] } } } },
  };
  const warnings = wifiFloorMoveWarnings(plan, "ap1", [{ apId: "ap1", rackId: "rack-old", riserId: "rise-old" }, { apId: "ap2", apName: "AP-2", rackId: "rack1", riserId: "rise1", permanentLinkM: 32 }], {
    runs: [{ apId: "ap1", apName: "GF-AP-04", rackId: "rack-new", riserId: "rise-new", check: "too long", permanentLinkM: 103.4 }, { apId: "ap2", apName: "AP-2", rackId: "rack1", riserId: "rise1", permanentLinkM: 45, check: "ok" }],
    violations: [{ item: "GF-AP-04", message: "the edited route cannot be followed (a waypoint cannot be reached)" }],
  });
  assert.ok(warnings.some((message) => /outside every room/.test(message)));
  assert.ok(warnings.some((message) => /too long/.test(message)));
  assert.ok(warnings.some((message) => /different rack/.test(message)));
  assert.ok(warnings.some((message) => /riser assignment/.test(message)));
  assert.ok(warnings.some((message) => /Manual route review/.test(message)));
  assert.ok(warnings.some((message) => /Other AP cable routes changed/.test(message)));
  assert.ok(wifiFloorMoveWarnings(plan, "ap1", null, { runs: [], violations: [] }).some((message) => /No cable route to a rack/.test(message)));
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
  const rackFloorRiser = diagram.nodes.find((node) => node.type === "riser" && node.floorId === "f1");
  assert.equal(rack.x + rack.w + 18, rackFloorRiser.x, "riser sits immediately beside the rack");
  assert.equal(rackFloorRiser.y, rack.y);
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
  const trunk = diagram.edges.find((edge) => edge.segment === "ap-column-trunk");
  const branches = diagram.edges.filter((edge) => edge.kind === "branch");
  assert.equal(trunk.label, "5 cables");
  assert.equal(branches.length, 5);
  assert.ok(branches.every((edge) => edge.segment === "ap-column-branch" && /^\d+\.\d m$/.test(edge.label)));
  assert.equal(trunk.runs.length, branches.length, "the trunk cable count matches the visible AP branches");
  assertLinesAvoidBoxes(diagram);
  assertLabelsClear(diagram);
  const selected = buildWifiBuildingSvg({ plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers, selected: { type: "ap", id: "ap-1" } });
  assert.ok(selected.svg.includes('data-wifi-edge-id="trunk:ap-column:f2"'));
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

test("every AP route stays continuous when APs reorder above or below their slots", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f1", apFloor: "f2", count: 3 });
  const args = { plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers };
  const baseline = buildWifiBuildingSvg(args);
  for (const run of design.runs) assert.ok(routeIsContinuous(baseline, run.apId), `${run.apId} starts at rack and reaches its AP`);
  for (const [label, slotIndex] of [["above", 0], ["below", 2]]) {
    const moved = buildWifiBuildingSvg({ ...args, dragPosition: { key: "ap:ap-3", floorId: "f2", slotIndex } });
    assert.ok(routeIsContinuous(moved, "ap-3"), `AP route stays continuous when reordered ${label}`);
    assertLinesAvoidBoxes(moved);
    const positions = moved.nodes.filter((node) => node.type === "ap").map((node) => node.x);
    assert.equal(new Set(positions).size, 1, "reordering never changes the AP column");
  }
});

test("unobstructed AP cable branches use direct runs instead of looping around the whole floor", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f1", apFloor: "f2", count: 5 });
  const wifiDesignPlan = { version: 1, pos: {
    "ap:ap-1": { floorId: "f2", x: 311, dy: 300 },
    "ap:ap-2": { floorId: "f2", x: 477, dy: 260 },
    "ap:ap-3": { floorId: "f2", x: 598, dy: 420 },
    "ap:ap-4": { floorId: "f2", x: 881, dy: 140 },
    "ap:ap-5": { floorId: "f2", x: 598, dy: 500 },
  } };
  const savedPlan = { ...plan, wifiDesignPlan };
  const diagram = buildWifiBuildingSvg({ plan: savedPlan, design, racks: plan.cabling.racks, risers: plan.cabling.risers, selected: { type: "ap", id: "ap-4" } });
  const branch = diagram.edges.find((edge) => edge.id === "branch:ap-4");
  const apColumn = diagram.edges.find((edge) => edge.id === "trunk:ap-column:f2");
  assert.ok(branch);
  assert.ok(apColumn);
  assert.match(branch.path, /^M-?\d+(?:\.\d+)?,\d+(?:\.\d+)? H-?\d+(?:\.\d+)?$/);
  const apCenters = diagram.nodes.filter((node) => node.type === "ap" && node.floorId === "f2").map((node) => node.y + node.h / 2);
  const trunkYs = axisSegments(apColumn.path).flatMap((segment) => [segment.y1, segment.y2]);
  assert.equal(Math.min(...trunkYs), Math.min(...apCenters), "shared AP trunk starts at the first AP branch");
  assert.equal(Math.max(...trunkYs), Math.max(...apCenters), "shared AP trunk ends at the last AP branch instead of looping to the floor bottom");
  assertLinesAvoidBoxes(diagram);
  assertLabelsClear(diagram);
});
test("long Wi-Fi component names are ellipsized within their boxes", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f1", apFloor: "f2", count: 1 });
  const longPlan = { ...plan, sources: plan.sources.map((ap) => ({ ...ap, name: "Very Long Access Point Name" })) };
  const longDesign = { ...design, runs: design.runs.map((run) => ({ ...run, portPowerW: 987654321 })) };
  const diagram = buildWifiBuildingSvg({ plan: longPlan, design: longDesign, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.match(diagram.svg, /Very Long Ac…/);
  assert.match(diagram.svg, /987654321 W …/);
});

test("40 Wi-Fi AP branches keep their length labels separated from each other and the boxes", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f2", apFloor: "f2", count: 40 });
  const diagram = buildWifiBuildingSvg({ plan, design, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.equal(diagram.edges.find((edge) => edge.segment === "ap-column-trunk").label, "40 cables");
  assert.equal(diagram.edges.filter((edge) => edge.kind === "branch").length, 40);
  assert.equal(new Set(diagram.edges.filter((edge) => edge.kind === "branch").map((edge) => edge.apId)).size, 40);
  assert.ok(diagram.bands.find((band) => band.floorId === "f2").height > 2500);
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

test("a routed AP with an invalid riser id uses a valid shared riser instead of losing its wire", () => {
  const plan = planFixture();
  const run = { ...designFixture.runs[0], apId: "GF-AP-04", apName: "GF-AP-04", riserId: "deleted-riser" };
  const withAp = { ...plan, sources: [...plan.sources, { id: "GF-AP-04", kind: "wifi", floorId: "f2", name: "GF-AP-04" }] };
  const diagram = buildWifiBuildingSvg({ plan: withAp, design: { ...designFixture, runs: [run] }, racks: plan.cabling.racks, risers: plan.cabling.risers });
  assert.ok(diagram.edges.some((edge) => edge.kind === "branch" && edge.apId === "GF-AP-04"));
  assert.ok(diagram.edges.some((edge) => edge.apIds.includes("GF-AP-04") && edge.segment === "riser-branch-trunk"));
  assert.ok(diagram.nodes.some((node) => node.type === "rack"));
  assert.ok(diagram.nodes.some((node) => node.type === "ap"));
  assert.equal(diagram.edges.find((edge) => edge.segment === "ap-column-trunk").label, "1 cable");
});

test("Wi-Fi saved positions move rack, riser and AP boxes without changing the automatic default layout", () => {
  const { plan, design } = multiApPlan({ rackFloor: "f1", apFloor: "f2", count: 5 });
  const saved = { ...plan, wifiDesignPlan: { version: 1, pos: {
    "ap:ap-1": { floorId: "f2", x: 150, dy: 700 },
    "ap:ap-2": { floorId: "f2", x: 760, dy: 40 },
    "rack:rack1": { floorId: "f1", x: 900, dy: 300 },
    "riser:rise1@f1": { floorId: "f1", x: 1200, dy: 240 },
  }, apOrder: { f2: ["ap-3", "ap-1", "ap-5", "ap-2", "ap-4"] } } };
  const diagram = buildWifiBuildingSvg({ plan: saved, design, racks: saved.cabling.racks, risers: saved.cabling.risers });
  const aps = diagram.nodes.filter((node) => node.type === "ap" && node.floorId === "f2").sort((a, b) => a.y - b.y);
  const risers = diagram.nodes.filter((node) => node.type === "riser");
  const rack = diagram.nodes.find((node) => node.type === "rack" && node.floorId === "f1");
  const rackRiser = risers.find((node) => node.floorId === "f1");
  assert.equal(aps.find((node) => node.id === "ap-1").x, 150);
  assert.ok(aps.filter((node) => node.id !== "ap-1").every((node) => node.x > 700));
  assert.equal(aps.find((node) => node.id === "ap-2").y, diagram.bands.find((band) => band.floorId === "f2").y + 40);
  assert.deepEqual(aps.filter((node) => !["ap-1", "ap-2"].includes(node.id)).map((node) => node.id), ["ap-3", "ap-5", "ap-4"]);
  assertLinesAvoidBoxes(diagram);
  for (const run of design.runs) assert.ok(routeIsContinuous(diagram, run.apId), `${run.apId} remains wired after saved component movement`);
  assert.equal(rack.x, 900);
  assert.equal(rackRiser.x, 1200);
  for (const edge of diagram.edges.filter((item) => item.segment === "between-floors-trunk")) {
    assert.ok(edge.path.includes("H"), "riser routes jog to connect floor-specific drawing positions");
  }
  assert.match(diagram.svg, /data-wifi-type="rack"[^>]*cursor:grab/);
  assert.match(diagram.svg, /data-wifi-type="riser"[^>]*cursor:grab/);

  const preview = buildWifiBuildingSvg({ plan: saved, design, racks: saved.cabling.racks, risers: saved.cabling.risers, dragPosition: { key: "ap:ap-4", type: "ap", floorId: "f2", targetFloorId: "f1", x: 700, y: diagram.bands.find((band) => band.floorId === "f2").y + 24 } });
  const previewAp = preview.nodes.find((node) => node.id === "ap-4");
  assert.equal(previewAp.x, 700);
  assert.equal(previewAp.y, diagram.bands.find((band) => band.floorId === "f2").y + 24);
  assert.match(preview.svg, /stroke="#2563eb"/);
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
