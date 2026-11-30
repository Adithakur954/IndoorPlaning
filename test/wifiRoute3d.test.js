// The Wi-Fi cable as one 3D route (src/infra/wifi/route3d.js): lengths,
// schedule, BoQ and the 3D view all come from it.
import test from "node:test";
import assert from "node:assert/strict";
import { designWifiCabling } from "../src/infra/wifi/design.js";
import { DEFAULT_AP_HEIGHT_M } from "../src/infra/wifi/route3d.js";
import { DEFAULT_WIFI_RULES as R } from "../src/infra/wifi/catalogue.js";

const near = (a, b, tol = 1e-6, label = "") =>
  assert.ok(Math.abs(a - b) <= tol, `${label} expected ${b}, got ${a}`);
const room = (id, floorId, x, z, w, d, h = 3) => ({ id, floorId, name: id, shape: "rectangle", x, z, width: w, depth: d, height: h });
// Two 5 x 6 m rooms; the only door is on the shared wall at z 4..5.
const twoRooms = (sources, extra = {}) => ({
  floors: [{ id: "f1", name: "Level 1", elevation: 0 }],
  rooms: [room("A", "f1", 0, 0, 5, 6), room("B", "f1", 5, 0, 5, 6)],
  doors: [{ id: "d", floorId: "f1", roomId: "A", wallSide: "east", offset: 4, width: 1, height: 2.1 }],
  windows: [],
  interiorWalls: [],
  boundaries: [],
  sources,
  ...extra,
});
const ap = (id, x, z, extra = {}) => ({ id, kind: "wifi", name: id, floorId: "f1", x, z, heightM: 2.5, ...extra });
const rack = { id: "rack1", floorId: "f1", x: 0.75, z: 0.75 };
const cableQty = (design) => design.boq.find((l) => l.partId === "cat6a").qty;
// lengths read back from the route's own points
const segments = (pts) => pts.slice(1).map((p, i) => ({ a: pts[i], b: p }));
const horizontalOf = (pts) =>
  segments(pts).reduce((s, { a, b }) => s + (Math.abs(a.y - b.y) < 1e-9 ? Math.hypot(b.x - a.x, b.z - a.z) : 0), 0);
const lengthOf = (pts) => segments(pts).reduce((s, { a, b }) => s + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), 0);

test("horizontal run: rack port -> tray -> AP, lengths from the same route, estimated heights flagged", () => {
  const design = designWifiCabling({ plan: twoRooms([ap("ap1", 9.25, 0.75)]), racks: [rack] });
  const run = design.runs[0];
  const pts = run.route3d.points;
  // the route the router measured: 15.5 m along the tray, now as 3D points
  near(run.horizontalM, 15.5, 1e-6, "route");
  near(horizontalOf(pts), 15.5, 1e-3, "horizontal of the points");
  // ends: patch panel 2 m under the 2.7 m tray (planning drop), AP at 2.5 m
  assert.equal(pts[0].kind, "rack");
  near(pts[0].y, 0.7, 1e-9, "rack port");
  assert.equal(pts.at(-1).kind, "ap");
  near(pts.at(-1).y, 2.5, 1e-9, "AP mount");
  assert.ok(pts.slice(1, -1).every((p) => Math.abs(p.y - 2.7) < 1e-9), "tray at 2.7 m");
  near(lengthOf(pts), run.route3d.centrelineM, 1e-3, "centre-line");
  near(run.route3d.centrelineM, 15.5 + 2 + 0.2, 1e-3);
  // same totals as before the route model: drops + loops, 5 % slack
  near(run.verticalM, 0.2 + 2 + 1 + 2, 1e-6);
  near(run.permanentLinkM, (15.5 + 5.2) * 1.05, 0.01);
  // the tray and patch panel heights were inferred: an estimate, with reasons
  assert.equal(run.lengthBasis, "estimated");
  assert.ok(run.heightNotes.some((n) => /tray height not stated/.test(n)));
  assert.ok(run.heightNotes.some((n) => /patch panel height not stated/.test(n)));
  assert.equal(run.bends, 2, "down to the door row, then back up to the AP");
  // BoQ and schedule read the same permanent link
  near(cableQty(design), run.permanentLinkM, 0.01, "BoQ metres");
});

