import "./helpers/jsx.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  activatesProperties, commonGeometry, DAS_PLAN_SELECTION, fromPlanSelection, propertySelection,
  quickPropertyGroups, toPlanSelection, WIFI_PLAN_SELECTION,
} from "../src/components/planner/propertySelection.js";
import { initialPlan } from "../src/models/plan.js";
import { createHistory, recordEdit, stepHistory } from "../src/utils/editHistory.js";
import { patchDasCable } from "../src/infra/cellular/physicalPorts.js";
import { migratePlan } from "../src/utils/planSchema.js";

const floor = { id: "ground", name: "Ground", elevation: 0 };
const sources = [
  { id: "bts", name: "BTS 1", kind: "das", dasType: "source", radioUnits: [{ id: "ru1", name: "RU 1" }] },
  { id: "standard", name: "Standard", kind: "das", dasType: "riser" },
  { id: "multi", name: "Multi", kind: "das", dasType: "riser", shaftId: "shaft" },
  { id: "ant", name: "Antenna", kind: "cellular" },
  { id: "ap", name: "Access point", kind: "wifi" },
  { id: "cp", name: "Coupler", kind: "das", dasType: "coupler", partId: "c10" },
].map((item) => ({ floorId: floor.id, x: 1, z: 2, heightM: 3, ...item }));
const cable = { id: "coax", from: "bts", to: "ant", cableId: "7/8", connectors: 2, extraM: 0 };
const plan = { ...initialPlan(), floors: [floor], selectedFloorId: floor.id,
  rooms: [{ id: "room", floorId: floor.id, name: "Room", shape: "rectangle", width: 4, depth: 5, height: 3 }],
  interiorWalls: [{ id: "wall", floorId: floor.id, x1: 0, z1: 0, x2: 4, z2: 0 }],
  doors: [{ id: "door", floorId: floor.id, wallId: "wall" }],
  windows: [{ id: "window", floorId: floor.id, wallId: "wall", sillHeight: 1 }],
  furniture: [{ id: "furniture", floorId: floor.id, name: "Desk" }],
  sources,
  cellular: { cables: [cable], physicalShafts: [{ id: "shaft", name: "Shaft A", channels: [
    { id: "first", primary: true, sequence: 1, name: "Feeder 1" }, { id: "second", sequence: 2, name: "Feeder 2" },
  ] }] },
  cabling: { racks: [{ id: "rack", floorId: floor.id, name: "Rack 1" }], risers: [{ id: "wifi-riser", name: "Wi-Fi riser" }] },
};
const pick = (type, id, options) => propertySelection(plan, { floorId: floor.id, selection: { type, id }, ...options });

test("Properties resolves floor, building, single selection and deselection from project state", () => {
  assert.equal(propertySelection(plan, { floorId: floor.id }).kind, "floor");
  assert.equal(propertySelection(plan, { floorId: floor.id, building: true }).kind, "building");
  assert.equal(pick("room", "room").item.name, "Room");
  assert.equal(pick("room", "deleted").kind, "floor");
  assert.equal(pick("source", "bts").kind, "bts");
  assert.equal(pick("source", "standard").kind, "riser");
  assert.equal(pick("source", "multi").kind, "multiRiser");
  assert.equal(pick("source", "ant").kind, "antenna");
  assert.equal(pick("dascable", "coax").kind, "dascable");
  assert.equal(pick("source", "ap").kind, "ap");
  assert.equal(pick("wifiRack", "rack").kind, "wifiRack");
  assert.equal(pick("wifiRiser", "wifi-riser").kind, "wifiRiser");
  assert.equal(pick("shaft", "shaft").kind, "shaft");
  assert.equal(pick("wifiCable", "ap", { wifiDesign: { runs: [{ apId: "ap" }] } }).kind, "wifiCable");
  assert.equal(pick("radioUnit", "ru1", { selection: { type: "radioUnit", id: "ru1", btsId: "bts" } }).kind, "radioUnit");
  assert.equal(pick("room", "room", { multiple: [{ type: "room", id: "room" }, { type: "wall", id: "wall" }] }).kind, "multiple");
});

test("Design Plan and floor editor map to the same selection", () => {
  for (const [type, canonical] of [...Object.entries(DAS_PLAN_SELECTION), ...Object.entries(WIFI_PLAN_SELECTION)]) {
    const types = DAS_PLAN_SELECTION[type] === canonical ? DAS_PLAN_SELECTION : WIFI_PLAN_SELECTION;
    const selected = { type, id: "fixed" };
    assert.deepEqual(fromPlanSelection(selected, types), { type: canonical, id: "fixed" });
    assert.deepEqual(toPlanSelection({ type: canonical, id: "fixed" }, types), selected);
  }
});

