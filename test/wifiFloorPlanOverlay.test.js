import test from "node:test";
import assert from "node:assert/strict";
import { defaultWifiCablingVisible, resolveWifiCablingVisible, wifiFloorCableTransitions, wifiRiserCableCount, wifiRiserServedFloors } from "../src/infra/wifi/floorPlanOverlay.js";

const floors = [
  { id: "gf", name: "Ground Floor" },
  { id: "l1", name: "Level 1" },
  { id: "l2", name: "Level 2" },
];

test("Wi-Fi cable overlay defaults on with a rack and preserves an explicit user choice", () => {
  assert.equal(defaultWifiCablingVisible("wifi", [{ id: "rack" }]), true);
  assert.equal(defaultWifiCablingVisible("wifi", []), false);
  assert.equal(defaultWifiCablingVisible("cellular", [{ id: "rack" }]), false);
  assert.equal(resolveWifiCablingVisible(null, "wifi", [{ id: "rack" }]), true);
  assert.equal(resolveWifiCablingVisible(false, "wifi", [{ id: "rack" }]), false);
  assert.equal(resolveWifiCablingVisible(true, "wifi", []), true);
});

test("Wi-Fi risers serve only declared floors, or all floors when unscoped", () => {
  assert.deepEqual(wifiRiserServedFloors({ floorIds: ["gf", "l2"] }, floors).map((floor) => floor.id), ["gf", "l2"]);
  assert.deepEqual(wifiRiserServedFloors({ floorIds: [] }, floors), []);
  assert.deepEqual(wifiRiserServedFloors({}, floors).map((floor) => floor.id), ["gf", "l1", "l2"]);
});

test("Wi-Fi riser cable counts count AP runs assigned to that riser", () => {
  const cables = { runs: [
    { apId: "ap1", riserId: "r1" },
    { apId: "ap1", riserId: "r1" },
    { apId: "ap2", riserId: "r1" },
    { apId: "ap3", riserId: "r2" },
  ] };
  assert.equal(wifiRiserCableCount({ id: "r1" }, cables), 2);
  assert.equal(wifiRiserCableCount({ id: "r2" }, cables), 1);
});

test("floor cable transitions label both ends at the riser with the other floor name", () => {
  const run = {
    riserId: "r1",
    paths: [
      { floorId: "gf", from: "rack", to: "riser", points: [{ x: 1, z: 2 }, { x: 5, z: 6 }] },
      { floorId: "l1", from: "riser", to: "ap", points: [{ x: 5, z: 6 }, { x: 9, z: 10 }] },
    ],
  };
  assert.deepEqual(wifiFloorCableTransitions(run, floors), [
    { floorId: "gf", x: 5, z: 6, riserId: "r1", direction: "to", otherFloorId: "l1", label: "to Level 1" },
    { floorId: "l1", x: 5, z: 6, riserId: "r1", direction: "from", otherFloorId: "gf", label: "from Ground Floor" },
  ]);
});