test("stated tray, rack port and AP heights make a route-based length (not an estimate)", () => {
  const design = designWifiCabling({
    plan: twoRooms([ap("ap1", 9.25, 0.75, { heightM: 2.4 })]),
    racks: [{ ...rack, connectorHeightM: 1.2 }],
    pathway: { trayHeightsM: { f1: 2.9 } },
  });
  const run = design.runs[0];
  assert.equal(run.lengthBasis, "route");
  assert.deepEqual(run.heightNotes, []);
  near(run.route3d.rackDropM, 1.7);
  near(run.route3d.apDropM, 0.5);
  near(run.verticalM, 1.7 + 0.5 + R.apLoopM + R.rackLoopM);
  near(run.permanentLinkM, (15.5 + 2.2 + 3) * 1.05, 0.01);
  near(run.route3d.points[0].y, 1.2);
  assert.ok(run.route3d.points.slice(1, -1).every((p) => Math.abs(p.y - 2.9) < 1e-9));
  // the 3D view and the schedule share the tray height
  near(run.paths[0].trayHeightM, 2.9);
  near(run.paths[0].rackDropM, 1.7);
});

test("an AP without a mounting height uses the documented default and is marked estimated", () => {
  const design = designWifiCabling({
    plan: twoRooms([ap("ap1", 9.25, 0.75, { heightM: undefined })]),
    racks: [{ ...rack, connectorHeightM: 0.7 }],
    pathway: { trayHeightsM: { f1: 2.9 } },
  });
  const run = design.runs[0];
  assert.equal(run.lengthBasis, "estimated");
  assert.ok(run.heightNotes.some((n) => /ap1: mounting height not stated/.test(n)));
  near(run.route3d.points.at(-1).y, DEFAULT_AP_HEIGHT_M);
});

test("multi-floor run through a riser: vertical at the riser between the two tray levels", () => {
  const plan = {
    floors: [
      { id: "f1", name: "Ground", elevation: 0 },
      { id: "f2", name: "Level 1", elevation: 3.5 },
    ],
    rooms: [room("A", "f1", 0, 0, 10, 6), room("U", "f2", 0, 0, 10, 6)],
    doors: [],
    windows: [],
    interiorWalls: [],
    boundaries: [],
    sources: [ap("ap2", 8.25, 4.75, { floorId: "f2", heightM: 2.6 })],
  };
  const riser = { id: "rs", name: "Riser", x: 5.25, z: 0.75, floorIds: ["f1", "f2"] };
  const design = designWifiCabling({
    plan,
    racks: [{ ...rack, connectorHeightM: 1 }],
    risers: [riser],
    pathway: { trayHeightsM: { f1: 2.7, f2: 3.0 } },
  });
  const run = design.runs[0];
  assert.equal(run.riserId, "rs");
  assert.equal(run.lengthBasis, "route");
  // tray 2.7 on the ground floor up to the tray at 3.5 + 3.0
  near(run.route3d.riserM, 3.5 + 3.0 - 2.7);
  const pts = run.route3d.points;
  const riserPts = pts.filter((p) => Math.abs(p.x - riser.x) < 1e-9 && Math.abs(p.z - riser.z) < 1e-9);
  assert.ok(riserPts.some((p) => p.floorId === "f1" && Math.abs(p.y - 2.7) < 1e-9));
  assert.ok(riserPts.some((p) => p.floorId === "f2" && Math.abs(p.y - 6.5) < 1e-9));
  // no diagonal segment anywhere: every segment is horizontal or vertical
  for (const { a, b } of segments(pts))
    assert.ok(Math.abs(a.y - b.y) < 1e-9 || (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.z - b.z) < 1e-9), "horizontal or vertical");
  near(lengthOf(pts), run.route3d.centrelineM, 1e-3);
  near(run.route3d.centrelineM, run.horizontalM + 1.7 + 3.8 + 0.4, 1e-3);
  near(run.permanentLinkM, (run.route3d.centrelineM + 3) * 1.05, 0.01);
  near(cableQty(design), run.permanentLinkM, 0.01);
});

