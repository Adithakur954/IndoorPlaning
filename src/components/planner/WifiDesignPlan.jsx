import React, { useEffect, useMemo, useRef, useState } from "react";
import { buildWifiBuildingSvg } from "../../infra/wifi/buildingSvg.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";
import { currentWifiDesignPlan, withWifiDesignPosition, withWifiDesignVisibility } from "../../infra/wifi/wifiDesignPlanView.js";
import { reassignWifiApFloor, wifiFloorMoveWarnings } from "../../infra/wifi/floorReassignment.js";
import { exportDesignPlan } from "../../infra/cellular/designPlanExport.js";

const floorName = (plan, id) => plan.floors.find((floor) => floor.id === id)?.name || "Unknown floor";
const nameOf = (items, id) => items.find((item) => item.id === id)?.name || id || "—";

export default function WifiDesignPlan({ plan, mutate, floorId, projectName, cablingState, onOpenCabling, onOpenFloor, onExport, setMessage, selection, onSelectionChange }) {
  const [localSelection, setLocalSelection] = useState(null);
  const selected = onSelectionChange ? selection : localSelection;
  const setSelected = onSelectionChange || setLocalSelection;
  const [filter, setFilter] = useState({ floorId: "all", type: "all", rackId: "all", status: "all", branchOnly: false });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [dragPosition, setDragPosition] = useState(null);
  const svgHost = useRef(null);
  const drag = useRef(null);
  const pendingFloorMove = useRef(null);
  const suppressClick = useRef(false);
  const { design, error } = cablingState;
  const racks = plan.cabling?.racks || [];
  const risers = plan.cabling?.risers || [];
  const aps = plan.sources.filter((source) => source.kind === "wifi");
  const labels = wifiApLabels(plan.sources);
  const issues = design?.violations || [];
  const diagram = useMemo(() => {
    const network = design || { runs: [], racks: [], riserUse: [] };
    const displayPlan = { ...plan, sources: plan.sources.map((source) => labels.has(source.id) ? { ...source, name: labels.get(source.id) } : source) };
    return buildWifiBuildingSvg({ plan: displayPlan, design: network, racks, risers, selected, filter, zoom, pan, dragPosition });
  }, [design, plan, racks, risers, labels, selected, filter, zoom, pan, dragPosition]);
  const activeId = selected?.id;
  const selectedAp = selected?.type === "ap" ? aps.find((ap) => ap.id === activeId) : null;
  const selectedRun = selectedAp ? design?.runs.find((run) => run.apId === activeId) : selected?.type === "cable" ? design?.runs.find((run) => run.apId === activeId) : null;
  const selectedRack = selected?.type === "rack" ? racks.find((rack) => rack.id === activeId) : null;
  const selectedRiser = selected?.type === "riser" ? risers.find((item) => item.id === activeId) : null;
  const selectedCableRun = selected?.type === "cable" ? design?.runs.find((run) => run.apId === activeId) : null;
  const selectedIssues = selectedAp ? issues.filter((issue) => issue.item === (labels.get(activeId) || selectedAp.name)) : [];
  useEffect(() => {
    const pending = pendingFloorMove.current;
    if (!pending) return;
    if (error) {
      pendingFloorMove.current = null;
      setMessage?.(`The AP moved to ${floorName(plan, pending.floorId)}, but cabling recalculation failed: ${error}. Review its rack and route; RF coverage is out of date.`);
      return;
    }
    if (!design) return;
    pendingFloorMove.current = null;
    const warnings = wifiFloorMoveWarnings(plan, pending.apId, pending.previousRuns, design);
    const ap = plan.sources.find((source) => source.id === pending.apId);
    const status = `Moved ${ap?.name || "access point"} to ${floorName(plan, pending.floorId)}. Cable route, length and PoE were recalculated; RF coverage is out of date.`;
    setMessage?.([status, ...warnings].join(" "));
  }, [design, error, plan, setMessage]);
  const itemCount = aps.length + racks.length + risers.length;
  const handleSelect = (target) => {
    const node = target.closest("[data-wifi-node-key]");
    if (node) return { type: node.dataset.wifiType, id: node.dataset.wifiId };
    const cable = target.closest("[data-wifi-cable-id]");
    if (cable) return { type: "cable", id: cable.dataset.wifiCableId };
    return null;
  };
  const svgPoint = (event) => {
    const svg = svgHost.current?.querySelector("svg");
    if (!svg) return null;
    const point = svg.createSVGPoint(); point.x = event.clientX; point.y = event.clientY;
    return point.matrixTransform(svg.getScreenCTM().inverse());
  };
  const onPointerDown = (event) => {
    if (event.button === 1 || event.altKey || event.getModifierState?.(" ")) {
      const point = svgPoint(event); if (!point) return;
      drag.current = { kind: "pan", clientX: event.clientX, clientY: event.clientY, pan: { ...pan } };
      event.currentTarget.setPointerCapture?.(event.pointerId); event.preventDefault(); return;
    }
    const node = event.target.closest("[data-wifi-node-key]");
    if (!node || event.button !== 0) return;
    const point = svgPoint(event); if (!point) return;
    const key = node.dataset.wifiNodeKey;
    const descriptor = diagram?.nodes.find((item) => item.key === key);
    if (!descriptor) return;
    drag.current = { kind: "node", key, type: descriptor.type, id: descriptor.id, floorId: descriptor.floorId, x0: descriptor.x, y0: descriptor.y, pointX: point.x, pointY: point.y, moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId); event.preventDefault();
  };
  const onPointerMove = (event) => {
    const active = drag.current; if (!active) return;
    if (active.kind === "pan") {
      setPan({ x: active.pan.x - (event.clientX - active.clientX) / zoom, y: active.pan.y - (event.clientY - active.clientY) / zoom }); return;
    }
    const point = svgPoint(event); if (!point) return;
    const dx = point.x - active.pointX, dy = point.y - active.pointY;
    if (Math.abs(dx) + Math.abs(dy) > 2) active.moved = true;
    const band = diagram.bands.find((item) => item.floorId === active.floorId);
    const target = diagram.bands.find((item) => point.y >= item.y && point.y <= item.y + item.height);
    setDragPosition({ key: active.key, type: active.type, floorId: active.floorId, targetFloorId: active.type === "ap" ? target?.floorId || active.floorId : active.floorId, x: Math.max(132, active.x0 + dx), y: Math.max(band?.y || 0, active.y0 + dy) });
  };
  const onPointerUp = (event) => {
    const active = drag.current; if (!active) return;
    drag.current = null;
    if (active.kind === "pan") return;
    if (!active.moved) { setDragPosition(null); return; }
    suppressClick.current = true; window.setTimeout(() => { suppressClick.current = false; }, 0);
    const point = svgPoint(event); if (!point) { setDragPosition(null); return; }
    const info = diagram.bands.find((band) => band.floorId === active.floorId);
    const target = diagram.bands.find((band) => point.y >= band.y && point.y <= band.y + band.height);
    const x = Math.max(132, active.x0 + point.x - active.pointX);
    const y = Math.max(info?.y || 0, active.y0 + point.y - active.pointY);
    setDragPosition(null);
    if (active.type === "ap" && target && target.floorId !== active.floorId) {
      const apId = active.id;
      const previousRuns = design?.runs || [];
      const result = reassignWifiApFloor(plan, apId, target.floorId);
      if (result.problem || !result.changed) { setMessage?.(result.problem || "That access point could not be moved."); return; }
      pendingFloorMove.current = { apId, floorId: target.floorId, previousRuns };
      mutate((p) => reassignWifiApFloor(p, apId, target.floorId).plan);
      setSelected({ type: "ap", id: apId });
      setMessage?.(`Moving ${plan.sources.find((source) => source.id === apId)?.name || "access point"} to ${floorName(plan, target.floorId)}. Recalculating its route, cable length and PoE; RF coverage will need recalculation.`);
      return;
    }
    if (active.type !== "ap" && target && target.floorId !== active.floorId) { setMessage?.("Racks and risers stay on their assigned floors."); return; }
    mutate((p) => withWifiDesignPosition(p, active.key, { floorId: active.floorId, x, dy: y - (info?.y || 0) }));
    setSelected({ type: active.type, id: active.id });
  };
  const hideSelected = () => {
    if (!selected) return;
    mutate((p) => withWifiDesignVisibility(p, selected.type === "cable" ? { hideCables: [selected.id] } : { hide: [`${selected.type}:${selected.id}`] }));
    setSelected(null);
  };
  const autoArrange = () => mutate((p) => ({ ...p, wifiDesignPlan: { ...currentWifiDesignPlan(p), pos: {}, apOrder: {} } }));
  const showAll = () => mutate((p) => withWifiDesignVisibility(p, { showAll: true }));
  const doExport = async (format) => {
    try { setBusy(true); await exportDesignPlan(svgHost.current?.querySelector("svg"), projectName, format); }
    catch (e) { setMessage?.(e.message || "Could not export Wi-Fi Design Plan."); }
    finally { setBusy(false); }
  };

  const inspectorTitle = selectedAp ? labels.get(activeId) || selectedAp.name || "Access point" : selectedCableRun ? selectedCableRun.cableName || "Ethernet cable" : selectedRack ? nameOf(racks, activeId) : selectedRiser ? nameOf(risers, activeId) : "Wi-Fi components";
  return <section className="wifi-design-plan" aria-label="Wi-Fi Design Plan">
    <div className="wifi-design-filterbar" role="group" aria-label="Wi-Fi design plan visibility filters">
      <strong>Show</strong>
      <label><span className="sr-only">Floor</span><select aria-label="Floor filter" value={filter.floorId} onChange={(e) => setFilter((f) => ({ ...f, floorId: e.target.value }))}><option value="all">All floors</option>{plan.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <label><span className="sr-only">Equipment</span><select aria-label="Equipment filter" value={filter.type} onChange={(e) => setFilter((f) => ({ ...f, type: e.target.value }))}><option value="all">All equipment</option>{[["ap", "Access points"], ["rack", "Racks"], ["switch", "Switches"], ["patchPanel", "Patch panels"], ["riser", "Risers"], ["cable", "Cables"]].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
      <label><span className="sr-only">Rack</span><select aria-label="Rack filter" value={filter.rackId} onChange={(e) => setFilter((f) => ({ ...f, rackId: e.target.value }))}><option value="all">Every rack</option>{racks.map((r) => <option key={r.id} value={r.id}>{r.name || r.id}</option>)}</select></label>
      <label><span className="sr-only">Cable status</span><select aria-label="Cable status filter" value={filter.status} onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value }))}><option value="all">Every cable status</option>{[...new Set((design?.runs || []).map((r) => r.check || "unrouted"))].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
      <label className="wifi-plan-branch-filter"><input type="checkbox" checked={filter.branchOnly} disabled={!selected} onChange={(e) => setFilter((f) => ({ ...f, branchOnly: e.target.checked }))} />Selected branch only</label>
      {(filter.floorId !== "all" || filter.type !== "all" || filter.rackId !== "all" || filter.status !== "all" || filter.branchOnly) && <button type="button" className="wifi-filter-clear" onClick={() => setFilter({ floorId: "all", type: "all", rackId: "all", status: "all", branchOnly: false })}>Clear filters</button>}
    </div>
    <div className="das-schematic-toolbar wifi-design-toolbar" role="toolbar" aria-label="Wi-Fi Design Plan controls">
      <button type="button" onClick={autoArrange}>Auto arrange</button><button type="button" onClick={() => setZoom((z) => Math.min(2.5, +(z + .1).toFixed(2)))} aria-label="Zoom in">+</button><button type="button" onClick={() => setZoom((z) => Math.max(.5, +(z - .1).toFixed(2)))} aria-label="Zoom out">-</button><button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>Fit</button>
      <span className="das-schematic-fill" /><span className="das-schematic-band">{aps.length} APs · {racks.length} racks · {risers.length} risers</span>
      <button type="button" disabled={!selected} onClick={hideSelected}>Hide selected</button><button type="button" onClick={showAll}>Show all</button>
      <details className="wifi-plan-export"><summary>Export</summary><div><button disabled={busy} onClick={() => doExport("png")}>PNG</button><button disabled={busy} onClick={() => doExport("pdf")}>PDF</button></div></details>
      <button type="button" onClick={onOpenCabling}>Open Cabling</button><button type="button" onClick={onExport}>Export reports</button>
    </div>
    <div className="wifi-plan-legend" role="group" aria-label="Wi-Fi cabling status legend"><span><i className="is-ok" /> Within limits</span><span><i className="is-near" /> Near limit</span><span><i className="is-error" /> Cable / PoE issue</span><span><i className="is-same-floor" /> Same floor</span><span><i className="is-between-floors" /> Between floors</span>{design && <span className="wifi-plan-legend-summary">{design.status} · {design.runs.length} routed APs · {issues.length} issues · {itemCount} components</span>}</div>
    <div className="das-schematic-body wifi-design-body">
      <div className="das-schematic-canvas wifi-design-canvas" role="region" aria-label="Scrollable Wi-Fi design plan" tabIndex={0}>
        {diagram ? <div ref={svgHost} className="wifi-design-diagram" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onClick={(e) => { if (suppressClick.current) return; const item = handleSelect(e.target); if (item) setSelected(item); }} onKeyDown={(e) => { if (["Enter", " "].includes(e.key)) { const item = handleSelect(e.target); if (item) { e.preventDefault(); setSelected(item); } } }} dangerouslySetInnerHTML={{ __html: diagram.svg }} /> : <div className="das-schematic-empty" role={error ? "alert" : "status"}>{error || (!racks.length ? <>Add a <strong>rack</strong> in Cabling to start the Wi-Fi design plan.</> : "No cable runs to display. Place Wi-Fi APs and a rack, then calculate cabling.")}</div>}
      </div>
      <aside className="das-schematic-inspector wifi-design-inspector" aria-label="Wi-Fi design components"><h4>{inspectorTitle}</h4>
        {selectedAp && <><p className="das-inspector-note">Access point · {floorName(plan, selectedAp.floorId)}</p>{selectedRun ? <><p className="das-inspector-note">Cable · {selectedRun.cableName} · {selectedRun.permanentLinkM.toFixed(1)} m · {selectedRun.check}</p><p className="das-inspector-note">Riser · {nameOf(risers, selectedRun.riserId)}</p><p className="das-inspector-note">Patch panel · {nameOf(racks, selectedRun.rackId)} · Switch · {nameOf(racks, selectedRun.rackId)} · Rack · {nameOf(racks, selectedRun.rackId)}</p><p className="das-inspector-note">PoE · {selectedRun.portPowerW} W · {selectedRun.pathwayStatus || "Pathway assigned"}</p></> : <p className="das-inspector-note">No rack route is assigned yet.</p>}{selectedIssues.map((item, i) => <p className="wifi-plan-issue" key={i}>{item.message}</p>)}<div className="das-inspector-actions"><button onClick={() => onOpenFloor(selectedAp.floorId, selectedAp.id)}>Show on floor</button></div></>}
        {selectedCableRun && <><p className="das-inspector-note">Cable run · AP {labels.get(activeId) || selectedCableRun.apName}</p><p className="das-inspector-note">{selectedCableRun.cableName} · {selectedCableRun.permanentLinkM.toFixed(1)} m · {selectedCableRun.check}</p><p className="das-inspector-note">Rack · {nameOf(racks, selectedCableRun.rackId)} · Riser · {nameOf(risers, selectedCableRun.riserId)}</p><p className="das-inspector-note">Cable calculations are provided by Wi-Fi cabling.</p></>}
        {selectedRack && <><p className="das-inspector-note">Equipment rack · {floorName(plan, selectedRack.floorId)}</p><p className="das-inspector-note">{design?.racks.find((r) => r.rackId === activeId)?.switches || 0} switches · {design?.racks.find((r) => r.rackId === activeId)?.patchPanels || 0} patch panels</p><p className="das-inspector-note">{design?.runs.filter((r) => r.rackId === activeId).length || 0} routed APs · {design?.racks.find((r) => r.rackId === activeId)?.poeAllocatedW || 0} W PoE</p><div className="das-inspector-actions"><button onClick={onOpenCabling}>Open Cabling</button></div></>}
        {selectedRiser && <><p className="das-inspector-note">Riser · {(design?.riserUse.find((r) => r.id === activeId)?.cables || 0)} cables</p><p className="das-inspector-note">Serves {selectedRiser.floorIds?.map((id) => floorName(plan, id)).join(", ") || "all floors"}</p></>}
        {!selected && <><p className="das-inspector-note">Select an AP, cable line, riser or rack. Rack, switch and patch panel details are combined in one box. Drag boxes within their floor band to adjust this view.</p><div className="wifi-plan-component-list"><strong>Access points ({aps.length})</strong>{aps.slice(0, 40).map((ap) => <button key={ap.id} onClick={() => setSelected({ type: "ap", id: ap.id })}>{labels.get(ap.id) || ap.name || "AP"}<small>{floorName(plan, ap.floorId)}</small></button>)}<strong>Racks ({racks.length})</strong>{racks.map((rack) => <button key={rack.id} onClick={() => setSelected({ type: "rack", id: rack.id })}>{rack.name || rack.id}<small>{floorName(plan, rack.floorId)}</small></button>)}<strong>Risers ({risers.length})</strong>{risers.map((riser) => <button key={riser.id} onClick={() => setSelected({ type: "riser", id: riser.id })}>{riser.name || "Riser"}<small>{riser.floorIds?.length || plan.floors.length} floors</small></button>)}</div>{issues.length > 0 && <details className="wifi-plan-issues"><summary>{issues.length} cabling issues</summary><ul>{issues.slice(0, 12).map((issue, i) => <li key={i}>{issue.item} · {issue.message}</li>)}</ul></details>}</>}
      </aside>
    </div>
  </section>;
}
