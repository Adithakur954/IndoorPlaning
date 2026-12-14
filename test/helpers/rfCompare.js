// Shared by the cross-engine tests (JavaScript, Python, Rust): deep equality
// within the contract tolerance, and seeded random rf-signal-flow networks.
import assert from "node:assert/strict";
import { TOLERANCE_DB } from "../../src/infra/cellular/engine/signalFlow.js";

/** Deep equality with numbers compared to the contract tolerance. */
export function same(a, b, where = "$") {
  if (typeof a === "number" && typeof b === "number") {
    assert.ok(Math.abs(a - b) <= TOLERANCE_DB, `${where}: ${a} vs ${b}`);
    return;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    assert.ok(Array.isArray(a) && Array.isArray(b), `${where}: array mismatch`);
    assert.equal(a.length, b.length, `${where}: length ${a.length} vs ${b.length}`);
    a.forEach((x, i) => same(x, b[i], `${where}[${i}]`));
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).filter((k) => a[k] !== undefined).sort();
    const kb = Object.keys(b).sort();
    assert.deepEqual(ka, kb, `${where}: keys`);
    for (const k of ka) same(a[k], b[k], `${where}.${k}`);
    return;
  }
  assert.equal(a, b, `${where}`);
}
// ---------------------------------------------------------------- random networks

