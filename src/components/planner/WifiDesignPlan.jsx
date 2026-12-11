import React, { useMemo, useState } from "react";
import { buildWifiBuildingSvg } from "../../infra/wifi/buildingSvg.js";
import { buildFloorSvg } from "../../infra/wifi/floorSvg.js";
import { buildRiserSvg } from "../../infra/wifi/riserSvg.js";
import { buildWifiSchematic } from "../../infra/wifi/schematic.js";
import { mergeCatalogue } from "../../infra/wifi/catalogueEdit.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";

const VIEWS = [
  ["building", "All floors"],
  ["floor", "Floor layout"],
  ["tree", "Network schematic"],
  ["risers", "Riser diagram"],
];

const floorName = (plan, floorId) => plan.floors.find((floor) => floor.id === floorId)?.name || "Unknown floor";
const itemName = (item) => item?.name || item?.id || "Wi-Fi component";

export default function WifiDesignPlan({ plan, floorId, projectName, cablingState, onOpenCabling, onOpenFloor, onExport }) {
  const [view, setView] = useState("building");
  const [selectedFloor, setSelectedFloor] = useState(floorId);
  const [fit, setFit] = useState(true);
  const [selected, setSelected] = useState(null);
  const [visibleApCount, setVisibleApCount] = useState(40);
  const { design, error } = cablingState;
  const floor = plan.floors.find((item) => item.id === selectedFloor) || plan.floors[0];
  const racks = plan.cabling?.racks || [];
  const risers = plan.cabling?.risers || [];
  const aps = plan.sources.filter((source) => source.kind === "wifi");
  const pathway = plan.cabling?.pathway;
  const diagram = useMemo(() => {
    if (!design || !floor) return null;
    const labels = wifiApLabels(plan.sources);
    const displayPlan = {
      ...plan,
      sources: plan.sources.map((source) => labels.has(source.id) ? { ...source, name: labels.get(source.id) } : source),
    };
    const args = { plan: displayPlan, design, racks: plan.cabling?.racks || [], risers: plan.cabling?.risers || [] };
    if (view === "building") return buildWifiBuildingSvg({ ...args, pathway });
    if (view === "risers") return buildRiserSvg(args);
    if (view === "tree") return design.runs.length ? buildWifiSchematic({
      ...args, catalogue: mergeCatalogue(plan.cabling?.catalogue), projectName,
    }) : null;
    return buildFloorSvg({ ...args, floorId: floor.id, pathway, title: floor.name });
  }, [design, floor, view, plan, pathway, projectName]);

  const runs = (design?.runs || []).filter((run) => view !== "floor" || run.paths.some((path) => path.floorId === floor?.id));
  const labels = wifiApLabels(plan.sources);
  const issues = design?.violations || [];
  const selectedAp = selected?.type === "ap" ? aps.find((ap) => ap.id === selected.id) : null;
  const selectedRun = selectedAp && design?.runs.find((run) => run.apId === selectedAp.id);
  const selectedRack = selected?.type === "rack" ? racks.find((rack) => rack.id === selected.id) : null;
  const selectedRiser = selected?.type === "riser" ? risers.find((riser) => riser.id === selected.id) : null;
  const rackSummary = selectedRack && design?.racks.find((rack) => rack.rackId === selectedRack.id);
  const riserSummary = selectedRiser && design?.riserUse.find((riser) => riser.id === selectedRiser.id);
  const selectedIssues = selectedAp ? issues.filter((issue) => issue.item === (labels.get(selectedAp.id) || selectedAp.name)) : [];
  const nameOf = (items, id) => items.find((item) => item.id === id)?.name || id || "—";

  return (
    <section className="wifi-design-plan" aria-label="Wi-Fi Design Plan">
      <div className="das-schematic-toolbar wifi-design-toolbar" role="toolbar" aria-label="Wi-Fi Design Plan controls">
        {view === "floor" && <label>
          Floor
          <select aria-label="Floor layout floor" value={floor?.id || ""} onChange={(event) => setSelectedFloor(event.target.value)}>
            {plan.floors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        <span className="das-schematic-sep" />
        {VIEWS.map(([id, label]) => (
          <button type="button" key={id} className={id === view ? "active" : ""} aria-pressed={id === view} onClick={() => setView(id)}>{label}</button>
        ))}
        {diagram && <button type="button" onClick={() => setFit((value) => !value)}>{fit ? "Show full size" : "Fit to screen"}</button>}
        <span className="das-schematic-fill" />
        <span className="das-schematic-band">{aps.length} APs · {racks.length} racks · {risers.length} risers</span>
        <button type="button" onClick={onOpenCabling}>Open Cabling</button>
        <button type="button" onClick={onExport}>Export reports</button>
      </div>

      <div className="wifi-plan-legend" role="group" aria-label="Wi-Fi cabling status legend">
        <span><i className="is-ok" /> Within cable limits</span>
        <span><i className="is-near" /> Near cable limit</span>
        <span><i className="is-error" /> Cable or PoE issue</span>
        {design && <span className="wifi-plan-legend-summary">{design.status} · {design.runs.length} routed APs · {issues.length} issues</span>}
      </div>

      <div className="das-schematic-body wifi-design-body">
        <div className="das-schematic-canvas wifi-design-canvas" role="region" aria-label="Scrollable Wi-Fi design plan" tabIndex={0}>
          {diagram ? (
            <div
              className={`wifi-design-diagram${fit ? " fit-svg" : ""}`}
              onClick={(event) => {
                const ap = event.target.closest("[data-wifi-ap-id], [data-wifi-run-ap]");
                if (ap) setSelected({ type: "ap", id: ap.dataset.wifiApId || ap.dataset.wifiRunAp });
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                const ap = event.target.closest("[data-wifi-ap-id], [data-wifi-run-ap]");
                if (ap) {
                  event.preventDefault();
                  setSelected({ type: "ap", id: ap.dataset.wifiApId || ap.dataset.wifiRunAp });
                }
              }}
              dangerouslySetInnerHTML={{ __html: diagram.svg }}
            />
          ) : (
            <div className="das-schematic-empty" role={error ? "alert" : "status"}>
              {error ? error : !racks.length ? <>Add a <strong>rack</strong> in Cabling to start the Wi-Fi design plan.</> : view === "risers" ? "No riser routes to display." : "No cable runs to display. Place Wi-Fi APs and a rack, then calculate cabling."}
            </div>
          )}
        </div>

        <aside className="das-schematic-inspector wifi-design-inspector" aria-label="Wi-Fi design components">
          <h4>{selectedAp ? labels.get(selectedAp.id) || selectedAp.name || "Access point" : selectedRack ? itemName(selectedRack) : selectedRiser ? itemName(selectedRiser) : "Wi-Fi components"}</h4>
          {selectedAp ? <>
            <p className="das-inspector-note">Access point · {floorName(plan, selectedAp.floorId)}</p>
            <p className="das-inspector-note">{selectedRun ? `${selectedRun.permanentLinkM.toFixed(1)} m permanent link · ${selectedRun.portPowerW} W PoE` : "No rack route is assigned yet."}</p>
            {selectedRun && <>
              <p className="das-inspector-note">Rack · {nameOf(racks, selectedRun.rackId)}</p>
              <p className="das-inspector-note">Cable · {selectedRun.cableName} · {selectedRun.check}</p>
              {selectedRun.riserId && <p className="das-inspector-note">Riser · {nameOf(risers, selectedRun.riserId)}</p>}
            </>}
            {selectedIssues.map((issue, index) => <p className="wifi-plan-issue" key={`${issue.message}-${index}`}>{issue.message}</p>)}
            <div className="das-inspector-actions">
              <button type="button" onClick={() => onOpenFloor(selectedAp.floorId, selectedAp.id)}>Show on floor</button>
            </div>
          </> : selectedRack ? <>
            <p className="das-inspector-note">Rack · {floorName(plan, selectedRack.floorId)}</p>
            <p className="das-inspector-note">{rackSummary ? `${rackSummary.apCount} APs · ${rackSummary.switches} switches · ${rackSummary.poeAllocatedW} W PoE` : "No routed APs assigned."}</p>
            <div className="das-inspector-actions"><button type="button" onClick={() => onOpenCabling()}>Open Cabling</button></div>
          </> : selectedRiser ? <>
            <p className="das-inspector-note">Riser · {riserSummary ? `${riserSummary.cables} cables · ${riserSummary.fillPct == null ? "fill not sized" : `${riserSummary.fillPct}% full`}` : "No routed cables use this riser."}</p>
            <p className="das-inspector-note">Serves {selectedRiser.floorIds?.map((id) => floorName(plan, id)).join(", ") || "all floors"}</p>
            <div className="das-inspector-actions"><button type="button" onClick={() => onOpenCabling()}>Open Cabling</button></div>
          </> : <>
            <p className="das-inspector-note">Select a Wi-Fi component to inspect its floor, rack assignment, route length, and PoE status.</p>
            <div className="wifi-plan-component-list">
              <strong>Access points ({aps.length})</strong>
              {aps.slice(0, visibleApCount).map((ap) => <button type="button" key={ap.id} onClick={() => setSelected({ type: "ap", id: ap.id })}>{labels.get(ap.id) || ap.name || "AP"}<small>{floorName(plan, ap.floorId)}</small></button>)}
              {aps.length > visibleApCount && <button type="button" onClick={() => setVisibleApCount((count) => count + 40)}>Show more access points</button>}
              <strong>Racks ({racks.length})</strong>
              {racks.map((rack) => <button type="button" key={rack.id} onClick={() => setSelected({ type: "rack", id: rack.id })}>{itemName(rack)}<small>{floorName(plan, rack.floorId)}</small></button>)}
              <strong>Risers ({risers.length})</strong>
              {risers.map((riser) => <button type="button" key={riser.id} onClick={() => setSelected({ type: "riser", id: riser.id })}>{itemName(riser)}<small>{riser.floorIds?.length || plan.floors.length} floors</small></button>)}
            </div>
            {issues.length > 0 && <details className="wifi-plan-issues">
              <summary>{issues.length} cabling {issues.length === 1 ? "issue" : "issues"}</summary>
              <ul>{issues.slice(0, 12).map((issue, index) => <li key={`${issue.item}-${index}`}>{issue.item} · {issue.message}</li>)}</ul>
            </details>}
          </>}
        </aside>
      </div>
      {view !== "building" && view !== "floor" && runs.length > 0 && <div className="wifi-plan-run-strip" aria-label="Wi-Fi cable runs">
        {runs.slice(0, 8).map((run) => <button key={run.apId} type="button" aria-pressed={selected?.id === run.apId} onClick={() => setSelected({ type: "ap", id: run.apId })}>
          {labels.get(run.apId) || run.apName} · {run.permanentLinkM.toFixed(1)} m · {run.check}
        </button>)}
        {runs.length > 8 && <span>+{runs.length - 8} more AP runs</span>}
      </div>}
    </section>
  );
}