test("selection activates Properties only outside placement, cable drawing and prediction workflows", () => {
  assert.equal(activatesProperties({ tool: "select", panel: "selection" }), true);
  for (const tool of ["dascable", "wall", "riser", "antenna", "wifi"])
    assert.equal(activatesProperties({ tool, panel: "selection" }), false);
  assert.equal(activatesProperties({ tool: "select", drafting: true }), false);
  for (const panel of ["cellular", "prediction", "optimize"])
    assert.equal(activatesProperties({ tool: "select", panel }), false);
});

test("quick fields match the selected object and preserve locked geometry and stable identifiers", () => {
  const keys = (context) => quickPropertyGroups(context, false).flatMap(([, fields]) => fields);
  assert.ok(keys(pick("room", "room")).includes("width"));
  assert.ok(keys(pick("wall", "wall")).includes("length"));
  assert.ok(keys(pick("window", "window")).includes("sillHeight"));
  assert.ok(!keys(pick("door", "door")).includes("sillHeight"));
  assert.ok(!keys({ kind: "room", item: { wallBound: true } }).includes("width"));
  assert.ok(!quickPropertyGroups(pick("source", "bts"), true).flatMap(([, fields]) => fields).includes("name"));
  assert.ok(!keys({ kind: "multiple" }).length);
  const twoRooms = { ...plan, rooms: [
    { id: "one", height: 3, material: "concrete" }, { id: "two", height: 2.6, material: "concrete" },
  ] };
  const common = commonGeometry(twoRooms, [{ type: "room", id: "one" }, { type: "room", id: "two" }]);
  assert.equal(common.find((field) => field.label === "Height").mixed, true);
  assert.equal(common.find((field) => field.label === "Material").value, "concrete");
  const locked = { ...plan, cellular: { ...plan.cellular, cables: [{ ...cable, locked: true,
    continuousFeederId: "coax", feederSegment: 1, feederSegmentCount: 1 }] } };
  assert.equal(patchDasCable(locked, "coax", { extraM: 10 }), locked);
});

test("a Ribbon cable edit remains an undoable plan edit after reload", () => {
  const history = createHistory();
  assert.equal(recordEdit(history, plan), true);
  const changed = patchDasCable(plan, "coax", { extraM: 2.5 });
  const reopened = migratePlan(JSON.parse(JSON.stringify(changed))).plan;
  assert.deepEqual(reopened.cellular.cables, [{ ...cable, extraM: 2.5 }]);
  assert.deepEqual(reopened.cellular.physicalShafts, plan.cellular.physicalShafts);
  assert.equal(stepHistory(history, "past", changed), plan);
  assert.equal(stepHistory(history, "future", plan), changed);
});

test("the existing Ribbon renders one Properties tab and each primary context uses its compact panel", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { default: Ribbon } = await import("../src/components/planner/Ribbon.jsx");
  const prior = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: (key) => key === "ribbon.tab" ? "properties" : "0" },
  });
  try {
    const render = (context) => renderToStaticMarkup(createElement(Ribbon, { plan, properties: {
      context, plan, projectName: "Example", actions: {}, cellular: {}, mutate() {}, edit() {},
    } }));
    for (const [context, label] of [
      [propertySelection(plan, { floorId: "ground" }), "Floor name"],
      [pick("room", "room"), "Dimensions"], [pick("source", "bts"), "BTS settings"],
      [pick("source", "standard"), "Standard Riser"], [pick("source", "multi"), "Multi-Port Riser"],
      [pick("source", "ant"), "Antenna model"], [pick("dascable", "coax"), "Specified length"],
      [pick("source", "ap"), "Access point"], [pick("wifiRack", "rack"), "Open Cabling"],
    ]) {
      const html = render(context);
      assert.equal((html.match(/>Properties<\/button>/g) || []).length, 1);
      assert.match(html, /role="tabpanel" aria-label="Properties"/);
      assert.ok(html.includes(label), label);
      assert.doesNotMatch(html, /<dialog[^>]*\sopen(?:=|\s|>)/);
    }
  } finally {
    if (prior) Object.defineProperty(globalThis, "localStorage", prior);
    else delete globalThis.localStorage;
  }
});
