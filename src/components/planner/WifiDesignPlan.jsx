import React, { useMemo, useRef, useState } from "react";
import { buildWifiBuildingSvg } from "../../infra/wifi/buildingSvg.js";
import { buildFloorSvg } from "../../infra/wifi/floorSvg.js";
import { buildRiserSvg } from "../../infra/wifi/riserSvg.js";
import { buildWifiSchematic } from "../../infra/wifi/schematic.js";
import { mergeCatalogue } from "../../infra/wifi/catalogueEdit.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";
import { currentWifiDesignPlan, withWifiDesignPosition, withWifiDesignVisibility } from "../../infra/wifi/wifiDesignPlanView.js";
import { exportDesignPlan } from "../../infra/cellular/designPlanExport.js";

const VIEWS = [["building", "All floors"], ["floor", "Floor layout"], ["tree", "Network schematic"], ["risers", "Riser diagram"]];
const floorName = (plan, id) => plan.floors.find((floor) => floor.id === id)?.name || "Unknown floor";
const nameOf = (items, id) => items.find((item) => item.id === id)?.name || id || "—";
const titleCase = (s) => s.replace(/[A-Z]/g, (m) => ` ${m.toLowerCase()}`).replace(/^./, (m) => m.toUpperCase());

export default function WifiDesignPlan({ plan, mutate, floorId, projectName, cablingState, onOpenCabling, onOpenFloor, onExport, setMessage }) {
  const [view, setView] = useState("building");
  const [selectedFloor, setSelectedFloor] = useState(floorId);
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState({ floorId: "all", type: "all", rackId: "all", status: "all", branchOnly: false });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const svgHost = useRef(null);
  const drag = useRef(null);
  const suppressClick = useRef(false);
  const { design, error } = cablingState;
  const floor = plan.floors.find((item) => item.id === selectedFloor) || plan.floors[0];
  const racks = plan.cabling?.racks || [];
  const risers = plan.cabling?.risers || [];
  const aps = plan.sources.filter((source) => source.kind === "wifi");
  const labels = wifiApLabels(plan.sources);
  const issues = design?.violations || [];
  const diagram = useMemo(() => {
    if (!design) return null;
    const displayPlan = { ...plan, sources: plan.sources.map((source) => labels.has(source.id) ? { ...source, name: labels.get(source.id) } : source) };
    const args = { plan: displayPlan, design, racks, risers };
    if (view === "building") return buildWifiBuildingSvg({ ...args, selected, filter, zoom, pan });
    if (!floor) return null;
    if (view === "risers") return buildRiserSvg(args);
    if (view === "tree") return design.runs.length ? buildWifiSchematic({ ...args, catalogue: mergeCatalogue(plan.cabling?.catalogue), projectName }) : null;
    return buildFloorSvg({ ...args, floorId: floor.id, pathway: plan.cabling?.pathway, title: floor.name });
  }, [design, floor, view, plan, projectName, racks, risers, labels, selected, filter, zoom, pan]);
  const activeId = selected?.id;
  const selectedAp = selected?.type === "ap" ? aps.find((ap) => ap.id === activeId) : null;
  const selectedRun = selectedAp ? design?.runs.find((run) => run.apId === activeId) : selected?.type === "cable" ? design?.runs.find((run) => run.apId === activeId) : null;
  const selectedRack = ["rack", "switch", "patchPanel"].includes(selected?.type) ? racks.find((rack) => rack.id === activeId) : null;
  const selectedRiser = selected?.type === "riser" ? risers.find((item) => item.id === activeId) : null;
  const selectedCableRun = selected?.type === "cable" ? design?.runs.find((run) => run.apId === activeId) : null;
  const selectedIssues = selectedAp ? issues.filter((issue) => issue.item === (labels.get(activeId) || selectedAp.name)) : [];
  const itemCount = aps.length + racks.length * 3 + risers.length + (design?.runs.length || 0);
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
    if (view !== "building") return;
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
    drag.current = { kind: "node", key, floorId: descriptor.floorId, x0: descriptor.x, y0: descriptor.y, pointX: point.x, pointY: point.y, node, moved: false };
    node.style.cursor = "grabbing";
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
    active.node.setAttribute("transform", `translate(${dx} ${dy})`);
  };
  const onPointerUp = (event) => {
    const active = drag.current; if (!active) return;
    drag.current = null;
    if (active.kind === "pan") return;
    active.node.style.cursor = "grab";
    if (!active.moved) return;
    suppressClick.current = true; window.setTimeout(() => { suppressClick.current = false; }, 0);
    const point = svgPoint(event); if (!point) return;
    const info = diagram.bands.find((band) => band.floorId === active.floorId);
    const width = diagram.width;
    let x = Math.max(172, Math.min(width - 170, Math.round(active.x0 + point.x - active.pointX)));
    let dy = Math.max(36, Math.round(active.y0 + point.y - active.pointY - (info?.y || 0)));
    const nodeDesc = diagram.nodes.find((item) => item.key === active.key);
    const dims = { rack: [150, 48], switch: [152, 42], patchPanel: [152, 42], riser: [30, 30], cable: [152, 38], ap: [152, 42] };
    const [w, h] = dims[nodeDesc.type];
    const collisions = diagram.nodes.filter((item) => item.key !== active.key && item.floorId === active.floorId);
    let attempts = 0;
    while (collisions.some((item) => x < item.x + item.w && x + w > item.x && dy + info.y < item.y + item.h && dy + info.y + h > item.y) && attempts++ < 80) dy += 12;
    mutate((p) => withWifiDesignPosition(p, active.key, { floorId: active.floorId, x, dy }));
  };
  const hideSelected = () => {
    if (!selected) return;
    mutate((p) => withWifiDesignVisibility(p, selected.type === "cable" ? { hideCables: [selected.id] } : { hide: [`${selected.type}:${selected.id}`] }));
    setSelected(null);
  };
  const autoArrange = () => mutate((p) => ({ ...p, wifiDesignPlan: { ...currentWifiDesignPlan(p), pos: {} } }));
  const showAll = () => mutate((p) => withWifiDesignVisibility(p, { showAll: true }));
  const doExport = async (format) => {
    try { setBusy(true); await exportDesignPlan(svgHost.current?.querySelector("svg"), projectName, format); }
    catch (e) { setMessage?.(e.message || "Could not export Wi-Fi Design Plan."); }
    finally { setBusy(false); }
  };

  const inspectorTitle = selectedAp ? labels.get(activeId) || selectedAp.name || "Access point" : selectedCableRun ? selectedCableRun.cableName || "Ethernet cable" : selectedRack ? nameOf(racks, activeId) : selectedRiser ? nameOf(risers, activeId) : "Wi-Fi components";
  return <section className="wifi-design-plan" aria-label="Wi-Fi Design Plan">
    {view === "building" && <div className="wifi-design-filterbar" role="group" aria-label="Wi-Fi design plan visibility filters">
      <strong>Show</strong>
      <label><span className="sr-only">Floor</span><select aria-label="Floor filter" value={filter.floorId} onChange={(e) => setFilter((f) => ({ ...f, floorId: e.target.value }))}><option value="all">All floors</option>{plan.floors.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <label><span className="sr-only">Equipment</span><select aria-label="Equipment filter" value={filter.type} onChange={(e) => setFilter((f) => ({ ...f, type: e.target.value }))}><option value="all">All equipment</option>{[["ap", "Access points"], ["rack", "Racks"], ["switch", "Switches"], ["patchPanel", "Patch panels"], ["riser", "Risers"], ["cable", "Cables"]].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
      <label><span className="sr-only">Rack</span><select aria-label="Rack filter" value={filter.rackId} onChange={(e) => setFilter((f) => ({ ...f, rackId: e.target.value }))}><option value="all">Every rack</option>{racks.map((r) => <option key={r.id} value={r.id}>{r.name || r.id}</option>)}</select></label>
      <label><span className="sr-only">Cable status</span><select aria-label="Cable status filter" value={filter.status} onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value }))}><option value="all">Every cable status</option>{[...new Set((design?.runs || []).map((r) => r.check || "unrouted"))].map((s) => <option key={s} value={s}>{s}</option>)}</select></label>
      <label className="wifi-plan-branch-filter"><input type="checkbox" checked={filter.branchOnly} disabled={!selected} onChange={(e) => setFilter((f) => ({ ...f, branchOnly: e.target.checked }))} />Selected branch only</label>
      {(filter.floorId !== "all" || filter.type !== "all" || filter.rackId !== "all" || filter.status !== "all" || filter.branchOnly) && <button type="button" className="wifi-filter-clear" onClick={() => setFilter({ floorId: "all", type: "all", rackId: "all", status: "all", branchOnly: false })}>Clear filters</button>}
    </div>}
    <div className="das-schematic-toolbar wifi-design-toolbar" role="toolbar" aria-label="Wi-Fi Design Plan controls">
      {view === "floor" && <label>Floor <select aria-label="Floor layout floor" value={floor?.id || ""} onChange={(e) => setSelectedFloor(e.target.value)}>{plan.floors.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
      <span className="das-schematic-sep" />{VIEWS.map(([id, label]) => <button key={id} type="button" className={id === view ? "active" : ""} aria-pressed={id === view} onClick={() => setView(id)}>{label}</button>)}
      {view === "building" && <>
        <button type="button" onClick={autoArrange}>Auto arrange</button><button type="button" onClick={() => setZoom((z) => Math.min(2.5, +(z + .1).toFixed(2)))} aria-label="Zoom in">+</button><button type="button" onClick={() => setZoom((z) => Math.max(.5, +(z - .1).toFixed(2)))} aria-label="Zoom out">-</button><button type="button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}>Fit</button>
      </>}
      <span className="das-schematic-fill" /><span className="das-schematic-band">{aps.length} APs · {racks.length} racks · {risers.length} risers</span>
      <button type="button" disabled={!selected} onClick={hideSelected}>Hide selected</button><button type="button" onClick={showAll}>Show all</button>
      <details className="wifi-plan-export"><summary>Export</summary><div><button disabled={busy} onClick={() => doExport("png")}>PNG</button><button disabled={busy} onClick={() => doExport("pdf")}>PDF</button></div></details>
      <button type="button" onClick={onOpenCabling}>Open Cabling</button><button type="button" onClick={onExport}>Export reports</button>
    </div>
    <div className="wifi-plan-legend" role="group" aria-label="Wi-Fi cabling status legend"><span><i className="is-ok" /> Within limits</span><span><i className="is-near" /> Near limit</span><span><i className="is-error" /> Cable / PoE issue</span><span><i className="is-same-floor" /> Same floor</span><span><i className="is-between-floors" /> Between floors</span>{design && <span className="wifi-plan-legend-summary">{design.status} · {design.runs.length} routed APs · {issues.length} issues · {itemCount} components</span>}</div>
    <div className="das-schematic-body wifi-design-body">
      <div className="das-schematic-canvas wifi-design-canvas" role="region" aria-label="Scrollable Wi-Fi design plan" tabIndex={0} onWheel={(e) => { if (view === "building") { e.preventDefault(); setZoom((z) => Math.max(.5, Math.min(2.5, +(z * (e.deltaY < 0 ? 1.08 : .92)).toFixed(2)))); } }}>
        {diagram ? <div ref={svgHost} className="wifi-design-diagram" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onClick={(e) => { if (suppressClick.current) return; const item = handleSelect(e.target); if (item) setSelected(item); }} onKeyDown={(e) => { if (["Enter", " "].includes(e.key)) { const item = handleSelect(e.target); if (item) { e.preventDefault(); setSelected(item); } } }} dangerouslySetInnerHTML={{ __html: diagram.svg }} /> : <div className="das-schematic-empty" role={error ? "alert" : "status"}>{error || (!racks.length ? <>Add a <strong>rack</strong> in Cabling to start the Wi-Fi design plan.</> : "No cable runs to display. Place Wi-Fi APs and a rack, then calculate cabling.")}</div>}
      </div>
      <aside className="das-schematic-inspector wifi-design-inspector" aria-label="Wi-Fi design components"><h4>{inspectorTitle}</h4>
        {selectedAp && <><p className="das-inspector-note">Access point · {floorName(plan, selectedAp.floorId)}</p>{selectedRun ? <><p className="das-inspector-note">Cable · {selectedRun.cableName} · {selectedRun.permanentLinkM.toFixed(1)} m · {selectedRun.check}</p><p className="das-inspector-note">Riser · {nameOf(risers, selectedRun.riserId)}</p><p className="das-inspector-note">Patch panel · {nameOf(racks, selectedRun.rackId)} · Switch · {nameOf(racks, selectedRun.rackId)} · Rack · {nameOf(racks, selectedRun.rackId)}</p><p className="das-inspector-note">PoE · {selectedRun.portPowerW} W · {selectedRun.pathwayStatus || "Pathway assigned"}</p></> : <p className="das-inspector-note">No rack route is assigned yet.</p>}{selectedIssues.map((item, i) => <p className="wifi-plan-issue" key={i}>{item.message}</p>)}<div className="das-inspector-actions"><button onClick={() => onOpenFloor(selectedAp.floorId, selectedAp.id)}>Show on floor</button></div></>}
        {selectedCableRun && <><p className="das-inspector-note">Cable run · AP {labels.get(activeId) || selectedCableRun.apName}</p><p className="das-inspector-note">{selectedCableRun.cableName} · {selectedCableRun.permanentLinkM.toFixed(1)} m · {selectedCableRun.check}</p><p className="das-inspector-note">Rack · {nameOf(racks, selectedCableRun.rackId)} · Riser · {nameOf(risers, selectedCableRun.riserId)}</p><p className="das-inspector-note">Cable calculations are provided by Wi-Fi cabling.</p></>}
        {selectedRack && <><p className="das-inspector-note">{titleCase(selected.type)} · {floorName(plan, selectedRack.floorId)}</p><p className="das-inspector-note">{design?.runs.filter((r) => r.rackId === activeId).length || 0} routed APs · {design?.racks.find((r) => r.rackId === activeId)?.poeAllocatedW || 0} W PoE</p><div className="das-inspector-actions"><button onClick={onOpenCabling}>Open Cabling</button></div></>}
        {selectedRiser && <><p className="das-inspector-note">Riser · {(design?.riserUse.find((r) => r.id === activeId)?.cables || 0)} cables</p><p className="das-inspector-note">Serves {selectedRiser.floorIds?.map((id) => floorName(plan, id)).join(", ") || "all floors"}</p></>}
        {!selected && <><p className="das-inspector-note">Select any AP, cable, riser, patch panel, switch or rack. Drag components within their floor band to adjust this view.</p><div className="wifi-plan-component-list"><strong>Access points ({aps.length})</strong>{aps.slice(0, 40).map((ap) => <button key={ap.id} onClick={() => setSelected({ type: "ap", id: ap.id })}>{labels.get(ap.id) || ap.name || "AP"}<small>{floorName(plan, ap.floorId)}</small></button>)}<strong>Racks / switches / panels ({racks.length})</strong>{racks.flatMap((rack) => ["rack", "switch", "patchPanel"].map((type) => <button key={`${type}:${rack.id}`} onClick={() => setSelected({ type, id: rack.id })}>{titleCase(type)} · {rack.name || rack.id}<small>{floorName(plan, rack.floorId)}</small></button>))}<strong>Risers ({risers.length})</strong>{risers.map((riser) => <button key={riser.id} onClick={() => setSelected({ type: "riser", id: riser.id })}>{riser.name || "Riser"}<small>{riser.floorIds?.length || plan.floors.length} floors</small></button>)}</div>{issues.length > 0 && <details className="wifi-plan-issues"><summary>{issues.length} cabling issues</summary><ul>{issues.slice(0, 12).map((issue, i) => <li key={i}>{issue.item} · {issue.message}</li>)}</ul></details>}</>}
      </aside>
    </div>
  </section>;
}
