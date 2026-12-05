// Best path / Total: one run carries both RSRP grids, the view chooses one.
import test from "node:test";
import assert from "node:assert/strict";
import { withRsrpView } from "../src/infra/cellular/mapCells.js";

const map = {
  rsrpCombining: "sector-sum",
  sectors: [{ id: "s1" }, { id: "s2" }],
  antennas: [{ sectorId: "s2" }, { sectorId: "s1" }],
  bestDbm: [[-70, -72]],
  bestApIndex: [[0, 0]],
  sectorSumRsrpDbm: [[-70, -72]],
  strongestAntennaRsrpDbm: [[-73, -76]],
  bestAntennaIndex: [[0, 1]],
};

test("Best path shows the strongest antenna and its cell", () => {
  const v = withRsrpView(map, "strongest-antenna");
  assert.deepEqual(v.bestDbm, [[-73, -76]]);
  assert.deepEqual(v.bestApIndex, [[1, 0]]);
  assert.equal(v.rsrpCombining, "strongest-antenna");
});

test("Total shows the cell total, also for a run saved as Best path", () => {
  assert.equal(withRsrpView(map, "sector-sum"), map);
  const saved = { ...map, rsrpCombining: "strongest-antenna", bestDbm: map.strongestAntennaRsrpDbm };
  assert.deepEqual(withRsrpView(saved, "sector-sum").bestDbm, [[-70, -72]]);
});

test("an older map without both grids is left as it is", () => {
  const old = { bestDbm: [[-80]] };
  assert.equal(withRsrpView(old, "strongest-antenna"), old);
  assert.equal(withRsrpView(null, "sector-sum"), null);
});
