// Customer 3D model and the standalone viewer page (priority 4). The GLB and
// WebGL behaviour are checked in the browser by scripts/e2e-reports.mjs and
// scripts/e2e-viewer-offline.mjs; this checks the model structure and page.
import test from "node:test";
import assert from "node:assert/strict";
import { buildCustomerModel } from "../src/infra/export/customerModel.js";
import { base64Of, viewerHtml } from "../src/infra/export/viewerHtml.js";
import { bundleCustomerViewer } from "../scripts/customer-viewer-plugin.mjs";
import { dasPlan } from "./fixtures/predictionPlans.js";

test("customer model: floors as groups, layers and metadata on every part, no pricing", () => {
  const plan = dasPlan();
  plan.interiorWalls = [{ id: "w", floorId: "f0", x1: 10, z1: 0, x2: 10, z2: 20, height: 3, material: "glass" }];
  const { group, summary } = buildCustomerModel(plan, { name: "DAS", snapshotKey: "k1" });
  assert.equal(group.userData.kind, "building");
  assert.equal(group.userData.snapshotKey, "k1");
  assert.deepEqual(group.children.map((g) => g.userData.floorId), ["f0", "f1"]);
  assert.deepEqual(summary, { floors: 2, walls: 5, slabs: 1, equipment: 5, cables: 3, heatmaps: 0 });
  const parts = [];
  group.traverse((o) => o !== group && o.userData.kind !== "floor" && parts.push(o));
  assert.ok(parts.every((o) => ["slabs", "walls", "equipment", "cables", "heatmap"].includes(o.userData.layer)));
  const antenna = parts.find((o) => o.userData.id === "a1");
  assert.equal(antenna.userData.type, "Omni SISO");
  assert.equal(antenna.userData.displayName, "Omni SISO");
  assert.equal(antenna.userData.deviceType, "antenna");
  assert.match(antenna.userData.ports, /IN/);
  assert.match(antenna.userData.ports, /SP1/i, "port annotation uses the connected device name instead of its UUID");
  assert.doesNotMatch(antenna.userData.ports, /sp-1|equipment-/i);
  assert.equal(antenna.userData.portConnections[0].equipmentId, "sp", "the internal ID remains available as traceability metadata");
  assert.ok(antenna.userData.connectedEquipment);
  const splitter = parts.find((o) => o.userData.id === "sp");
  assert.equal(splitter.userData.outputCount, 2);
  assert.match(splitter.userData.displayName, /2-way splitter/i);
  assert.equal(antenna.position.y, 3, "height above the floor plus the floor elevation");
  const cable = parts.find((o) => o.userData.kind === "cable");
  assert.ok(cable.userData.routeLengthM > 0);
  assert.match(cable.userData.reportCableId, /^RF-C00[1-3]$/);
  const text = JSON.stringify(parts.map((o) => o.userData));
  assert.doesNotMatch(text, /rate|price|cost|licen[cs]e|token/i);
});

test("customer model exposes catalogue coupling rating as a coupler, not a capacitor", () => {
  const plan = dasPlan();
  plan.cellular.catalogue = { couplers: { "cp-5": { name: "5 dB directional coupler", couplingDb: 5, tapLossDb: 5, throughLossDb: 0.5 } } };
  plan.sources.push({ id: "cp129", floorId: "f0", kind: "das", dasType: "coupler", partId: "cp-5", name: "BF-CP129", x: 5, z: 5 });
  const { group } = buildCustomerModel(plan);
  let coupler;
  group.traverse((o) => { if (o.userData.id === "cp129") coupler = o; });
  assert.equal(coupler.userData.deviceType, "coupler");
  assert.equal(coupler.userData.couplingDb, 5);
  assert.match(coupler.userData.displayName, /5 dB directional coupler/i);
  assert.equal(coupler.userData.outputCount, null);
});

test("customer model keeps slab elevations, furniture dimensions, and cable centerlines", () => {
  const plan = dasPlan();
  plan.furniture = [{ id: "desk", name: "Desk", floorId: "f0", x: 3, z: 4, width: 2, depth: 1, height: 0.75 }];
  const { group } = buildCustomerModel(plan, { network: "cellular" });
  const floor = group.children.find((child) => child.userData.floorId === "f0");
  const desk = floor.children.find((child) => child.userData.kind === "furniture");
  desk.geometry.computeBoundingBox();
  assert.deepEqual(desk.geometry.boundingBox.min.toArray(), [3, 0, 4]);
  assert.deepEqual(desk.geometry.boundingBox.max.toArray(), [5, 0.75, 5]);
  const slab = floor.children.find((child) => child.userData.layer === "slabs");
  slab.geometry.computeBoundingBox();
  assert.ok(Math.abs(slab.position.y + slab.geometry.boundingBox.max.y) < 1e-6);
  const cable = floor.children.find((child) => child.userData.kind === "cable");
  assert.ok(cable.isMesh && cable.userData.displayRadiusM > 0);
  const { path } = cable.geometry.parameters;
  const centers = cable.userData.routePoints.map(({ x, y, z }) => [x, y, z]);
  assert.deepEqual(path.getPoint(0).toArray(), centers[0]);
  assert.deepEqual(path.getPoint(1).toArray(), centers.at(-1));
});

