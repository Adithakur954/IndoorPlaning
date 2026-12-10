// Live JavaScript/Rust parity check for the production Wi-Fi design boundary.
// Start the local app with `npm run dev`, then run this script.
import assert from "node:assert/strict";
import { requestDesign } from "../src/infra/wifi/designClient.js";
import { clearRoutingCache, designWifiCabling } from "../src/infra/wifi/design.js";
import { requestWifiConnectionRecommendations } from "../src/infra/wifi/connectionAssistant.js";

const apiBase = process.env.WIFI_API_BASE || "http://127.0.0.1:3001";
const nativeFetch = globalThis.fetch;
const rustCalls = new Map();
globalThis.fetch = (url, options) => {
  const target = new URL(url, apiBase);
  if (target.pathname.startsWith("/api/wifi/")) rustCalls.set(target.pathname, (rustCalls.get(target.pathname) || 0) + 1);
  return nativeFetch(target, options);
};

const input = {
  plan: {
    floors: [{ id: "office", name: "Office", elevation: 0 }],
    rooms: [{ id: "office-shell", floorId: "office", shape: "rectangle", x: 0, z: 0, width: 32, depth: 18, height: 3 }],
    doors: [], windows: [], interiorWalls: [], boundaries: [],
    furniture: [],
    sources: [{ id: "ap-west", kind: "wifi", name: "West AP", floorId: "office", x: 29.25, z: 14.25, heightM: 2.7 }],
  },
  racks: [{ id: "idf-west", name: "West IDF", floorId: "office", x: 1.25, z: 14.25 }],
  pathway: {
    ceiling: { type: "false", voidAccess: "accessible", partitionToSlab: "no" },
    trays: [{ id: "existing-tray", floorId: "office", kind: "existing", points: [{ x: 1, z: 2 }, { x: 28, z: 2 }] }],
    noGo: [{ id: "restricted-store", floorId: "office", polygon: [{ x: 12, z: 6 }, { x: 18, z: 6 }, { x: 18, z: 12 }, { x: 12, z: 12 }] }],
  },
};

const multiFloor = {
  plan: {
    floors: [{ id: "office", name: "Office", elevation: 0 }, { id: "mezz", name: "Mezzanine", elevation: 3.4 }],
    rooms: ["office", "mezz"].map((floorId) => ({ id: `${floorId}-room`, floorId, shape: "rectangle", x: 0, z: 0, width: 24, depth: 16, height: 3 })),
    doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [],
    sources: [
      { id: "ap-ground", kind: "wifi", name: "Ground AP", floorId: "office", x: 20.25, z: 12.25, heightM: 2.7 },
      { id: "ap-mezz", kind: "wifi", name: "Mezz AP", floorId: "mezz", x: 20.25, z: 12.25, heightM: 2.7 },
    ],
  },
  racks: [{ id: "mdf", name: "Main room", floorId: "office", x: 1.25, z: 12.25, role: "mdf" }],
  risers: [
    { id: "shaft-west", name: "West service shaft", x: 2.25, z: 2.25, floorIds: ["office", "mezz"] },
    { id: "shaft-east", name: "East service shaft", x: 21.25, z: 14.25, floorIds: ["office", "mezz"] },
  ],
  pathway: {
    ceiling: { type: "false", voidAccess: "accessible", partitionToSlab: "no" },
    trays: ["office", "mezz"].map((floorId) => ({ id: `${floorId}-tray`, floorId, kind: "new", points: [{ x: 1, z: 2 }, { x: 21, z: 2 }] })),
  },
};
const networkFloor = {
  ...multiFloor,
  racks: [...multiFloor.racks, { id: "idf-mezz", name: "Mezz IDF", floorId: "mezz", x: 1.25, z: 12.25, role: "idf" }],
};
const doorPlan = {
  plan: {
    floors: [{ id: "door-floor", name: "Door floor", elevation: 0 }],
    rooms: [
      { id: "room-a", floorId: "door-floor", name: "A", shape: "rectangle", x: 0, z: 0, width: 5, depth: 6, height: 3 },
      { id: "room-b", floorId: "door-floor", name: "B", shape: "rectangle", x: 5, z: 0, width: 5, depth: 6, height: 3 },
    ],
    doors: [{ id: "door", floorId: "door-floor", roomId: "room-a", wallSide: "east", offset: 4, width: 1, height: 2.1 }],
    windows: [], interiorWalls: [], boundaries: [], furniture: [],
    sources: [{ id: "door-ap", kind: "wifi", name: "Door AP", floorId: "door-floor", x: 9.25, z: 0.75, heightM: 2.5 }],
  },
  racks: [{ id: "door-rack", name: "Door rack", floorId: "door-floor", x: 0.75, z: 0.75 }],
  pathway: { ceiling: { type: "false", voidAccess: "accessible", partitionToSlab: "no" } },
};

