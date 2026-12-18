import assert from "node:assert/strict";
import test from "node:test";
import { mapToCells, mergeChannelMaps } from "../src/services/simulation.js";

const map = (id, dbm, snr) => ({
  xCentersM: [0.5, 1.5, 2.5], zCentersM: [0.5], cellSizeM: 1,
  accessPoints: [{ id, name: id }], bestDbm: [dbm], bestSnrDb: [snr], bestApIndex: [dbm.map((v) => (v === null ? -1 : 0))],
});
const room = { x: 0, z: 0, width: 3, depth: 1 };

test("the channels of one floor are shown as one map: strongest AP per cell", () => {
  const a = map("A", [-30, -70, null], [58, 18, null]), b = map("B", [-80, -35, null], [5, 50, null]);
  for (const maps of [[a, b], [b, a]]) {
    const cells = mapToCells(mergeChannelMaps(maps), [room], -67);
    assert.deepEqual(cells.map((c) => [c.dbm, c.snr, c.sourceId, c.noSignal]),
      [[-30, 58, "A", false], [-35, 50, "B", false], [-150, null, undefined, true]]);
  }
});

test("a single channel map is unchanged", () => {
  const a = map("A", [-30, -70, null], [58, 18, null]);
  assert.equal(mergeChannelMaps([a]), a);
});
