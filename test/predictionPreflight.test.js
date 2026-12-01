// Milestone 2: metric registry, availability from worker capabilities, preflight.
import test from "node:test";
import assert from "node:assert/strict";
import { METRICS, formatMetricValue, metricAvailability, metricById, metricsFor } from "../src/infra/prediction/metrics.js";
import { LEGACY_CAPABILITIES } from "../src/infra/prediction/capabilities.js";
import { preflight, gridCellEstimate } from "../src/infra/prediction/preflight.js";
import { cellularContractRequest, wifiContractRequest } from "../src/infra/prediction/adapters.js";
import { buildCellularRequest } from "../src/infra/cellular/request.js";
import { cellPlan, dasPlan, band2300 } from "./fixtures/predictionPlans.js";

const caps = LEGACY_CAPABILITIES;
const lteRequest = (plan = cellPlan()) => cellularContractRequest(plan, buildCellularRequest(plan, "c1").request, { requestId: "t" });
const wifiRequest = (plan = cellPlan(), settings = {}) =>
  wifiContractRequest(plan, { resolutionM: 1, maxDepth: 5, samplesPerTx: 1e6, ...settings }, { floorIds: ["f0"], requestId: "w" });
const codes = (r, severity) => r.findings.filter((f) => !severity || f.severity === severity).map((f) => f.code);

test("the registry defines every specified metric once, with unit, display and statistics rules", () => {
  const ids = METRICS.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ["rsrp", "rsrq", "rssiCarrier", "sinr", "bestServer", "bestAntenna", "dominance", "overlap", "pathLoss", "throughputDl", "throughputUl", "cqi", "delaySpread", "mimoRank",
    "rssi", "snr", "bestAp", "secondaryCoverage", "cci", "aci", "channelOverlap", "roaming", "phyRate", "airtime", "capacity"])
    assert.ok(metricById(id), id);
  for (const m of METRICS) {
    assert.ok(m.name && m.unit && m.technologies.length && typeof m.format === "function", m.id);
    if (m.unit === "dBm" || m.unit === "dB") assert.equal(m.statistics.averaging, "median", `${m.id}: no mean in dB`);
    if (m.kind === "categorical") assert.equal(m.statistics.averaging, "none");
  }
  assert.equal(formatMetricValue("rsrp", -95.24), "-95.2 dBm");
  assert.equal(formatMetricValue("rsrp", null), "no signal");
  assert.equal(formatMetricValue("bestServer", 1, { name: "Sector 2" }), "Sector 2");
});

test("only metrics the worker reports are available; the others say why", () => {
  assert.deepEqual(metricAvailability("rssi", caps, "wifi"), { available: true, reason: null });
  const wifiSinr = metricAvailability("sinr", caps, "wifi");
  assert.equal(wifiSinr.available, false);
  assert.match(wifiSinr.reason, /not computed by the connected prediction worker/);
  assert.equal(metricAvailability("sinr", caps, "lte").available, true);
  assert.equal(metricAvailability("rsrq", caps, "nr").available, false);
  assert.match(metricAvailability("rsrp", caps, "wifi").reason, /does not apply to Wi-Fi/);
  const wifi = metricsFor("wifi", caps);
  assert.deepEqual(wifi.filter((m) => m.available).map((m) => m.id).sort(), ["bestAp", "rssi", "snr", "totalPower"]);
  assert.ok(wifi.some((m) => m.id === "throughputDl" && !m.available), "throughput stays off");
});

test("a valid LTE request passes preflight with only information", () => {
  const r = preflight({ plan: cellPlan(), request: lteRequest(), caps });
  assert.equal(r.blocking, false, JSON.stringify(r.findings.filter((f) => f.severity === "error")));
  assert.ok(codes(r, "info").includes("estimate"));
  assert.equal(r.estimate.transmitters, 2);
  assert.ok(r.estimate.cells > 0);
});