async function assertParity(project) {
  clearRoutingCache();
  const javascript = designWifiCabling(project);
  clearRoutingCache();
  const rustBacked = await requestDesign(project);
  assert.ok(rustBacked.design, "production design request returned a design");
  assert.equal(rustBacked.design.runs.length, javascript.runs.length);
  for (let i = 0; i < javascript.runs.length; i++) {
    const expected = javascript.runs[i];
    const actual = rustBacked.design.runs[i];
    assert.equal(actual.apId, expected.apId);
    assert.equal(actual.rackId, expected.rackId);
    assert.equal(actual.riserId, expected.riserId);
    assert.ok(Math.abs(actual.permanentLinkM - expected.permanentLinkM) <= 0.02,
      `${actual.apId} permanent-link parity: Rust ${actual.permanentLinkM}, JS ${expected.permanentLinkM}`);
    assert.equal(actual.crossings, expected.crossings);
    assert.deepEqual(actual.paths.map((path) => path.points), expected.paths.map((path) => path.points));
  }
  assert.deepEqual(rustBacked.design.racks.map((rack) => [rack.rackId, rack.switchPartId, rack.switches, rack.poeAllocatedW]),
    javascript.racks.map((rack) => [rack.rackId, rack.switchPartId, rack.switches, rack.poeAllocatedW]));
  assert.deepEqual(rustBacked.design.network.racks.map((rack) => [rack.rackId, rack.unitsUsed, rack.powerW, rack.heatW]),
    javascript.network.racks.map((rack) => [rack.rackId, rack.unitsUsed, rack.powerW, rack.heatW]),
    `network rack parity for ${project.plan.sources.map((source) => source.id).join(",")}: ${JSON.stringify(rustBacked.design.network.uplinks)}; ${JSON.stringify(rustBacked.design.network.racks)}`);
  assert.deepEqual(rustBacked.design.network.uplinks, javascript.network.uplinks);
  assert.deepEqual(rustBacked.design.boq.map((line) => [line.group, line.partId, line.qty]),
    javascript.boq.map((line) => [line.group, line.partId, line.qty]));
  return javascript.runs.length;
}

const editedRoute = {
  ...input,
  pathway: {
    ...input.pathway,
    routeEdits: { "ap-west": { waypoints: [{ x: 15.25, z: 2.25 }], extraM: 1.5 } },
  },
};
const editedAssignment = {
  ...input,
  racks: [input.racks[0], { id: "idf-east", name: "East IDF", floorId: "office", x: 30.25, z: 14.25 }],
  pathway: {
    ...input.pathway,
    routeEdits: { "ap-west": { waypoints: [{ x: 15.25, z: 2.25 }] } },
  },
};
const apCount = await assertParity(input) + await assertParity(multiFloor) + await assertParity(networkFloor)
  + await assertParity({ ...input, rules: { switchPartId: "auto", rackDropM: 0.7 } })
  + await assertParity(editedRoute) + await assertParity(editedAssignment) + await assertParity(doorPlan);
const recommendations = await requestWifiConnectionRecommendations({
  plan: input.plan, apId: "ap-west", racks: input.racks, pathway: input.pathway,
});
assert.equal(recommendations.length, 1);
assert.equal(recommendations[0].rackId, "idf-west");
assert.equal(recommendations[0].routed, true);
const multiRackRecommendations = await requestWifiConnectionRecommendations({
  plan: input.plan, apId: "ap-west",
  racks: [input.racks[0], { id: "idf-east", name: "East IDF", floorId: "office", x: 30.25, z: 2.25 }],
  pathway: input.pathway,
});
assert.equal(multiRackRecommendations.length, 2);
assert.ok(multiRackRecommendations.every((candidate) => candidate.routed));
for (const endpoint of ["/api/wifi/floor-grid", "/api/wifi/grid-route-batch", "/api/wifi/grid-route-shared",
  "/api/wifi/rack-assign", "/api/wifi/route-metrics", "/api/wifi/link-length", "/api/wifi/ethernet",
  "/api/wifi/switch-pack", "/api/wifi/rack-check", "/api/wifi/select-uplinks", "/api/wifi/connection-rank"])
  assert.ok(rustCalls.get(endpoint), `production requestDesign never called ${endpoint}`);
console.log(`Wi-Fi JS/Rust parity passed for ${apCount} routed AP(s) and Rust-backed connection recommendations.`);
