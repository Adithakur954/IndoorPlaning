import React, { useMemo, useState } from "react";
import { buildFloorSvg } from "../../infra/wifi/floorSvg.js";
import { buildRiserSvg } from "../../infra/wifi/riserSvg.js";
import { buildWifiSchematic } from "../../infra/wifi/schematic.js";
import { mergeCatalogue } from "../../infra/wifi/catalogueEdit.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";

export default function WifiDesignPlan({ plan, floorId, projectName, cablingState, onOpenCabling, onOpenFloor, onExport }) {
  const [view, setView] = useState("layout");
  const [selectedFloor, setSelectedFloor] = useState(floorId);
  const [fit, setFit] = useState(true);
  const { design, error } = cablingState;
  const floor = plan.floors.find((item) => item.id === selectedFloor) || plan.floors[0];
  const racks = plan.cabling?.racks || [];
  const risers = plan.cabling?.risers || [];
  const pathway = plan.cabling?.pathway;
  const diagram = useMemo(() => {
    if (!design || !floor) return null;
    const labels = wifiApLabels(plan.sources);
    const displayPlan = {
      ...plan,
      sources: plan.sources.map((source) => labels.has(source.id) ? { ...source, name: labels.get(source.id) } : source),
    };
    const args = { plan: displayPlan, design, racks: plan.cabling?.racks || [], risers: plan.cabling?.risers || [] };
    if (view === "risers") return buildRiserSvg(args);
    if (view === "tree") return design.runs.length ? buildWifiSchematic({
      ...args, catalogue: mergeCatalogue(plan.cabling?.catalogue), projectName,
    }) : null;
    return buildFloorSvg({ ...args, floorId: floor.id, pathway, title: floor.name });
  }, [design, floor, view, plan, pathway, projectName]);

  const runs = (design?.runs || []).filter((run) => view !== "layout" || run.paths.some((path) => path.floorId === floor?.id));
  const labels = wifiApLabels(plan.sources);
  const warnings = design?.violations.filter((item) => item.severity === "error") || [];
  const nameOf = (list, id) => list.find((item) => item.id === id)?.name || id;

  return (
    <section className="panel wifi-design-plan" aria-label="Wi-Fi Design Plan">
      <header>
        <h2>Wi-Fi Design Plan</h2>
        <div className="button-row">
          <button type="button" onClick={onOpenCabling}>Open Cabling</button>
          <button type="button" onClick={onExport}>Export reports</button>
        </div>
      </header>
      {!racks.length ? <p>Place a rack in Cabling or use its rack suggestions to start routing access points.</p>
        : error ? <p className="error" role="alert">{error}</p>
        : !design ? <p role="status">Calculating Wi-Fi routes…</p>
        : <>
          <div className="button-row" role="group" aria-label="Wi-Fi drawing">
            {[["layout", "Floor layout"], ["tree", "Network schematic"], ["risers", "Riser diagram"]].map(([id, label]) => (
              <button type="button" key={id} aria-pressed={id === view} onClick={() => setView(id)}>{label}</button>
            ))}
            {view === "layout" && <label>
              Floor <select value={floor?.id || ""} onChange={(event) => setSelectedFloor(event.target.value)}>
                {plan.floors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>}
            {diagram && <button type="button" onClick={() => setFit((value) => !value)}>{fit ? "Show full size" : "Fit to screen"}</button>}
          </div>
          {diagram ? (
            <div className={fit ? "wifi-design-diagram fit-svg" : "wifi-design-diagram"}
              dangerouslySetInnerHTML={{ __html: diagram.svg }} />
          ) : <p>{view === "risers" ? "No risers to display." : "No routes to display in this drawing."}</p>}
          {warnings.length > 0 && <details>
            <summary>{warnings.length} cabling {warnings.length === 1 ? "issue" : "issues"}</summary>
            <ul>{warnings.map((item, i) => <li key={i}>{item.item} · {item.message}</li>)}</ul>
          </details>}
          {runs.length > 0 && <div className="wifi-design-schedule">
            <table>
              <caption>Cable runs</caption>
              <thead><tr><th scope="col">AP</th><th scope="col">Floor</th><th scope="col">Rack</th><th scope="col">Riser</th><th scope="col">Permanent link</th></tr></thead>
              <tbody>{runs.map((run) => (
                <tr key={run.apId}>
                  <td><button type="button" onClick={() => onOpenFloor(run.floorId, run.apId)}>{labels.get(run.apId) || run.apName}</button></td>
                  <td>{nameOf(plan.floors, run.floorId)}</td>
                  <td>{nameOf(racks, run.rackId)}</td>
                  <td>{run.riserId ? nameOf(risers, run.riserId) : "—"}</td>
                  <td>{run.permanentLinkM.toFixed(2)} m</td>
                </tr>
              ))}</tbody>
            </table>
          </div>}
        </>}
    </section>
  );
}
