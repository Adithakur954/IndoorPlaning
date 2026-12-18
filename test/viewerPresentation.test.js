import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseHeatmap,
  metricUnit,
  predictionLegend,
  rasteriseGrid,
  thresholdScope,
  vocabulary,
  frequencyLabel,
} from "../src/viewer/presentation.js";
import { expandRouteFloors } from "../src/infra/export/verticalRoutes.js";
import { buildCustomerModel } from "../src/infra/export/customerModel.js";
import { dasPlan } from "./fixtures/predictionPlans.js";
import { physicalShaftPaths } from "../src/infra/export/shaftPaths.js";

test("prediction legends use each viewport's own saved samples and coverage denominator", () => {
  const floor = (sampleCount, countAtOrAbove) => ({
    legendStats: { sampleCount, sum: 0, unit: "dBm", cumulative: true },
    legend: [{ label: "−85 dBm and above", color: "#16834a", countAtOrAbove }],
  });
  const left = predictionLegend([floor(40, 10), floor(60, 40)]);
  const right = predictionLegend([floor(20, 2)]);
  assert.equal(left.rows[0].coverage, "50.0%");
  assert.equal(right.rows[0].coverage, "10.0%");
  assert.equal(predictionLegend([]), null);
});

test("viewer selections keep each half's KPI, band and design independently, including current/current", () => {
  const maps = [
    { key: "a", band: "2.4", metric: "rssi", variant: "current" },
    { key: "b", band: "5", metric: "rssi", variant: "current" },
    { key: "c", band: "5", metric: "rssi", variant: "optimised" },
    { key: "d", band: "5", metric: "snr", variant: "optimised" },
  ];
  assert.equal(
    chooseHeatmap(maps, maps[0], { frequency: "5" }, "wifi").key,
    "b",
  );
  assert.equal(
    chooseHeatmap(maps, maps[1], { design: "optimised" }, "wifi").key,
    "c",
  );
  assert.equal(
    chooseHeatmap(maps, maps[2], { metric: "snr" }, "wifi").key,
    "d",
  );
  assert.equal(
    chooseHeatmap(maps, maps[0], { frequency: "2.4" }, "wifi"),
    maps[0],
  );
  assert.equal(
    maps[0].variant,
    "current",
    "selection never mutates an exported design",
  );
});

test("Cellular selections use carrier IDs while thresholds stay shared by KPI", () => {
  const maps = [
    {
      key: "a",
      carrierId: "a",
      carrierLabel: "Operator A LTE B3",
      frequencyMHz: 1800,
      metric: "rsrp",
    },
    {
      key: "b",
      carrierId: "b",
      carrierLabel: "Operator B NR n78",
      frequencyMHz: 3500,
      metric: "rsrp",
    },
  ];
  assert.equal(
    chooseHeatmap(maps, maps[0], { frequency: "b" }, "cellular"),
    maps[1],
  );
  assert.equal(frequencyLabel(maps[0], "cellular"), "Operator A LTE B3");
  assert.equal(thresholdScope(maps[0]), thresholdScope(maps[1]));
  assert.notEqual(thresholdScope(maps[0]), thresholdScope({ metric: "sinr" }));
  assert.equal(metricUnit("rsrp"), "dBm");
  assert.equal(metricUnit("sinr"), "dB");
  assert.doesNotMatch(
    Object.values(vocabulary("wifi")).join(" "),
    /DAS|feeder|BTS|antenna/,
  );
  assert.doesNotMatch(
    Object.values(vocabulary("cellular")).join(" "),
    /Wi-Fi|Ethernet|PoE|rack|\bAP\b/,
  );
});

