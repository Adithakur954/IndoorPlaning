import React, { useState } from "react";
import { dasFloorBoq, dasFloorChanges, dasFloorEngineering, dasFloorPowerComparison, optimizeDasFloor } from "../../infra/cellular/optimizer.js";
import { dasLayoutAlternatives, parseDasMounts } from "../../infra/cellular/optimizerLayout.js";
import { dasPredictionComparison } from "../../infra/cellular/optimizerComparison.js";
import { cellularAntennas, cellularCoverageThreshold, cellularOf } from "../../infra/cellular/model.js";
import { createProject } from "../../services/projects.js";
import { dasFloorSeed } from "../../infra/cellular/optimizerTopology.js";
import { dasEngineeringWorkbook } from "../../infra/cellular/optimizerReport.js";
import { downloadBlob } from "../../utils/sceneExport.js";
import { dasCatalogue } from "../../infra/cellular/das.js";
import { DAS_APPROVAL_GROUPS, dasFloorPartList, dasPassiveIssue } from "../../infra/cellular/optimizerParts.js";

const format = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : "—";

export default function DasOptimizer({ plan, floorId, cellular, setCellular }) {
  const { comparison, carrierId, threshold, metric } = cellular;
  const [minimum, setMinimum] = useState("");
  const [maximum, setMaximum] = useState("");
  const [reuse, setReuse] = useState(false);
  const [mountText, setMountText] = useState("");
  const [desiredCoverage, setDesiredCoverage] = useState("90");
  const [desiredSinrCoverage, setDesiredSinrCoverage] = useState("");
  const [trialLimit, setTrialLimit] = useState("128");
  const [sector, setSector] = useState("");
  const [allowMove, setAllowMove] = useState(false);
  const [freshLayout, setFreshLayout] = useState(false);
  const [equipmentText, setEquipmentText] = useState("");
  const [allowShaftEquipment, setAllowShaftEquipment] = useState(false);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [copy, setCopy] = useState(null);
  const [exporting, setExporting] = useState(false);
  const floor = plan.floors.find((entry) => entry.id === floorId);
  const config = cellularOf(plan);
  const partPolicy = config.optimizationParts || { mode: "catalogue" };
  const catalogue = dasCatalogue(plan);
  const selectedBand = config.carriers.find((carrier) => carrier.id === carrierId);
  const sectorId = sector || cellularAntennas(plan, floorId)[0]?.sectorId || config.sectors[0].id;
  const run = comparison.run?.floorId === floorId ? comparison.run : null;
  const inputs = JSON.stringify([minimum, maximum, reuse, mountText, desiredCoverage, sectorId, allowMove,
    freshLayout, equipmentText, allowShaftEquipment, desiredSinrCoverage, trialLimit]);
  const active = preview?.stamp === comparison.stamp && preview.floorId === floorId &&
    preview.carrierId === carrierId && preview.inputs === inputs ? preview.design : null;
  const matched = run?.manual && active?.plan === run.seed;
  const optimizedPlan = matched ? run.proposal : active?.plan;
  const optimizedBoq = matched ? dasFloorBoq(optimizedPlan, floorId) : active?.optimized.boq;
  const powerRows = matched && run.proposal !== run.seed
    ? dasFloorPowerComparison(plan, optimizedPlan, floorId, carrierId) : active?.comparison;
  const changes = optimizedPlan ? dasFloorChanges(plan, optimizedPlan, floorId) : [];
  const engineering = optimizedPlan ? dasFloorEngineering(optimizedPlan, floorId, carrierId) : null;
  const stats = matched ? dasPredictionComparison(plan, floorId, run.manual.map, run.optimized.map, { metric, threshold }) : null;
  const unit = metric === "sinr" ? "dB" : "dBm";
  const busy = Boolean(comparison.run?.phase || cellular.busy);

  const setPartPolicy = (update) => setCellular((current) => ({
    ...current, optimizationParts: update(current.optimizationParts || { mode: "catalogue" }),
  }));

  function generate() {
    setError(null);
    setCopy(null);
    comparison.setView(null);
    try {
      if (Boolean(minimum.trim()) !== Boolean(maximum.trim())) throw Error("Enter both EIRP limits or leave both blank.");
      const target = minimum.trim() ? { min: Number(minimum), max: Number(maximum) } : null;
      if (target && target.min > target.max) throw Error("Minimum EIRP must be at or below maximum EIRP.");
      const mounts = parseDasMounts(mountText);
      if (freshLayout && (!mounts.length || !target))
        throw Error("Enter antenna mounting points and an EIRP range for a fresh floor design.");
      const coveragePct = Number(desiredCoverage);
      const sinrCoveragePct = desiredSinrCoverage.trim() ? Number(desiredSinrCoverage) : null;
      const trialBudget = Number(trialLimit);
      if (mounts.length && !(coveragePct > 0 && coveragePct <= 100)) throw Error("Enter a coverage target between 0 and 100%.");
      if (mounts.length && (!Number.isSafeInteger(trialBudget) || trialBudget < 1)) throw Error("Enter a positive layout trial limit.");
      if (sinrCoveragePct !== null && !(sinrCoveragePct > 0 && sinrCoveragePct <= 100))
        throw Error("Enter a SINR coverage target between 0 and 100%.");
      const layout = mounts.length ? {
        mounts, sectorId, target, coveragePct, sinrCoveragePct, trialBudget, allowMove,
        equipmentMounts: parseDasMounts(equipmentText), allowShaftEquipment,
        rsrpThreshold: cellularCoverageThreshold(config.settings, "rsrp"),
        sinrThreshold: cellularCoverageThreshold(config.settings, "sinr"),
      } : null;
      const seed = freshLayout ? dasFloorSeed(plan, floorId) : plan;
      const candidates = layout && dasLayoutAlternatives(seed, { ...layout, floorId, carrierId });
      if (freshLayout && !candidates.length)
        throw Error("No feasible first branch. Check shaft power, the EIRP range, approved cable connections and passive mounting locations.");
      const hasFloorAntennas = cellularAntennas(seed, floorId).length > 0;
      const design = !freshLayout && (hasFloorAntennas || !layout) ? optimizeDasFloor(plan, { floorId, carrierId, target, reuseManualRoutes: reuse }) : {
        plan: seed, comparison: [], notes: ["Run the comparison to select antennas and build branches from the available feeds."],
        manual: { lengthM: 0, boq: dasFloorBoq(plan, floorId) }, optimized: { lengthM: 0, boq: dasFloorBoq(seed, floorId) },
      };
      setPreview({ stamp: comparison.stamp, floorId, carrierId, inputs, design, layout });
    } catch (err) {
      setPreview(null);
      setError(err.message);
    }
  }

  async function saveCopy() {
    setCopy({ busy: true });
    try {
      const { savedResults: _results, ...design } = optimizedPlan;
      const name = `${plan.name || "DAS design"} — optimized ${floor.name}`;
      await createProject(name, { ...design, name, selectedFloorId: floorId });
      setCopy({ message: `Saved to Projects as “${name}”.` });
    } catch (err) {
      setCopy({ message: err.message, error: true });
    }
  }

  async function exportReport() {
    setExporting(true);
    setError(null);
    try {
      const report = await dasEngineeringWorkbook({
        manual: plan, optimized: optimizedPlan, floorId, carrierId, search: matched ? run.search : null, layout: preview.layout,
      });
      downloadBlob(new Blob([report], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
        `${floor.name.replace(/[^\w.-]+/g, "_")}-DAS-proposal.xlsx`);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting(false);
    }
  }

  return (
    <section className="inspector-section">
      <h4>Optimized DAS</h4>
      <p className="hint">Preview cable and hardware changes for {floor?.name}. Add verified mounting points to test changes to the antenna layout.</p>
      <div className="inspector-fields">
        <label className="field">
          <span>Minimum EIRP (dBm)</span>
          <input type="number" step="0.1" value={minimum} disabled={busy} onChange={(event) => { setMinimum(event.target.value); comparison.setView(null); }} />
        </label>
        <label className="field">
          <span>Maximum EIRP (dBm)</span>
          <input type="number" step="0.1" value={maximum} disabled={busy} onChange={(event) => { setMaximum(event.target.value); comparison.setView(null); }} />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={reuse} disabled={busy} onChange={(event) => { setReuse(event.target.checked); comparison.setView(null); }} />
        Use existing drawn routes for preliminary hardware sizing
      </label>
      <details>
        <summary>Approved equipment</summary>
        <label className="check">
          <input type="checkbox" checked={partPolicy.mode === "approved"} disabled={busy} onChange={(event) => {
            const mode = event.target.checked ? "approved" : "catalogue";
            setPartPolicy((current) => ({ ...current, mode }));
          }} />
          Use only approved parts for new equipment and substitutions
        </label>
        <button type="button" disabled={busy} onClick={() => setPartPolicy(() => dasFloorPartList(plan, floorId))}>
          Start with equipment on this floor
        </button>
        {partPolicy.mode === "approved" && Object.entries(DAS_APPROVAL_GROUPS).map(([group, label]) => (
          <details key={group}>
            <summary>{label} ({(partPolicy[group] || []).length} approved)</summary>
            {Object.values(catalogue[group]).map((part) => {
              const issue = ["splitters", "couplers"].includes(group) && selectedBand
                ? dasPassiveIssue(part, [selectedBand]) : null;
              return <label className="check" key={part.id}>
                <input type="checkbox" disabled={busy} checked={(partPolicy[group] || []).includes(part.id)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setPartPolicy((current) => {
                      const ids = new Set(current[group] || []);
                      if (checked) ids.add(part.id);
                      else ids.delete(part.id);
                      return { ...current, [group]: [...ids] };
                    });
                  }} />
                {part.model || part.name}
                {issue && ` (${issue})`}
              </label>;
            })}
          </details>
        ))}
      </details>
      <details>
        <summary>Refine antenna layout</summary>
        <div className="inspector-fields">
          <label className="check">
            <input type="checkbox" checked={freshLayout} disabled={busy} onChange={(event) => { setFreshLayout(event.target.checked); comparison.setView(null); }} />
            Design this floor from its existing feeds
          </label>
          <label className="field">
            <span>Verified mounting points (x, z in metres, one per line)</span>
            <textarea rows={3} value={mountText} disabled={busy} onChange={(event) => { setMountText(event.target.value); comparison.setView(null); }} />
          </label>
          <label className="field">
            <span>Approved passive equipment locations (x, z in metres, one per line)</span>
            <textarea rows={2} value={equipmentText} disabled={busy} onChange={(event) => { setEquipmentText(event.target.value); comparison.setView(null); }} />
          </label>
          <label className="check">
            <input type="checkbox" checked={allowShaftEquipment} disabled={busy} onChange={(event) => { setAllowShaftEquipment(event.target.checked); comparison.setView(null); }} />
            Floor shaft outlets are approved for passive equipment
          </label>
          <label className="field">
            <span>Sector</span>
            <select value={sectorId} disabled={busy} onChange={(event) => { setSector(event.target.value); comparison.setView(null); }}>
              {config.sectors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="field">
            <span>RSRP coverage target (%)</span>
            <input type="number" min="1" max="100" value={desiredCoverage} disabled={busy} onChange={(event) => { setDesiredCoverage(event.target.value); comparison.setView(null); }} />
          </label>
          <label className="field">
            <span>SINR coverage target (%)</span>
            <input type="number" min="1" max="100" value={desiredSinrCoverage} disabled={busy} onChange={(event) => { setDesiredSinrCoverage(event.target.value); comparison.setView(null); }} />
          </label>
          <label className="field">
            <span>Maximum layout predictions</span>
            <input type="number" min="1" step="1" value={trialLimit} disabled={busy} onChange={(event) => { setTrialLimit(event.target.value); comparison.setView(null); }} />
          </label>
          <label className="check">
            <input type="checkbox" checked={allowMove} disabled={busy} onChange={(event) => { setAllowMove(event.target.checked); comparison.setView(null); }} />
            Allow existing antennas to move in the optimized preview
          </label>
        </div>
      </details>
      <button type="button" disabled={!carrierId || busy} onClick={generate}>Generate optimized preview</button>
      {error && <p className="error">{error}</p>}
      {active && (
        <>
          {active.comparison.length > 0 && <p className="hint">
            {active.manual.lengthM.toFixed(1)} → {active.optimized.lengthM.toFixed(1)} m of floor cable. {active.routeChanges} route,{" "}
            {active.cableChanges} cable type, {active.partChanges} hardware and {active.portChanges} port changes.
          </p>}
          {active.notes.map((note) => <p className="hint" key={note}>{note}</p>)}
          {powerRows.length > 0 && <details>
            <summary>Antenna powers</summary>
            <table className="mini-table">
              <thead><tr><th>Antenna</th><th>Port dBm</th><th>EIRP dBm</th></tr></thead>
              <tbody>
                {powerRows.map((row) => (
                  <tr key={row.id}>
                    <th>{row.name}</th>
                    <td>{format(row.manualDbm, 2)} → {format(row.optimizedDbm, 2)}</td>
                    <td>{format(row.manualEirpDbm, 2)} → {format(row.optimizedEirpDbm, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>}
          {changes.length > 0 && <details>
            <summary>Equipment and cable changes</summary>
            <table className="mini-table">
              <thead><tr><th>Item or run</th><th>Manual</th><th>Optimized</th></tr></thead>
              <tbody>
                {changes.map((row) => (
                  <tr key={row.id}>
                    <th>{row.item}</th><td>{row.manual ?? "—"}</td><td>{row.optimized ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>}
          {engineering.cableRuns.length > 0 && <details>
            <summary>Cable schedule</summary>
            {engineering.cableRuns.some((run) => run.estimated) && <p className="hint">
              Some cable lengths use estimated installation heights. Check the heights before using these quantities for installation.
            </p>}
            <table className="mini-table">
              <thead><tr><th>Run</th><th>Type and port</th><th>Length</th></tr></thead>
              <tbody>{engineering.cableRuns.map((run) => (
                <tr key={run.id}><th>{run.from} → {run.to}</th><td>{run.cableId} {run.port}</td><td>{format(run.metres, 2)} m</td></tr>
              ))}</tbody>
            </table>
          </details>}
          {engineering.linkBudgets.length > 0 && <details>
            <summary>Antenna link-budget traces</summary>
            {engineering.linkBudgets.map((budget) => (
              <details key={budget.id}>
                <summary>{budget.source} → {budget.antenna} · {format(budget.powerDbm, 2)} dBm at port</summary>
                <table className="mini-table">
                  <thead><tr><th>Component or run</th><th>Loss</th><th>Power after</th></tr></thead>
                  <tbody>{budget.steps.map((step, i) => (
                    <tr key={i}><th>{step.name} {step.port}</th><td>{format(step.lossDb, 2)} dB</td><td>{format(step.powerAfterDbm, 2)} dBm</td></tr>
                  ))}</tbody>
                </table>
              </details>
            ))}
          </details>}
          <details>
            <summary>Floor BoQ</summary>
            <table className="mini-table">
              <thead><tr><th>Item</th><th>Manual</th><th>Optimized</th></tr></thead>
              <tbody>
                {[...new Map([...active.manual.boq, ...optimizedBoq].map((row) => [row.partId, row])).values()]
                  .map((row) => (
                    <tr key={row.partId}>
                      <th>{row.name}</th>
                      <td>{active.manual.boq.find((item) => item.partId === row.partId)?.qty ?? 0} {row.unit}</td>
                      <td>{optimizedBoq.find((item) => item.partId === row.partId)?.qty ?? 0} {row.unit}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </details>
          <div className="button-row">
            <button type="button" disabled={busy} onClick={() => comparison.compare(active.plan, floorId, preview.layout)}>
              {run?.phase || "Compare predictions"}
            </button>
            {comparison.run?.phase && <button type="button" onClick={comparison.stop}>Stop comparison</button>}
            <button type="button" disabled={busy || copy?.busy || Boolean(preview.layout && !matched)} onClick={saveCopy}>Save as separate project</button>
            <button type="button" disabled={busy || exporting || Boolean(preview.layout && !matched)} onClick={exportReport}>Export engineering report</button>
          </div>
          {copy?.message && <p className={copy.error ? "error" : "hint"}>{copy.message}</p>}
          {run?.seed === active.plan && run.error && <p className="error">{run.error}</p>}
          {stats && (
            <>
              {run.search?.changes.map((change, i) => <p className="hint" key={i}>{change}</p>)}
              {run.search && <p className="hint">
                {run.search.outcome === "target-met" ? "The predicted coverage target was met" :
                  run.search.outcome === "trial-limit" ? "The trial limit was reached before the coverage target was met" :
                    "The tested designs did not reach the coverage target"}. {run.search.trials} layouts predicted.
              </p>}
              {run.search?.score.rooms.length > 0 && <details>
                <summary>Predicted coverage by room</summary>
                <table className="mini-table">
                  <tbody>{run.search.score.rooms.map((room) =>
                    <tr key={room.id}><th>{room.name}</th><td>{format(room.rsrp)}%</td></tr>)}</tbody>
                </table>
              </details>}
              <div className="button-row" role="group" aria-label="DAS comparison map">
                <button type="button" aria-pressed={comparison.view === "manual"} onClick={() => comparison.setView("manual")}>Manual map</button>
                <button type="button" aria-pressed={comparison.view === "optimized"} onClick={() => comparison.setView("optimized")}>Optimized map</button>
              </div>
              <p className="hint">
                Coverage at {threshold} {unit} is {format(stats.manual?.coveredPct)}% manual and {format(stats.optimized?.coveredPct)}% optimized.
                {" "}{format(stats.agreementPct)}% of predicted cells agree within 1 dB.
              </p>
              {run.proposal !== run.seed && <p className="hint">Open the separate project to inspect the proposed antenna positions and wiring on the floor plan.</p>}
            </>
          )}
        </>
      )}
    </section>
  );
}
