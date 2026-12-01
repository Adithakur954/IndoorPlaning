import { useEffect, useMemo, useRef, useState } from "react";
import { submitCellularPrediction } from "../services/cellular.js";
import { getMap, uploadScene, waitForSimulation } from "../services/simulation.js";
import { buildingStamp } from "../utils/savedResults.js";
import { buildSceneZip } from "../utils/sceneExport.js";
import { buildCellularRequest } from "../infra/cellular/request.js";
import { searchDasFloor } from "../infra/cellular/optimizerSearch.js";
import { cellularAntennas } from "../infra/cellular/model.js";

const noSignal = (map) => ({
  ...map,
  bestDbm: map.bestDbm.map((row) => row.map(() => null)),
  bestSinrDb: map.bestDbm.map((row) => row.map(() => null)),
  bestApIndex: map.bestDbm.map((row) => row.map(() => -1)),
});

export const dasComparisonStamp = (plan) => JSON.stringify([
  buildingStamp(plan), plan.sources, plan.furniture, plan.rf?.newCellHeightM,
  plan.cellular, plan.infrastructure, plan.cabling?.pathway,
]);

export function useDasComparison(plan, carrierId, onDisplay) {
  const [run, setRun] = useState(null);
  const [view, setView] = useState(null);
  const pending = useRef(null);
  const stamp = useMemo(() => dasComparisonStamp(plan), [plan]);
  const current = run?.stamp === stamp && run.carrierId === carrierId ? run : null;
  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    pending.current?.abort();
    setView(null);
  }, [stamp, carrierId]);

  async function compare(optimized, floorId, layout) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const meta = { stamp, carrierId, floorId, seed: optimized };
    const showPhase = (phase) => {
      if (!signal.aborted) setRun({ ...meta, phase });
    };
    try {
      const requestFor = (design) => {
        const { request, problems } = buildCellularRequest(design, carrierId, { floorIds: [floorId] });
        if (!request) throw Error(problems.join(" "));
        return request;
      };
      const manual = cellularAntennas(plan).length ? requestFor(plan) : null;
      const proposal = cellularAntennas(optimized).length ? requestFor(optimized) : null;
      showPhase("Preparing comparison");
      const { blob } = await buildSceneZip(plan, { sources: "none" });
      if (signal.aborted) return;
      const { sceneId } = await uploadScene(blob);
      const predict = async (label, request) => {
        if (signal.aborted) throw Error("Cancelled");
        showPhase(`Running ${label} prediction`);
        const job = await submitCellularPrediction(sceneId, request);
        const { result } = await waitForSimulation(job.id, { signal });
        const floor = result.floors.find((entry) => entry.floorId === floorId);
        if (!floor) throw Error("The prediction did not return a map for this floor.");
        const map = await getMap(job.id, floor.file.split("/").pop());
        return { result, map };
      };
      let before = manual ? await predict("manual", manual) : null;
      let after = JSON.stringify(manual) === JSON.stringify(proposal) ? before :
        proposal ? await predict("optimized", proposal) : null;
      let design = optimized;
      let search;
      if (layout?.mounts.length) {
        const { plan: selected, prediction, ...summary } = await searchDasFloor({
          plan: design, floorId, carrierId, layout, initial: after, signal, trialBudget: layout.trialBudget,
          predict: (label, proposed) => predict(label, requestFor(proposed)),
        });
        after = prediction;
        design = selected;
        search = summary;
      }
      if (!after) throw Error("No antenna layout could be predicted. Check the mounting points, feed ports and EIRP limits.");
      if (!before) before = { ...after, map: noSignal(after.map) };
      if (signal.aborted) return;
      setRun({ ...meta, manual: before, optimized: after, proposal: design, search });
      setView("optimized");
      onDisplay?.();
    } catch (error) {
      if (!signal.aborted) setRun({ ...meta, error: error.message });
    }
  }
  function stop() {
    pending.current?.abort();
    setRun(null);
    setView(null);
  }
  return { run: current, view: current?.[view] ? view : null, setView, compare, stop, stamp };
}
