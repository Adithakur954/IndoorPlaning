// Combiners fed on several inputs whose model has no multi-input transfer data
// (only one generic insertion loss, as the built-in "Combiner 2x1"): the RF
// calculation refuses them (equipmentTransfer.js invents nothing). The user can
// state that the model's own insertion loss holds for every input → output
// path; that statement is stored in the project's catalogue as a user-defined
// engineering model (transfer.provenance "user-defined"), never as datasheet
// data, and the built-in catalogue is left as it is.

import { dasCatalogue } from "./dasCatalogue.js";
import { cellularOf } from "./model.js";
import { componentPorts } from "./physicalPorts.js";
import { partModel, supportsMultiInput } from "./equipmentTransfer.js";

const finiteLoss = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * The combiner models that block the RF calculation: [{ partId, model, names }]
 * — one entry per model, with the names of the combiners using it that have
 * more than one fed input. Only models with a usable insertion loss are listed
 * (the loss the user is asked to confirm for every input).
 */
export function combinersMissingTransfer(plan) {
  const catalogue = dasCatalogue(plan);
  const cables = cellularOf(plan).cables || [];
  const fed = new Map();
  for (const c of cables) fed.set(c.to, (fed.get(c.to) || 0) + 1);
  const byModel = new Map();
  for (const item of plan.sources || []) {
    if (item.dasType !== "combiner" || (fed.get(item.id) || 0) < 2) continue;
    const ports = componentPorts(plan, item);
    if (supportsMultiInput(item, catalogue, ports)) continue;
    const model = partModel(item, catalogue);
    if (!model || model.transfer || !finiteLoss(model.lossDb)) continue;
    const entry = byModel.get(item.partId) || { partId: item.partId, model, names: [] };
    entry.names.push(item.name || item.id);
    byModel.set(item.partId, entry);
  }
  return [...byModel.values()];
}

/**
 * The plan with the combiner model `partId` given a user-defined transfer
 * model: its insertion loss on every input → output path. Unchanged when the
 * model is unknown, already has transfer data or has no usable loss.
 */
export function withPerInputLoss(plan, partId) {
  const catalogue = dasCatalogue(plan);
  const model = catalogue.inline?.[partId];
  if (!model || model.transfer || !finiteLoss(model.lossDb)) return plan;
  // the ports come from the model (every combiner of this model has the same)
  const sample = (plan.sources || []).find((s) => s.dasType === "combiner" && s.partId === partId);
  if (!sample) return plan;
  const ports = componentPorts(plan, sample);
  const ins = ports.filter((p) => p.direction === "in").map((p) => p.id);
  const outs = ports.filter((p) => p.direction === "out").map((p) => p.id);
  if (!ins.length || !outs.length) return plan;
  const transfer = {
    provenance: "user-defined",
    reference: `insertion loss ${model.lossDb} dB of ${model.model || model.name || partId} applied to every input (set by the user in the network check)`,
    paths: ins.flatMap((input) => outs.map((output) => ({ input, output, loss: model.lossDb }))),
  };
  const cellular = cellularOf(plan);
  const own = cellular.catalogue || {};
  return {
    ...plan,
    cellular: {
      ...plan.cellular,
      catalogue: { ...own, inline: { ...(own.inline || {}), [partId]: { ...model, transfer } } },
    },
  };
}
