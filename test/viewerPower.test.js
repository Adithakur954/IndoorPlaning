import test from "node:test";
import assert from "node:assert/strict";
import {
  powerCarriers,
  powerFilterResults,
} from "../src/viewer/powerFilter.js";
import { shaftTubeGeometry } from "../src/infra/export/shaftGeometry.js";
import { equipmentSymbolDescriptor } from "../src/viewer/equipmentIcons.js";
import { symbolShapes } from "../src/infra/cellular/editorSymbols.js";
import { physicalShaftPaths } from "../src/infra/export/shaftPaths.js";

const antennas = [
  {
    id: "a",
    floorId: "g",
    antennaPowers: [
      { carrierId: "c1", carrier: "LTE", sector: "S1", eirpDbm: 8, portDbm: 3 },
      {
        carrierId: "c2",
        carrier: "NR",
        sector: "S2",
        eirpDbm: 18,
        portDbm: 13,
      },
    ],
  },
  {
    id: "b",
    floorId: "t",
    antennaPowers: [
      { carrierId: "c1", carrier: "LTE", sector: "S1", eirpDbm: 9, portDbm: 4 },
    ],
  },
  {
    id: "c",
    floorId: "g",
    antennaPowers: [
      {
        carrierId: "c1",
        carrier: "LTE",
        sector: "S1",
        eirpDbm: null,
        portDbm: null,
      },
    ],
  },
];
const filter = {
  metric: "eirpDbm",
  carrier: "c1",
  sector: "all",
  operator: "below",
  low: "10",
  high: "",
};
test("power filters count antennas once, scope carrier/sector/floor, and preserve unavailable values", () => {
  const before = structuredClone(antennas);
  assert.deepEqual(powerCarriers(antennas), [
    { id: "c1", label: "LTE" },
    { id: "c2", label: "NR" },
  ]);
  assert.deepEqual(
    powerFilterResults(antennas, filter).matches.map((r) => r.antenna.id),
    ["a", "b"],
  );
  assert.equal(powerFilterResults(antennas, filter).unavailable, 1);
  assert.equal(
    powerFilterResults(antennas, { ...filter, carrier: "c2" }).matches.length,
    0,
  );
  assert.equal(powerFilterResults(antennas, filter, "t").matches.length, 1);
  assert.equal(
    powerFilterResults(antennas, { ...filter, sector: "S2" }).total,
    0,
  );
  assert.deepEqual(antennas, before);
});
test("between, exact, above and port-power comparisons use raw unrounded dBm values", () => {
  assert.equal(
    powerFilterResults(antennas, {
      ...filter,
      operator: "between",
      low: 8,
      high: 9,
    }).matches.length,
    2,
  );
  assert.equal(
    powerFilterResults(antennas, { ...filter, operator: "equal", low: 8 })
      .matches.length,
    1,
  );
  assert.equal(
    powerFilterResults(antennas, { ...filter, operator: "above", low: 8 })
      .matches.length,
    1,
  );
  assert.equal(
    powerFilterResults(antennas, { ...filter, metric: "portDbm", low: 8 })
      .matches.length,
    2,
  );
  assert.equal(
    powerFilterResults(antennas, { ...filter, operator: "all" }).matches.length,
    3,
  );
  for (const low of ["", null, " ", "bad"])
    assert.ok(powerFilterResults(antennas, { ...filter, low }).error);
  assert.ok(
    powerFilterResults(antennas, {
      ...filter,
      operator: "between",
      low: 9,
      high: 8,
    }).error,
  );
});
test("legacy carrier labels work and duplicate sector rows do not duplicate antenna counts", () => {
  const data = [
    {
      id: "a",
      antennaPowers: [
        { carrier: "LTE", sector: "S1", eirpDbm: 8 },
        { carrier: "LTE", sector: "S2", eirpDbm: 9 },
      ],
    },
  ];
  const result = powerFilterResults(data, { ...filter, carrier: "LTE" });
  assert.equal(result.matches.length, 1);
  assert.deepEqual(result.matches[0].values, [8, 9]);
});

