// The canonical RF signal-flow engine against the shared golden fixtures
// (contracts/rf-signal-flow/fixtures/golden.json). The Python engine runs the
// same fixtures in worker/tests/test_signal_flow.py.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  RF_ENGINE,
  TOLERANCE_DB,
  compositeDbm,
  dbmToWatts,
  evaluateSignalFlow,
  tableLoss,
  wattsToDbm,
} from "../src/infra/cellular/engine/signalFlow.js";

const golden = JSON.parse(readFileSync(new URL("../contracts/rf-signal-flow/fixtures/golden.json", import.meta.url), "utf8"));
const near = (actual, expected, label) => {
  if (expected === null) return assert.equal(actual, null, `${label}: expected null, got ${actual}`);
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= golden.toleranceDb, `${label}: expected ${expected}, got ${actual}`);
};

/** Shared with the cross-engine test: checks one result against a fixture's expectations. */
export function checkFixture(result, expect, name) {
  for (const a of expect.antennas || []) {
    const entry = result.antennas[a.componentId]?.ports?.[a.portId]?.find((e) => e.signalId === a.signalId);
    assert.ok(entry, `${name}: ${a.signalId} should reach ${a.componentId} ${a.portId}`);
    for (const field of ["inputDbm", "eirpDbm", "pathLossDb"]) if (field in a) near(entry[field], a[field], `${name} ${a.componentId}/${a.portId}/${a.signalId} ${field}`);
    if (a.chain) {
      assert.deepEqual(entry.chain.map((s) => s.kind), a.chain.map((s) => s[0]), `${name}: chain kinds`);
      a.chain.forEach(([, loss, after], i) => {
        near(entry.chain[i].lossDb, loss, `${name} step ${i} loss`);
        near(entry.chain[i].powerAfterDbm, after, `${name} step ${i} power`);
      });
    }
  }
  if (Array.isArray(expect.antennas) && !expect.antennas.length)
    for (const r of Object.values(result.antennas)) assert.equal(Object.values(r.ports).flat().filter((e) => e.evaluated).length, 0, `${name}: no antenna is fed`);
  for (const c of expect.cables || []) {
    const entry = result.cables[c.cableId]?.signals?.[c.signalId];
    assert.ok(entry, `${name}: ${c.signalId} should travel on ${c.cableId}`);
    for (const field of ["inputDbm", "cableDb", "connectorsDb", "outputDbm"]) if (field in c) near(entry[field], c[field], `${name} ${c.cableId} ${field}`);
  }
  for (const t of expect.transfers || []) {
    const entry = result.components[t.componentId]?.transfers.find((x) => x.signalId === t.signalId && x.inputPort === t.inputPort && x.outputPort === t.outputPort);
    assert.ok(entry, `${name}: transfer ${t.inputPort}→${t.outputPort}`);
    for (const field of ["inputDbm", "lossDb", "outputDbm"]) if (field in t) near(entry[field], t[field], `${name} transfer ${field}`);
  }
  for (const p of expect.ports || []) near(result.ports[p.key]?.compositeDbm, p.compositeDbm, `${name} port ${p.key}`);
  for (const c of expect.components || [])
    for (const field of ["compositeInDbm", "compositeOutDbm"]) if (field in c) near(result.components[c.componentId]?.[field], c[field], `${name} ${c.componentId} ${field}`);
  for (const [id, status] of Object.entries(expect.signalStatus || {}))
    assert.equal(result.signals.find((s) => s.signalId === id)?.status, status, `${name}: status of ${id}`);
  for (const [id, state] of Object.entries(expect.antennaStates || {})) assert.equal(result.antennas[id]?.state, state, `${name}: state of ${id}`);
  if (expect.issueCodes) assert.deepEqual(result.issues.map((i) => i.code).sort(), [...expect.issueCodes].sort(), `${name}: issue codes`);
}

for (const fixture of golden.cases)
  test(`golden fixture: ${fixture.name}`, () => {
    checkFixture(evaluateSignalFlow(fixture.input), fixture.expect, fixture.name);
  });

test("unit conversions use P(dBm) = 10·log10(P(W)) + 30", () => {
  assert.ok(Math.abs(wattsToDbm(20) - 43.0103) < 1e-4);
  assert.ok(Math.abs(dbmToWatts(43) - 19.9526) < 1e-4);
  assert.ok(Math.abs(wattsToDbm(dbmToWatts(37.25)) - 37.25) < 1e-12);
});

test("Test E: composite of two independent 30 dBm signals is 33.0103 dBm, not 60", () => {
  assert.ok(Math.abs(compositeDbm([30, 30]) - 33.0103) < 1e-4);
  assert.equal(compositeDbm([null, undefined]), null);
  assert.equal(compositeDbm([30, null]), 30);
});

test("table loss refuses to extrapolate outside the datasheet", () => {
  assert.equal(tableLoss([{ freqMHz: 700, loss: 1 }, { freqMHz: 2700, loss: 2 }], 3500).error.includes("no loss data"), true);
  assert.equal(tableLoss(2.5, 9999).loss, 2.5);
});

test("results are deterministic regardless of input order", () => {
  const fixture = golden.cases.find((c) => c.name.startsWith("D "));
  const shuffled = { ...fixture.input, components: [...fixture.input.components].reverse(), cables: [...fixture.input.cables].reverse(), sources: [...fixture.input.sources].reverse() };
  assert.deepEqual(JSON.stringify(evaluateSignalFlow(shuffled)), JSON.stringify(evaluateSignalFlow(fixture.input)));
});

test("single-carrier calculation evaluates only that carrier", () => {
  const fixture = golden.cases.find((c) => c.name.startsWith("D "));
  const r = evaluateSignalFlow(fixture.input, { carrierIds: ["c2100"] });
  assert.deepEqual(r.signals.map((s) => s.signalId), ["sB"]);
  assert.deepEqual(r.carrierIds, ["c2100"]);
  assert.equal(r.antennas.ant.ports.ant.length, 1);
});

test("passive power conservation: splitter and coupler outputs never exceed the input", () => {
  for (const name of ["B ", "C ", "G "]) {
    const fixture = golden.cases.find((c) => c.name.startsWith(name));
    const r = evaluateSignalFlow(fixture.input);
    for (const comp of Object.values(r.components)) {
      if (!Number.isFinite(comp.compositeInDbm) || !Number.isFinite(comp.compositeOutDbm)) continue;
      assert.ok(comp.compositeOutDbm <= comp.compositeInDbm + TOLERANCE_DB, `${name}${comp.componentId}: ${comp.compositeOutDbm} > ${comp.compositeInDbm}`);
    }
  }
});

test("the engine reports its version", () => {
  const r = evaluateSignalFlow({ carriers: [], sources: [], components: [], cables: [] });
  assert.deepEqual(r.engine, RF_ENGINE);
});
