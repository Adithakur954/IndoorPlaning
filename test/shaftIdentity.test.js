import test from "node:test";
import assert from "node:assert/strict";
import {
  shaftGroups,
  cellularShaftGroups,
  assignShaft,
} from "../src/infra/core/shaftIdentity.js";
import { physicalShaftPaths } from "../src/infra/export/shaftPaths.js";
import { buildCustomerModel } from "../src/infra/export/customerModel.js";

const floors = Array.from({ length: 5 }, (_, i) => ({
  id: `f${i}`,
  name: `Floor ${i}`,
  elevation: i * 4,
}));
const entries = (columns) =>
  columns.flatMap((x, c) =>
    floors.map((f, i) => ({
      id: `r${c}-${i}`,
      kind: "das",
      dasType: "riser",
      floorId: f.id,
      x: x + i * 0.1,
      z: 2 + i * 0.03,
    })),
  );

test("legacy suggestions find any number of separated columns and never modify the plan", () => {
  for (const columns of [
    [0, 30],
    [0, 30, 70],
    [0, 30, 70, 110],
  ]) {
    const sources = entries(columns),
      before = structuredClone(sources);
    const result = shaftGroups(sources);
    assert.equal(result.groups.length, columns.length);
    assert.ok(
      result.groups.every(
        (g) => g.inferred && g.entries.length === floors.length,
      ),
    );
    assert.deepEqual(sources, before);
    assert.deepEqual(
      shaftGroups([...sources].reverse()),
      result,
      "stable regardless of source array order",
    );
  }
});

test("uncertain locations and same-floor neighbours remain unassigned instead of becoming physical shafts", () => {
  assert.equal(shaftGroups([]).groups.length, 0);
  assert.equal(
    shaftGroups([{ id: "bad", floorId: "f0", x: NaN, z: 0 }]).groups.length,
    0,
  );
  const nearby = [
    { id: "a", floorId: "f0", x: 0, z: 0 },
    { id: "b", floorId: "f1", x: 5, z: 0 },
  ];
  assert.equal(
    shaftGroups(nearby).groups.length,
    0,
    "two separated points do not establish a column",
  );
  assert.equal(shaftGroups(nearby).unassigned.length, 2);
  assert.equal(
    shaftGroups(nearby.map((e) => ({ ...e, floorId: "f0", x: 0 }))).groups
      .length,
    0,
  );
});

test("legacy named floor entries share one shaft identity without stored shaftId", () => {
  const named = floors.map((f, i) => ({
    id: `named-${i}`, kind: "das", dasType: "riser", floorId: f.id,
    name: `${f.name} Shaft L · ${i + 1}`, x: 10 + i * 0.01, z: 4,
  }));
  const result = shaftGroups(named);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].name, "Shaft L");
  assert.equal(result.groups[0].inferred, false);
  assert.equal(result.groups[0].entries.length, floors.length);
});

test("confirmed identities survive shifts, overlapping coordinates and custom names", () => {
  const sources = entries([0, 30]);
  const plan = { sources };
  const named = assignShaft(
    plan,
    sources.slice(0, 5).map((e) => e.id),
    "shaft-l",
    "Shaft L",
  );
  const both = assignShaft(
    named,
    sources.slice(5).map((e) => e.id),
    "shaft-r",
    "Shaft R",
  );
  for (const e of both.sources) {
    e.x = 0;
    e.z = 0;
  }
  const groups = cellularShaftGroups(both).groups;
  assert.equal(groups.length, 2);
  assert.ok(groups.every((g) => !g.inferred));
  const renamed = assignShaft(both, [sources[0].id], "shaft-l", "West shaft");
  assert.ok(
    renamed.sources
      .filter((e) => e.shaftId === "shaft-l")
      .every((e) => e.shaftName === "West shaft"),
  );
  const removed = assignShaft(renamed, [sources[0].id], null);
  assert.equal(removed.sources[0].shaftMode, "unassigned");
  assert.ok(
    !cellularShaftGroups(removed)
      .groups.flatMap((g) => g.entries)
      .some((e) => e.id === sources[0].id),
  );
  assert.ok(plan.sources.every((e) => !e.shaftId));
  assert.deepEqual(
    JSON.parse(JSON.stringify(renamed)),
    renamed,
    "identity is serializable project data",
  );
});