test("antenna name, floor, operator, carrier and values combine on the same engineering row", () => {
  const data = [
    { id: "a", name: "Lobby A1", floorId: "g", antennaPowers: [
      { carrierId: "c1", operator: "A", eirpDbm: 9 }, { carrierId: "c2", operator: "B", eirpDbm: 17 },
    ] },
    { id: "b", name: "Lobby B1", floorId: "g", antennaPowers: [{ carrierId: "c1", operator: "B", eirpDbm: 17 }] },
    { id: "c", name: "Lobby C1", floorId: "t", antennaPowers: [{ carrierId: "c1", operator: "B", eirpDbm: 17 }] },
    { id: "d", name: "Lobby D1", floorId: "g", enteredPortPowerDbm: 8 },
  ];
  const combined = { ...filter, carrier: "c1", networkOperator: "B", floor: "g", query: " LOBBY ", operator: "between", low: 16, high: 18 };
  assert.deepEqual(powerFilterResults(data, combined).matches.map(({ antenna }) => antenna.id), ["b"]);
  assert.deepEqual(powerFilterResults(data, { ...combined, query: "Lobby A1" }).matches, []);
  assert.deepEqual(powerFilterResults(data, { ...filter, carrier: "all", metric: "portDbm", query: "D1" }).matches[0].values, [8]);
});
test("shaft geometry follows piecewise straight segments without spline overshoot", () => {
  const points = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: 4, z: 0 },
    { x: 2, y: 4, z: 0 },
    { x: 2, y: 8, z: 0 },
  ];
  const tube = shaftTubeGeometry(points);
  const path = tube.parameters.path;
  for (let i = 0; i < points.length; i++)
    assert.deepEqual(path.getPoint(i / 3).toArray(), [
      points[i].x,
      points[i].y,
      points[i].z,
    ]);
  for (let i = 0; i < 100; i++) {
    const p = path.getPoint(i / 100);
    assert.ok(p.x >= 0 && p.x <= 2 && p.y >= 0 && p.y <= 8);
  }
  assert.ok([...tube.attributes.position.array].every(Number.isFinite));
  assert.equal(
    shaftTubeGeometry([points[0], points[0]]).getAttribute("position"),
    undefined,
  );
});

test("exploded shaft anchors do not manufacture floor-entry markers", () => {
  const floors = [
    { id: "g", elevation: 0 },
    { id: "m", elevation: 4 },
    { id: "t", elevation: 8 },
  ];
  const plan = {
    sources: [
      {
        id: "r1",
        kind: "das",
        dasType: "riser",
        floorId: "g",
        x: 1,
        z: 2,
        shaftId: "a",
      },
      {
        id: "r2",
        kind: "das",
        dasType: "riser",
        floorId: "t",
        x: 1.5,
        z: 2.2,
        shaftId: "a",
      },
    ],
  };
  const path = physicalShaftPaths(plan, [], floors).paths[0];
  assert.ok(
    path.routePoints.some((p) => p.floorId === "m"),
    "intermediate geometry follows exploded floors",
  );
  assert.deepEqual(
    path.floors.map((f) => f.id),
    ["g", "t"],
    "only recorded entry floors get markers",
  );
});
test("viewer symbol descriptors retain the same port fan, BTS and combiner shapes as the floor editor", () => {
  const descriptors = [
    { deviceType: "source" },
    { deviceType: "splitter", outputCount: 3 },
    { deviceType: "combiner", inputCount: 2, outputCount: 1 },
    { deviceType: "coupler", couplingDb: 10 },
    { deviceType: "antenna" },
    { deviceType: "riser" },
  ].map(equipmentSymbolDescriptor);
  const shapes = descriptors.map((d) => symbolShapes(d.item, d.part));
  assert.equal(new Set(shapes.map((s) => JSON.stringify(s))).size, 6);
  assert.ok(shapes[0].some((s) => s.text === "BTS"));
  assert.ok(shapes[2].some((s) => s.text === "2x1"));
  assert.equal(
    shapes[1].find((s) => s.type === "path").d.length,
    4,
    "input plus three outputs",
  );
});