export function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** A random tree-or-DAG network: BTS ports, splitters, couplers, combiners, risers and antennas. */
export function randomNetwork(seed) {
  const r = rng(seed);
  const pick = (xs) => xs[Math.floor(r() * xs.length)];
  const carriers = [
    { id: "c7", operator: "OpA", technology: "LTE", band: "B28", dlFreqMHz: 763, bandwidthMHz: 10, predictionSupported: true },
    { id: "c18", operator: "OpA", technology: "LTE", band: "B3", dlFreqMHz: 1842.5, bandwidthMHz: 20, predictionSupported: true },
    { id: "c21", operator: "OpB", technology: "LTE", band: "B1", dlFreqMHz: 2140, bandwidthMHz: 15, predictionSupported: true },
    { id: "c35", operator: "OpC", technology: "NR", band: "n78", dlFreqMHz: 3500, bandwidthMHz: 100, predictionSupported: true },
  ];
  const components = [];
  const cables = [];
  const sources = [];
  const open = [];
  const port = (id, direction) => ({ id, direction, enabled: r() > 0.04 });
  const cableTable = [{ freqMHz: 700, loss: 3.1 + r() }, { freqMHz: 2200, loss: 6 + r() * 2 }, { freqMHz: 3600, loss: 8 + r() * 3 }];
  const cable = (from, to) => cables.push({
    id: `k${cables.length + 1}`, from, to, lengthM: Math.round(r() * 600) / 10,
    lossDbPer100m: r() < 0.15 ? [{ freqMHz: 700, loss: 4 }, { freqMHz: 2200, loss: 7 }] : cableTable,
    connectors: Math.floor(r() * 3), connectorLossDb: 0.2, ...(r() < 0.2 ? { extraLossDb: Math.round(r() * 20) / 10 } : {}),
  });
  const nBts = 1 + Math.floor(r() * 3);
  for (let b = 0; b < nBts; b++) {
    const ports = Array.from({ length: 1 + Math.floor(r() * 2) }, (_, i) => port(`p${i + 1}`, "out"));
    components.push({ id: `bts${b}`, type: "bts", ports });
    for (const p of ports) {
      const carrier = pick(carriers);
      const n = r() < 0.2 ? 2 : 1;
      for (let i = 0; i < n; i++) {
        const c = i ? pick(carriers) : carrier;
        const unevaluated = r() < 0.05;
        sources.push({ signalId: `s${sources.length}`, carrierId: c.id, btsId: `bts${b}`, radioUnitId: `ru${b}`, portId: p.id, origin: "radio-unit",
          sectorId: "sec1", branch: "main", configuredPowerDbm: 46, allocatedPowerDbm: unevaluated ? null : 30 + Math.round(r() * 160) / 10,
          status: unevaluated ? "unevaluated" : "ok", ...(unevaluated ? { reasons: ["no power allocation"] } : {}) });
      }
      open.push({ componentId: `bts${b}`, portId: p.id });
    }
  }
  let n = 0;
  const take = () => open.splice(Math.floor(r() * open.length), 1)[0];
  while (open.length && n < 40) {
    const from = take();
    const id = `x${n++}`;
    const kind = r();
    if (kind < 0.3) {
      const ways = 2 + Math.floor(r() * 3);
      const outs = Array.from({ length: ways }, (_, i) => port(`out${i + 1}`, "out"));
      const loss = 10 * Math.log10(ways) + 0.3 + r() * 0.4;
      components.push({ id, type: "splitter", maxPowerW: pick([null, 50, 200]), ports: [port("in", "in"), ...outs],
        transfer: { kind: "matrix", multiInput: false, fromMHz: 698, toMHz: 3800, paths: outs.map((o) => ({ input: "in", output: o.id, loss, basis: "datasheet-total" })) } });
      cable(from, { componentId: id, portId: "in" });
      for (const o of outs) open.push({ componentId: id, portId: o.id });
    } else if (kind < 0.45) {
      components.push({ id, type: "coupler", ports: [port("in", "in"), port("through", "out"), port("tap", "out")],
        transfer: { kind: "matrix", multiInput: false, fromMHz: 698, toMHz: 2700, paths: [
          { input: "in", output: "through", loss: 0.5 + r(), basis: "coupler-through" }, { input: "in", output: "tap", loss: pick([6, 10, 15]), basis: "coupler-tap" }] } });
      cable(from, { componentId: id, portId: "in" });
      open.push({ componentId: id, portId: "through" }, { componentId: id, portId: "tap" });
    } else if (kind < 0.6 && open.length) {
      const other = take();
      const multi = r() > 0.15;
      components.push({ id, type: "combiner", maxPowerW: pick([null, 20, 100]), ports: [port("in1", "in"), port("in2", "in"), port("out", "out")],
        transfer: { kind: "matrix", multiInput: multi, fromMHz: 698, toMHz: 3800, paths: [
          { input: "in1", output: "out", loss: [{ freqMHz: 700, loss: 0.6 }, { freqMHz: 3800, loss: 1.4 + r() }], basis: "transfer-matrix" },
          { input: "in2", output: "out", loss: 3 + r(), fromMHz: pick([698, 1700]), toMHz: pick([2700, 3800]), basis: "transfer-matrix" }] } });
      cable(from, { componentId: id, portId: "in1" });
      cable(other, { componentId: id, portId: "in2" });
      open.push({ componentId: id, portId: "out" });
    } else if (kind < 0.7) {
      components.push({ id, type: "riser", ports: [port("in", "in"), port("out", "out")],
        transfer: { kind: "matrix", multiInput: false, fromMHz: null, toMHz: null, paths: [{ input: "in", output: "out", loss: 0, basis: "riser" }] } });
      cable(from, { componentId: id, portId: "in" });
      open.push({ componentId: id, portId: "out" });
    } else {
      antennaAt(from, id);
    }
  }
  for (const from of open.splice(0)) antennaAt(from, `x${n++}`);
  if (r() < 0.1) components.push({ id: "lonely", type: "antenna", ports: [{ id: "ant", direction: "in", enabled: true }], gainDbi: { c18: 2 } });
  function antennaAt(from, id) {
    const gainDbi = Object.fromEntries(carriers.map((c) => [c.id, r() < 0.05 ? null : Math.round(r() * 60) / 10]));
    components.push({ id, type: "antenna", ports: [{ id: "ant", direction: "in", enabled: true }], gainDbi });
    cable(from, { componentId: id, portId: "ant" });
  }
  // shuffle the declaration order: results must not depend on it
  const shuffle = (xs) => xs.map((x) => [r(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return { carriers, sources: shuffle(sources), components: shuffle(components), cables: shuffle(cables) };
}