test("extra cable and a measured installed length", () => {
  const plan = twoRooms([ap("ap1", 9.25, 0.75)]);
  const base = designWifiCabling({ plan, racks: [rack] }).runs[0];
  const extra = designWifiCabling({ plan, racks: [rack], pathway: { routeEdits: { ap1: { extraM: 4 } } } }).runs[0];
  near(extra.permanentLinkM - base.permanentLinkM, 4 * 1.05, 0.02, "extra with slack");
  near(extra.verticalM - base.verticalM, 4, 1e-6);
  const installed = designWifiCabling({ plan, racks: [rack], pathway: { routeEdits: { ap1: { installedLengthM: 23 } } } });
  const run = installed.runs[0];
  assert.equal(run.lengthBasis, "installed");
  assert.equal(run.permanentLinkM, 23);
  assert.equal(run.channelM, 23 + 2 * R.patchCordM);
  near(cableQty(installed), 23, 1e-6);
  assert.ok(!installed.violations.some((v) => /installed length/.test(v.message)), "21.7 m routed vs 23 m measured is within 10 %");
  const far = designWifiCabling({ plan, racks: [rack], pathway: { routeEdits: { ap1: { installedLengthM: 40 } } } });
  assert.ok(far.violations.some((v) => /installed length 40 m differs/.test(v.message)));
});

test("an edited route follows its waypoints in 3D", () => {
  const plan = twoRooms([ap("ap1", 9.25, 0.75)]);
  const design = designWifiCabling({
    plan,
    racks: [rack],
    pathway: { routeEdits: { ap1: { waypoints: [{ x: 2.25, z: 5.25 }], confirmed: true } } },
  });
  const run = design.runs[0];
  assert.ok(run.edited);
  assert.ok(run.route3d.points.some((p) => Math.abs(p.x - 2.25) < 1e-9 && Math.abs(p.z - 5.25) < 1e-9), "passes the waypoint");
  near(horizontalOf(run.route3d.points), run.horizontalM, 1e-3);
});

test("a floor with an invalid elevation is reported, not silently placed", () => {
  const plan = twoRooms([ap("ap1", 9.25, 0.75)], { floors: [{ id: "f1", name: "Level 1", elevation: "abc" }] });
  const run = designWifiCabling({ plan, racks: [rack] }).runs[0];
  assert.ok(run.heightNotes.some((n) => /no valid elevation/.test(n)));
  assert.equal(run.lengthBasis, "estimated");
});

test("bend radius: checked against a stated tray fitting radius (4 x OD for UTP by default)", () => {
  const plan = twoRooms([ap("ap1", 9.25, 0.75)]);
  const unknown = designWifiCabling({ plan, racks: [rack] }).runs[0];
  assert.equal(unknown.bendCheck.cableMinMm, 30); // 4 x 7.5 mm Cat6A
  assert.equal(unknown.bendCheck.ok, null, "no fitting radius stated: not checked");
  const tray = (r) => ({ trays: [{ id: "t", floorId: "f1", points: [{ x: 0.75, z: 4.25 }, { x: 9.25, z: 4.25 }], kind: "new", bendRadiusMm: r }] });
  const tight = designWifiCabling({ plan, racks: [rack], pathway: tray(20) });
  assert.equal(tight.runs[0].bendCheck.ok, false);
  assert.ok(tight.violations.some((v) => /below the cable's 30 mm minimum bend radius/.test(v.message)));
  const fine = designWifiCabling({ plan, racks: [rack], pathway: tray(50) });
  assert.equal(fine.runs[0].bendCheck.ok, true);
});

test("a riser's stated extra vertical length is added to every run through it", () => {
  const plan = {
    floors: [
      { id: "f1", name: "Ground", elevation: 0 },
      { id: "f2", name: "Level 1", elevation: 3.5 },
    ],
    rooms: [room("A", "f1", 0, 0, 10, 6), room("U", "f2", 0, 0, 10, 6)],
    doors: [], windows: [], interiorWalls: [], boundaries: [],
    sources: [ap("ap2", 8.25, 4.75, { floorId: "f2", heightM: 2.6 })],
  };
  const riser = { id: "rs", name: "Riser", x: 5.25, z: 0.75, floorIds: ["f1", "f2"] };
  const opts = { plan, racks: [{ ...rack, connectorHeightM: 1 }], pathway: { trayHeightsM: { f1: 2.7, f2: 3.0 } } };
  const base = designWifiCabling({ ...opts, risers: [riser] }).runs[0];
  const extra = designWifiCabling({ ...opts, risers: [{ ...riser, extraVerticalM: 1.5 }] }).runs[0];
  near(extra.route3d.riserM - base.route3d.riserM, 1.5, 1e-6);
  near(extra.route3d.centrelineM - base.route3d.centrelineM, 1.5, 1e-3);
  near(extra.permanentLinkM - base.permanentLinkM, 1.5 * 1.05, 0.02);
  // a riser that does not join the AP's floor is not used
  const off = designWifiCabling({ ...opts, risers: [{ ...riser, floorIds: ["f1"] }] });
  assert.equal(off.runs.length, 0);
});
