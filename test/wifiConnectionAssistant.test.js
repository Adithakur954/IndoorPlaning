import test from "node:test";
import assert from "node:assert/strict";
import { recommendWifiConnections } from "../src/infra/wifi/connectionAssistant.js";

const plan = {
  floors: [{ id: "f", name: "Ground", elevation: 0 }],
  rooms: [{ id: "room", floorId: "f", shape: "rectangle", x: 0, z: 0, width: 20, depth: 10, height: 3 }],
  doors: [], windows: [], interiorWalls: [], furniture: [], boundaries: [],
  sources: [{ id: "ap", kind: "wifi", name: "AP 1", floorId: "f", x: 10, z: 5, heightM: 2.5 }],
};

test("Wi-Fi assistant ranks a reachable rack and reports the Ethernet target", () => {
  const [candidate] = recommendWifiConnections({ plan, apId: "ap", racks: [{ id: "rack", name: "IDF-1", floorId: "f", x: 1, z: 1 }] });
  assert.equal(candidate.rackName, "IDF-1");
  assert.equal(candidate.routed, true);
  assert.equal(candidate.usable, true);
  assert.match(candidate.switchName, /switch/i);
});

test("Wi-Fi assistant never turns a full rack into a valid target", () => {
  const [candidate] = recommendWifiConnections({
    plan,
    apId: "ap",
    racks: [{ id: "rack", name: "Full IDF", floorId: "f", x: 1, z: 1, maxAps: 0 }],
  });
  assert.equal(candidate.usable, false);
  assert.match(candidate.reasons.join(" "), /capacity is full/);
});