test("errors block the run: unsupported metric, out-of-range settings, bad power, missing pattern, unsupported frequency", () => {
  const req = lteRequest();
  const bad = {
    ...req,
    metrics: [...req.metrics, "rsrq"],
    solver: { ...req.solver, maxDepth: 25 },
    receivers: { ...req.receivers, heightsM: [1.5, 2.5] },
    transmitters: req.transmitters.map((t, i) =>
      i === 0 ? { ...t, power: { ...t.power, dBm: 75 } } : { ...t, antenna: { ...t.antenna, patternId: "missing@1" } },
    ),
    carriers: req.carriers.map((c) => ({ ...c, frequencyMHz: 9000 })),
  };
  const r = preflight({ plan: cellPlan(), request: bad, caps });
  assert.equal(r.blocking, true);
  const errs = codes(r, "error");
  for (const c of ["metric", "solver", "unsupported", "tx-power", "pattern-missing", "frequency"]) assert.ok(errs.includes(c), c);
  assert.ok(r.findings.some((f) => /multiple receiver heights/.test(f.message)));
  assert.equal(r.findings[0].severity, "error", "errors first");
});

test("warnings: estimated DAS route, conflicts, transmitter outside the area, ceiling, oversize grid", () => {
  const das = dasPlan();
  const built = buildCellularRequest(das, band2300.id);
  const req = cellularContractRequest(das, built.request, { requestId: "d", dasFed: { a1: { sourceId: "src", estimated: true } } });
  const moved = { ...req, transmitters: req.transmitters.map((t, i) => (i === 2 ? { ...t, positionM: { ...t.positionM, x: 500 } } : t)) };
  const plan = { ...das, wallConflicts: [{ id: "k", floorId: "f0", x1: 0, z1: 0, x2: 1, z2: 0, keptMaterial: "brick", lostMaterial: "glass" }] };
  const r = preflight({ plan, request: moved, caps, notes: built.notes });
  const warns = codes(r, "warning");
  for (const c of ["das-estimated", "wall-conflicts", "tx-outside", "builder"]) assert.ok(warns.includes(c), c);
  // a 1 cm grid over a 30 x 20 m floor: 6 million cells is over the 1 million per map
  const fine = preflight({ plan: das, request: { ...req, receivers: { ...req.receivers, gridSizeM: 0.1 } }, caps });
  assert.equal(fine.blocking, false, "0.1 m on 30 x 20 m is 60,000 cells");
  const huge = { ...req, receivers: { ...req.receivers, gridSizeM: 0.1, areas: [{ floorId: "f0", include: [{ outer: [{ x: 0, z: 0 }, { x: 200, z: 0 }, { x: 200, z: 100 }, { x: 0, z: 100 }] }] }] } };
  assert.ok(codes(preflight({ plan: das, request: huge, caps }), "error").includes("grid-size"));
  assert.equal(gridCellEstimate(huge).cells, 2000 * 1000);
});

test("Wi-Fi: a Wi-Fi SINR request is refused before the run; an AP without height is a warning", () => {
  const req = wifiRequest();
  assert.equal(preflight({ plan: cellPlan(), request: req, caps }).blocking, false);
  const sinr = preflight({ plan: cellPlan(), request: { ...req, metrics: [...req.metrics, "sinr"] }, caps });
  assert.equal(sinr.blocking, true);
  assert.ok(sinr.findings.some((f) => f.code === "metric" && /SINR/.test(f.message)));
  const plan = cellPlan();
  plan.sources = plan.sources.map((s) => (s.id === "ap1" ? { ...s, heightM: undefined } : s));
  assert.ok(codes(preflight({ plan, request: wifiRequest(plan), caps }), "warning").includes("tx-height-estimated"));
});

test("geometry and material errors from the project block the run", () => {
  const plan = cellPlan();
  plan.materialOverrides = { concrete: { lossDb: "-5" } };
  const r = preflight({ plan, request: lteRequest(plan), caps });
  assert.ok(codes(r, "error").includes("material"));
  const noRooms = { ...cellPlan(), rooms: [] };
  const req = lteRequest();
  assert.ok(codes(preflight({ plan: noRooms, request: req, caps }), "error").includes("no-geometry"));
});
