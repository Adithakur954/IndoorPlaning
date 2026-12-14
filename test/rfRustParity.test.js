// Cross-engine parity: the Rust engine (rfcore/, loaded as WebAssembly) and the
// JavaScript reference engine (src/infra/cellular/engine/signalFlow.js) evaluate
// the same rf-signal-flow contracts and must agree on every signal, port, cable,
// component and antenna result (within the contract tolerance), on every issue
// and refusal, and on the antenna feeds the application uses.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { evaluateSignalFlow } from "../src/infra/cellular/engine/signalFlow.js";
import { carrierFeeds, rfSignalContract, rfSignalContractFor } from "../src/infra/cellular/rfSignals.js";
import { cellularOf } from "../src/infra/cellular/model.js";
import { rfAntennaFeedsRust, rfEngineMeta, rfReady, rfSignalFlowRust } from "../src/infra/cellular/rfEngine.js";
import { legacyPlan, multiOperator } from "./helpers/rfPlans.js";
import { randomNetwork, same } from "./helpers/rfCompare.js";
import { checkFixture } from "./rfSignalFlow.test.js";

await rfReady;
const golden = JSON.parse(readFileSync(new URL("../contracts/rf-signal-flow/fixtures/golden.json", import.meta.url), "utf8"));
const js = (input, carrierIds) => JSON.parse(JSON.stringify(evaluateSignalFlow(input, carrierIds ? { carrierIds } : {})));

test("the Rust engine reports the same signal-flow engine version", () => {
  const meta = rfEngineMeta();
  assert.deepEqual(meta.engine.signalFlow, { name: "port-rf-signal-flow", version: "1.0.0", contract: 1 });
});

test("Rust passes the golden fixtures and equals JavaScript on each", () => {
  for (const c of golden.cases) {
    const rust = rfSignalFlowRust(c.input, c.carrierIds || null);
    checkFixture(rust, c.expect, `rust ${c.name}`);
    same(js(c.input, c.carrierIds), rust, c.name);
  }
});

test("Rust equals JavaScript on application contracts, per carrier, with the same antenna feeds", () => {
  for (const [name, plan] of Object.entries({ multiOperator: multiOperator(), legacy: legacyPlan() })) {
    const full = rfSignalContract(plan).input;
    same(js(full), rfSignalFlowRust(full), name);
    const sectors = cellularOf(plan).sectors;
    const defaultSectors = Object.fromEntries(plan.sources.filter((s) => s.kind === "cellular").map((a) => [a.id, a.sectorId || sectors[0]?.id || null]));
    for (const carrier of full.carriers) {
      const contract = rfSignalContractFor(plan, carrier.id);
      same(js(contract, [carrier.id]), rfSignalFlowRust(contract, [carrier.id]), `${name}/${carrier.id}`);
      const want = carrierFeeds(plan, carrier.id);
      const got = rfAntennaFeedsRust(full, carrier.id, defaultSectors);
      assert.equal(Boolean(got.error), want.problems.length > 0, `${name}/${carrier.id}: JS ${JSON.stringify(want.problems)} vs Rust ${got.error}`);
      if (got.error) continue;
      const jsFeeds = Object.fromEntries(Object.entries(want.antennas).map(([id, f]) => [id, f.powerDbm]));
      same(jsFeeds, Object.fromEntries(Object.entries(got.feeds).map(([id, f]) => [id, f.powerDbm])), `${name}/${carrier.id} feeds`);
    }
  }
});

test("Rust equals JavaScript on 200 seeded random networks, all carriers and each carrier", () => {
  let antennas = 0;
  let issues = 0;
  for (let i = 0; i < 200; i++) {
    const seed = 1000 + i * 7919;
    const net = randomNetwork(seed);
    const flow = js(net);
    same(flow, rfSignalFlowRust(net), `seed ${seed}`);
    for (const c of net.carriers) same(js(net, [c.id]), rfSignalFlowRust(net, [c.id]), `seed ${seed} ${c.id}`);
    antennas += Object.keys(flow.antennas).length;
    issues += flow.issues.length;
  }
  assert.ok(antennas > 600, `random networks exercised ${antennas} antennas`);
  assert.ok(issues > 50, `random networks exercised ${issues} issues`);
});
