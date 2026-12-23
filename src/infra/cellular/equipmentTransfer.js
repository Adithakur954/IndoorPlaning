// How each kind of DAS equipment moves a signal from a physical input port to
// a physical output port: resolved from the catalogue into the explicit loss
// matrix of the RF signal-flow contract (engine/signalFlow.js). Nothing here
// is invented: a model without the data the calculation needs is returned as
// { kind: "unsupported", reason }.
//
// Catalogue fields read (all optional unless stated):
//   splitters:  ways, datasheetInsertionLossDb | insertionLossDb | excessLossDb,
//               portLosses: { in: { out1: dB | [{ freqMHz, loss }] } }  (unequal split)
//   couplers:   tapLossDb, throughLossDb | couplingDb (+ excessLossDb), portLosses
//   inline (combiners and inline parts):
//               lossDb                          legacy generic insertion loss (one feed)
//               transfer: { provenance: "datasheet" | "user-defined", reference,
//                           paths: [{ input, output, loss: dB | [{ freqMHz, loss }],
//                                     fromMHz?, toMHz? }],
//                           isolation?: [{ from, to, db }] }      multi-input model
//   risers:     lossDb (a floor transition alone adds no loss)
//   every part: fromMHz / toMHz (or freqMinMHz / freqMaxMHz), maxPowerW

import { couplerThroughLossDb, couplerTapLossDb, splitterLossDb } from "./engine/passive.js";
import { dasFrequencyRange } from "./engine/partCompatibility.js";

const finite = (v) => typeof v === "number" && Number.isFinite(v);
const lossValue = (v) => (finite(v) && v >= 0) || (Array.isArray(v) && v.length && v.every((r) => finite(r?.freqMHz) && finite(r?.loss) && r.loss >= 0));
const passband = (part) => {
  const [lo, hi] = dasFrequencyRange(part);
  return { fromMHz: finite(lo) ? lo : null, toMHz: finite(hi) ? hi : null };
};
const GROUP = { splitter: "splitters", coupler: "couplers", combiner: "inline", riser: "risers" };

/** The catalogue model of a DAS part, or null. */
export const partModel = (item, catalogue) => catalogue[GROUP[item?.dasType]]?.[item?.partId] || null;

function matrixFromPortLosses(part, ins, outs, basis) {
  const paths = [];
  for (const input of ins)
    for (const output of outs) {
      const loss = part.portLosses?.[input]?.[output];
      if (loss == null) continue;
      if (!lossValue(loss)) return { error: `invalid loss from ${input} to ${output}` };
      paths.push({ input, output, loss, basis });
    }
  return { paths };
}

/**
 * The transfer model of one component.
 * item: the plan source; ports: its physical ports (componentPorts).
 */
