import { useEffect, useMemo, useRef, useState } from "react";
import { cancelDasDesign, submitDasDesign } from "../services/cellular.js";
import { getMap, uploadScene, waitForSimulation } from "../services/simulation.js";
import { buildingStamp } from "../utils/savedResults.js";
import { buildSceneZip } from "../utils/sceneExport.js";
import { applyDasDesign, dasDesignInput } from "../infra/cellular/designInput.js";
import { rfReadiness } from "../infra/cellular/physicalPorts.js";
import { usesPortAwareRf } from "../infra/cellular/rfSignals.js";

export const dasComparisonStamp = (plan) => JSON.stringify([
  buildingStamp(plan), plan.sources, plan.furniture, plan.rf?.newCellHeightM,
  plan.cellular, plan.infrastructure, plan.cabling?.pathway,
]);

export function useDasComparison(plan, carrierId, onDisplay, floorId) {
  const [run, setRun] = useState(null);
  const [view, setView] = useState(null);
  const pending = useRef(null);
  const stamp = useMemo(() => dasComparisonStamp(plan), [plan]);
  const current = run?.stamp === stamp && run.carrierId === carrierId ? run : null;

  function cancelPending() {
    const task = pending.current;
    pending.current = null;
    task?.controller.abort();
    if (task?.jobId) cancelDasDesign(task.jobId).catch(() => {});
  }

  useEffect(() => () => cancelPending(), [stamp, carrierId, floorId]);

  async function execute(action, floorId, options, seed) {
    cancelPending();
    const task = { controller: new AbortController() };
    pending.current = task;
    const { signal } = task.controller;
    const meta = { stamp, carrierId, floorId, seed, action };
    const phase = (label) => { if (!signal.aborted) setRun({ ...meta, phase: label }); };
    try {
      // the optimiser evaluates the network with the same tree engine
      const readiness = rfReadiness(plan);
      if (!readiness.ready) throw Error(`Optimisation unavailable: ${readiness.problems.join(" ")}`);
      // the optimiser's topology and power model is the single-feed tree with BTS power per carrier
      if (usesPortAwareRf(plan))
        throw Error("Optimisation unavailable: the optimiser supports single-feed networks with BTS power per carrier. This network uses radio unit ports or multi-input equipment, which it cannot change or evaluate yet.");
      phase(action === "preview" ? "Calculating DAS preview" : "Preparing comparison");
      let sceneId;
      if (action === "compare") {
        const { blob } = await buildSceneZip(plan, { sources: "none" });
        if (signal.aborted) return null;
        ({ sceneId } = await uploadScene(blob));
      }
      if (signal.aborted) return null;
      const design = dasDesignInput(plan, carrierId, floorId, options);
      const job = await submitDasDesign(action, design, sceneId);
      if (signal.aborted) {
        await cancelDasDesign(job.id).catch(() => {});
        return null;
      }
      task.jobId = job.id;
      const { result } = await waitForSimulation(job.id, {
        signal, onStatus: (status, progress) =>
          phase(progress?.phase || (status === "queued" ? "Queued" : "Calculating DAS design")),
      });
      if (signal.aborted) return null;
      const proposal = applyDasDesign(plan, result.design);
      if (action === "preview") {
        setRun(null);
        return { ...result, plan: proposal };
      }
      const read = async (reference) => ({ result: reference.result, map: await getMap(job.id, reference.file) });
      const [manual, optimized] = await Promise.all([read(result.manualPrediction), read(result.optimizedPrediction)]);
      if (signal.aborted) return null;
      setRun({ ...meta, manual, optimized, proposal, search: result.search, report: result });
      setView("optimized");
      onDisplay?.();
      return result;
    } catch (error) {
      if (!signal.aborted) setRun({ ...meta, error: error.message });
      return null;
    } finally {
      if (pending.current === task) pending.current = null;
    }
  }

  const compare = (seed, floorId, layout) => execute("compare", floorId, {
    seed: { sources: seed.sources.filter((item) => ["cellular", "das"].includes(item.kind)), cables: seed.cellular.cables },
    layout, target: layout?.target,
  }, seed);
  const preview = (floorId, options) => execute("preview", floorId, options, null);
  function stop() {
    cancelPending();
    setRun(null);
    setView(null);
  }
  return { run: current, view: current?.[view] ? view : null, setView, compare, preview, stop, stamp };
}