test("viewer uses the saved shaft name exactly and adds floor names only to entry markers", () => {
  const plan = {
    floors,
    sources: entries([0]).map((e) => ({
      ...e,
      shaftId: "shaft-west",
      shaftName: "Shaft West",
    })),
    rooms: [],
    cellular: { cables: [] },
  };
  const { group } = buildCustomerModel(plan, { network: "cellular" });
  const paths = [],
    markers = [];
  group.traverse((o) => {
    if (o.userData.routeKind === "shaft") paths.push(o);
    if (o.userData.deviceType === "rf-floor-entry") markers.push(o);
  });
  assert.deepEqual(
    paths.map((o) => o.name),
    ["Shaft West"],
  );
  assert.ok(
    markers.every(
      (o) =>
        o.name ===
        `Shaft West · ${floors.find((f) => f.id === o.userData.floorId).name}`,
    ),
  );
  assert.ok(
    paths.every((o) => o.userData.assignmentBasis === "Project shaft identity"),
  );
});

test("estimated vertical feeder segments never manufacture shaft identities", () => {
  const points = [
    { x: 1, y: 2, z: 1, floorId: "f0" },
    { x: 1, y: 10, z: 1, floorId: "f2" },
  ];
  assert.equal(
    physicalShaftPaths(
      { sources: [] },
      [
        {
          network: "cellular",
          name: "Estimated feeder",
          points,
          estimated: true,
        },
      ],
      floors,
    ).paths.length,
    0,
  );
  assert.equal(
    physicalShaftPaths(
      { sources: [], cabling: { risers: [{ id: "known" }] } },
      [{ network: "wifi", name: "Run", points }],
      floors,
    ).paths.length,
    0,
    "Wi-Fi requires a matching declared riser ID",
  );
  const wifi = physicalShaftPaths(
    { sources: [], cabling: { risers: [{ id: "known", name: "Riser A" }] } },
    [1, 2, 3].map((i) => ({
      network: "wifi",
      shaftId: "known",
      name: `Run ${i}`,
      points,
      estimated: true,
    })),
    floors,
  ).paths;
  assert.equal(wifi.length, 1);
  assert.equal(wifi[0].cables.length, 3);
});

test("Cellular grouping is independent of RF sources and preserves per-floor entry positions", () => {
  const sources = entries([0, 30, 70]);
  const plan = {
    sources: [
      ...sources,
      { id: "ap", kind: "wifi", dasType: "riser", floorId: "f0", x: 50, z: 1 },
    ],
  };
  const result = physicalShaftPaths(plan, [], floors);
  assert.equal(result.paths.length, 3);
  for (const path of result.paths) {
    assert.equal(path.routePoints.length, 5);
    assert.ok(path.inferred);
    assert.ok(
      path.routePoints.every((p) => p.x === path.x && p.z === path.z),
      "shaft is straight despite differing entry coordinates",
    );
    for (const entry of path.entries)
      assert.deepEqual(
        entry,
        sources.find((s) => s.id === entry.id),
        "floor entry stays in its recorded position",
      );
  }
});

test("export scope preserves shaft identity and exposes unresolved routes without extra paths", () => {
  const sources = entries([0, 30, 70]);
  const plan = { floors, sources, rooms: [], cellular: { cables: [] } };
  const { group } = buildCustomerModel(plan, {
    network: "cellular",
    floorIds: ["f0", "f1"],
  });
  const paths = [];
  group.traverse((o) => {
    if (o.userData.routeKind === "shaft") paths.push(o);
  });
  assert.equal(paths.length, 3);
  assert.ok(
    paths.every((p) =>
      p.userData.servedFloorIds.every((id) => ["f0", "f1"].includes(id)),
    ),
  );
  assert.equal(group.userData.shaftSummary.inferredGroups, 3);
});