export function resolveTransfer(item, catalogue, ports) {
  const ins = ports.filter((p) => p.direction !== "out").map((p) => p.id);
  const outs = ports.filter((p) => p.direction !== "in").map((p) => p.id);
  const unsupported = (reason) => ({ kind: "unsupported", reason });
  const type = item?.dasType;
  if (type === "riser") {
    const model = catalogue.risers?.[item.partId];
    const loss = model?.lossDb ?? 0;
    if (ports.some((p) => p.primaryChannel && !item.logicalRiser) && !lossValue(loss)) return unsupported("the riser model has an invalid loss");
    // a geometric floor transition adds no loss; only a real part's own loss counts
    return { kind: "matrix", multiInput: ins.length > 1, fromMHz: null, toMHz: null, provenance: model?.source || "floor transition",
      paths: ports.filter((p) => p.direction === "in" && outs.includes(p.pairedPortId))
        .map((p) => ({ input: p.id, output: p.pairedPortId, loss: p.primaryChannel && !item.logicalRiser ? loss : 0, basis: "riser" })) };
  }
  const model = partModel(item, catalogue);
  if (!model) return unsupported(item?.partId ? `model "${item.partId}" is not in the equipment catalogue` : "no equipment model is chosen");
  const band = passband(model);
  const provenance = model.transfer?.provenance === "user-defined" ? "user-defined engineering model" : model.source || model.model || null;
  if (type === "splitter") {
    if (model.portLosses) {
      const m = matrixFromPortLosses(model, ins, outs, "datasheet-port");
      if (m.error) return unsupported(m.error);
      return { kind: "matrix", multiInput: false, ...band, provenance, paths: m.paths };
    }
    const loss = splitterLossDb(model);
    if (!lossValue(loss)) return unsupported("the splitter model has no insertion loss");
    const basis = Number.isFinite(model.datasheetInsertionLossDb) || (Number.isFinite(model.insertionLossDb) && !Number.isFinite(model.excessLossDb))
      ? "datasheet-total" : "ideal-split-plus-excess";
    return { kind: "matrix", multiInput: false, ...band, provenance, paths: ins.flatMap((input) => outs.map((output) => ({ input, output, loss, basis }))) };
  }
  if (type === "coupler") {
    if (model.portLosses) {
      const m = matrixFromPortLosses(model, ins, outs, "datasheet-port");
      if (m.error) return unsupported(m.error);
      return { kind: "matrix", multiInput: false, ...band, provenance, paths: m.paths };
    }
    const through = couplerThroughLossDb(model);
    const tap = couplerTapLossDb(model);
    if (!lossValue(through) || !lossValue(tap)) return unsupported("the coupler model has no through or tap loss");
    return { kind: "matrix", multiInput: false, ...band, provenance, paths: ins.flatMap((input) => [
      ...(outs.includes("through") ? [{ input, output: "through", loss: through, basis: "coupler-through" }] : []),
      ...(outs.includes("tap") ? [{ input, output: "tap", loss: tap, basis: "coupler-tap" }] : []),
    ]) };
  }
  if (type === "combiner") {
    if (model.transfer) {
      const paths = [];
      for (const p of model.transfer.paths || []) {
        if (!ins.includes(p.input) || !outs.includes(p.output)) return unsupported(`invalid transfer matrix: no port ${!ins.includes(p.input) ? p.input : p.output}`);
        if (!lossValue(p.loss)) return unsupported(`invalid transfer matrix: loss ${p.input} → ${p.output}`);
        if (p.fromMHz != null && p.toMHz != null && !(p.toMHz >= p.fromMHz)) return unsupported(`invalid transfer matrix: passband ${p.input} → ${p.output}`);
        paths.push({ input: p.input, output: p.output, loss: p.loss, ...(finite(p.fromMHz) && { fromMHz: p.fromMHz }), ...(finite(p.toMHz) && { toMHz: p.toMHz }),
          basis: model.transfer.provenance === "user-defined" ? "user-defined" : "transfer-matrix" });
      }
      if (!paths.length) return unsupported("the transfer matrix is empty");
      const covered = new Set(paths.map((p) => p.input));
      return { kind: "matrix", multiInput: ins.length > 1 && ins.every((id) => covered.has(id)), ...band, provenance, paths };
    }
    if (model.portLosses && ins.some((id) => model.portLosses[id])) {
      const m = matrixFromPortLosses(model, ins, outs, "datasheet-port");
      if (m.error) return unsupported(m.error);
      const covered = new Set(m.paths.map((p) => p.input));
      return { kind: "matrix", multiInput: ins.length > 1 && ins.every((id) => covered.has(id)), ...band, provenance, paths: m.paths };
    }
    // legacy generic insertion loss: one feed, the historical behaviour
    if (!lossValue(model.lossDb)) return unsupported("the model has no insertion loss");
    return { kind: "matrix", multiInput: false, ...band, provenance, legacy: true,
      paths: ins.flatMap((input) => outs.map((output) => ({ input, output, loss: model.lossDb, basis: "legacy-generic" }))) };
  }
  return unsupported(`no transfer model for ${type || item?.kind}`);
}

/** True when the component may carry signals on several inputs at once. */
export const supportsMultiInput = (item, catalogue, ports) => {
  const t = resolveTransfer(item, catalogue, ports);
  return t.kind === "matrix" && t.multiInput;
};