const ranges = [
  { min: -Infinity, max: -60, color: "#0000ff" },
  { min: -60, max: -40, color: "#00ff00" },
  { min: -40, max: Infinity, color: "#ff0000" },
];
test("smooth raster respects exclusions and no-signal cells instead of inventing coverage", () => {
  const grid = {
    nx: 3,
    values: [-50, null, -30],
    weights: [16, 16, 0],
    mask: [true, true, false],
    cellSizeM: 1,
  };
  const before = structuredClone(grid),
    image = rasteriseGrid(grid, ranges);
  assert.ok(image.width > 3);
  const rgba = (x) => [...image.data.slice(x * 4, x * 4 + 4)];
  assert.deepEqual(rgba(Math.floor(image.width / 2)), [130, 143, 150, 215]);
  assert.equal(rgba(image.width - 1)[3], 0);
  assert.deepEqual(
    grid,
    before,
    "display interpolation must not change the original values or weights",
  );
});
test("grid and smooth modes differ in texture resolution and gradient colours", () => {
  const grid = { nx: 2, values: [-60, -40], weights: [16, 16], cellSizeM: 1 };
  const raw = rasteriseGrid(grid, ranges, {
    surface: "grid",
    colouring: "bands",
  });
  const smooth = rasteriseGrid(grid, ranges, {
    surface: "smooth",
    colouring: "gradient",
  });
  assert.equal(raw.width, 2);
  assert.ok(smooth.width > raw.width);
  const pixel = [...smooth.data.slice(5 * 4, 5 * 4 + 4)];
  assert.ok(
    pixel[0] > 0 && pixel[1] > 0,
    "between saved values, gradient blends neighbouring colours",
  );
});

const floors = [
  { id: "g", name: "Ground", elevation: 0 },
  { id: "m", name: "Middle", elevation: 3 },
  { id: "t", name: "Terrace", elevation: 6 },
];
test("routes include intermediate floor anchors", () => {
  const route = [
    { x: 2, y: 2, z: 4, floorId: "g" },
    { x: 2, y: 8, z: 4, floorId: "t" },
  ];
  const expanded = expandRouteFloors(route, floors);
  assert.ok(expanded.some((p) => p.floorId === "m" && p.y === 3));
  const paths = physicalShaftPaths(
    { sources: [] },
    [{ network: "cellular", points: route, name: "Feeder", estimated: true }],
    floors,
  );
  assert.equal(
    paths.paths.length,
    0,
    "a vertical cable alone cannot establish shaft identity",
  );
});

test("customer export carries true cross-floor routes and separate Wi-Fi/Cellular shaft symbols", () => {
  const plan = dasPlan();
  plan.floors = floors;
  for (const source of plan.sources)
    source.floorId = source.floorId === "f0" ? "g" : "m";
  for (const room of plan.rooms)
    room.floorId = room.floorId === "f0" ? "g" : "m";
  plan.sources.find((s) => s.id === "a1").floorId = "t";
  const cable = plan.cellular.cables.find((c) => c.to === "a1");
  const from = plan.sources.find((s) => s.id === cable.from);
  const antenna = plan.sources.find((s) => s.id === "a1");
  antenna.x = from.x;
  antenna.z = from.z;
  plan.sources.push(
    ...["g", "t"].map((floorId, i) => ({
      id: `r${i}`,
      kind: "das",
      dasType: "riser",
      floorId,
      x: from.x,
      z: from.z,
      shaftId: "shaft",
      shaftName: "Shaft A",
    })),
  );
  const { group } = buildCustomerModel(plan, { network: "cellular" });
  const parts = [];
  group.traverse((o) => parts.push(o));
  const feeder = parts.find((o) => o.userData.id === cable.id);
  assert.ok(feeder.userData.servedFloorIds.includes("m"));
  assert.ok(parts.some((o) => o.userData.deviceType === "rf-shaft-path"));
  assert.ok(
    parts.some(
      (o) =>
        o.userData.deviceType === "rf-floor-entry" &&
        o.userData.floorId === "t",
    ),
  );
  assert.ok(
    !parts.some((o) => String(o.userData.deviceType).startsWith("wifi-")),
  );
  const rack = { id: "rack", floorId: "g", x: 2, z: 4 };
  plan.cabling = {
    racks: [rack],
    risers: [{ id: "wifi-riser", name: "Riser A", x: 2, z: 4 }],
  };
  const run = {
    apId: "ap",
    apName: "AP1",
    rackId: "rack",
    riserId: "wifi-riser",
    floorId: "t",
    permanentLinkM: 12,
    route3d: {
      points: [
        { x: 2, y: 2, z: 4, floorId: "g" },
        { x: 2, y: 8, z: 4, floorId: "t" },
      ],
      estimated: false,
    },
  };
  const wifi = buildCustomerModel(plan, {
    network: "wifi",
    wifiRoutes: [run],
  }).group;
  const types = [];
  wifi.traverse((o) => types.push(o.userData.deviceType));
  assert.ok(types.includes("wifi-riser-path"));
  assert.ok(types.includes("wifi-floor-entry"));
  assert.ok(!types.includes("rf-shaft-path"));
});