test("viewer page: inline script and model, strict CSP, no external URL", async () => {
  const script = await bundleCustomerViewer();
  assert.match(script, /RF equipment legend/i);
  assert.match(script, /Equipment labels/);
  assert.match(script, /ID \+ type \/ rating/);
  assert.match(script, /deviceTypes/);
  const html = viewerHtml({ title: "A <b> & C", viewerScript: script + "</script>", glb: new Uint8Array([1, 2, 3]), footer: "Rev A" });
  assert.match(html, /<title>A &lt;b&gt; &amp; C<\/title>/);
  assert.match(html, /default-src 'none'/);
  assert.ok(html.includes(`id="model-data">${base64Of(new Uint8Array([1, 2, 3]))}</script>`));
  assert.ok(!/<\/script>"?<\/script>/.test(html.split('id="model-data"')[1].slice(10, -30)), "an inner </script> is escaped");
  assert.doesNotMatch(html, /<(script|link)[^>]+(src|href)=/i, "no external script or stylesheet");
  assert.match(viewerHtml({ viewerScript: "x", glb: null }), /id="model-data"><\/script>/, "companion-file variant");
  assert.throws(() => viewerHtml({ viewerScript: "" }), /viewer script is missing/);
});

test("customer model: Wi-Fi APs are visible discs; each band's optimised design is its own set, tagged for side by side", () => {
  const plan = dasPlan();
  plan.sources = [
    ...plan.sources,
    { id: "w1", kind: "wifi", name: "AP1", floorId: "f0", x: 4, z: 4, heightM: 3, band: "5", freqMHz: 5180 },
  ];
  const { group } = buildCustomerModel(plan, {
    wifiDesigns: [{ band: "2.4", sources: [
      { id: "w1", kind: "wifi", name: "AP1", floorId: "f0", x: 4, z: 4, heightM: 3, band: "2.4" },
      { id: "n1", kind: "wifi", name: "AP5", floorId: "f0", x: 9, z: 9, heightM: 3, band: "2.4", origin: "optimized" },
    ] }],
  });
  const parts = [];
  group.traverse((o) => parts.push(o));
  const current = parts.filter((o) => o.userData.wifi && o.userData.variant === "current");
  const optimised = parts.filter((o) => o.userData.wifi && o.userData.variant === "optimised");
  assert.deepEqual(current.map((o) => o.userData.name), ["AP1"]);
  assert.deepEqual(optimised.map((o) => [o.userData.name, o.userData.band]), [["AP1", "2.4"], ["AP5", "2.4"]]);
  assert.match(optimised[1].userData.type, /added by the optimiser/);
  // a 60 cm disc just under the ceiling, not a 22 cm box
  current[0].geometry.computeBoundingBox();
  const size = current[0].geometry.boundingBox.getSize(current[0].position.clone());
  assert.ok(size.x >= 0.5);
});

test("customer model: a Wi-Fi export holds no cellular or DAS parts, a cellular one no Wi-Fi APs or racks", () => {
  const plan = dasPlan();
  plan.sources = [...plan.sources, { id: "w1", kind: "wifi", name: "AP1", floorId: "f0", x: 4, z: 4, heightM: 3 }];
  plan.cabling = { racks: [{ id: "rk", name: "Rack 1", floorId: "f0", x: 1, z: 1 }] };
  const kinds = (network) => {
    const out = new Set();
    buildCustomerModel(plan, { network }).group.traverse((o) => o.userData.deviceType && out.add(o.userData.deviceType));
    return out;
  };
  const wifi = kinds("wifi");
  assert.ok(wifi.has("access-point") && wifi.has("rack"));
  assert.ok(![...wifi].some((t) => ["antenna", "panel-antenna", "splitter", "coupler", "source", "feeder-cable", "riser-cable", "jumper"].includes(t)), [...wifi].join());
  const cellular = kinds("cellular");
  assert.ok(cellular.has("antenna"));
  assert.ok(!cellular.has("access-point") && !cellular.has("rack"));
});
