// Cross-engine parity: the JavaScript engine (src/infra/cellular/engine/signalFlow.js)
// and the Python worker (worker/cellular_worker/signal_flow.py) evaluate the same
// rf-signal-flow contracts and must agree on every port, cable, component and
// antenna result (within the contract tolerance) and on every refusal.
// Skipped when the worker's Python environment is not installed.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { evaluateSignalFlow } from "../src/infra/cellular/engine/signalFlow.js";
import { carrierFeeds, rfSignalContract, rfSignalContractFor } from "../src/infra/cellular/rfSignals.js";
import { legacyPlan, multiOperator } from "./helpers/rfPlans.js";
import { randomNetwork, same } from "./helpers/rfCompare.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const worker = path.join(root, "worker");
const python = [path.join(worker, ".venv", "Scripts", "python.exe"), path.join(worker, ".venv", "bin", "python")].find(existsSync);
const golden = JSON.parse(readFileSync(path.join(root, "contracts", "rf-signal-flow", "fixtures", "golden.json"), "utf8"));

function runPython(cases) {
  const r = spawnSync(python, ["-m", "cellular_worker", "--rf-signal-flow"], { cwd: worker, input: JSON.stringify({ cases }), encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const js = (input, carrierIds) => JSON.parse(JSON.stringify(evaluateSignalFlow(input, carrierIds ? { carrierIds } : {})));

// ---------------------------------------------------------------- tests

test("parity: golden fixtures", { skip: !python && "worker Python environment not installed" }, () => {
  const out = runPython(golden.cases.map((c) => ({ contract: c.input, carrierIds: c.carrierIds })));
  golden.cases.forEach((c, i) => same(js(c.input, c.carrierIds), out.results[i].flow, c.name));
});

test("parity: application contracts (multi-operator, legacy) and antenna feeds", { skip: !python && "worker Python environment not installed" }, () => {
  const plans = { multiOperator: multiOperator(), legacy: legacyPlan() };
  const cases = [];
  const expected = [];
  for (const [name, plan] of Object.entries(plans)) {
    const full = rfSignalContract(plan).input;
    cases.push({ contract: full });
    expected.push({ name, flow: js(full) });
    for (const carrier of full.carriers) {
      const contract = rfSignalContractFor(plan, carrier.id);
      cases.push({ contract, feedsFor: carrier.id });
      expected.push({ name: `${name}/${carrier.id}`, flow: js(contract, [carrier.id]), feeds: carrierFeeds(plan, carrier.id) });
    }
  }
  const out = runPython(cases);
  expected.forEach((e, i) => {
    const py = out.results[i];
    same(e.flow, py.flow, e.name);
    if (!e.feeds) return;
    // refusals agree; otherwise every emitting antenna gets the same input power
    assert.equal(Boolean(py.error), e.feeds.problems.length > 0, `${e.name}: JS problems ${JSON.stringify(e.feeds.problems)} vs Python ${py.error}`);
    if (py.error) return;
    const jsFeeds = Object.fromEntries(Object.entries(e.feeds.antennas).filter(([, f]) => f.origin !== "manual").map(([id, f]) => [id, f.powerDbm]));
    const pyFeeds = Object.fromEntries(Object.entries(py.feeds).map(([id, f]) => [id, f.powerDbm]));
    same(jsFeeds, pyFeeds, `${e.name} feeds`);
  });
});

test("parity: 60 seeded random networks", { skip: !python && "worker Python environment not installed" }, () => {
  const seeds = Array.from({ length: 60 }, (_, i) => 1000 + i * 7919);
  const nets = seeds.map(randomNetwork);
  const out = runPython(nets.map((contract) => ({ contract })));
  let antennas = 0;
  nets.forEach((net, i) => {
    const flow = js(net);
    same(flow, out.results[i].flow, `seed ${seeds[i]}`);
    antennas += Object.keys(flow.antennas).length;
  });
  assert.ok(antennas > 200, `random networks exercised ${antennas} antennas`);
});
