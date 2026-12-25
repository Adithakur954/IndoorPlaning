// Properties of a selected DAS part (source, splitter, coupler, riser) or cable,
// with what the network gives at the band chosen in Prediction.
import { askConfirm } from "../ui/confirmDialog.jsx";
import React from "react";
import Field from "../ui/Field.jsx";
import BtsConfigPanel from "./BtsConfigPanel.jsx";
import { CableEndpoints, PortManager, PortPicker } from "./PortControls.jsx";
import { CableRoutingControls, NearestConnections } from "./CableDrawingControls.jsx";
import { resetRouteBends, routingMode } from "../../infra/cellular/cableDrawing.js";
import { formatLength, useMeasurementUnit } from "../../utils/measurementUnits.jsx";
import { carrierLabel } from "../../infra/cellular/bands.js";
import { DEFAULT_CATALOGUE } from "../../infra/cellular/engine/catalogue.js";
import { couplerTapLossDb, couplerThroughLossDb, splitterLossDb } from "../../infra/cellular/engine/passive.js";
import { cellularOf } from "../../infra/cellular/model.js";
import {
  DAS_TYPES,
  dasTypeLabel,
  DEFAULT_SOURCE_POWER_DBM,
  cableLengthM,
  cableRoute3D,
  connectorOf,
  dasCatalogue,
  dasEquipmentOptions,
  portsOf,
} from "../../infra/cellular/das.js";
import { componentPorts, patchDasCable, withPartModel } from "../../infra/cellular/physicalPorts.js";
import { placementStatus, reassignFloor } from "../../infra/cellular/floorReassignment.js";
import { assignShaft, cellularShaftGroups } from "../../infra/core/shaftIdentity.js";
import { needsShaft, reviewLegacyFeeder, routeThroughShaft, shaftChoices } from "../../infra/cellular/shaftRouting.js";
import { physicalShafts, riserChannels } from "../../infra/cellular/physicalShafts.js";
import ShaftConfigDialog from "./ShaftConfigDialog.jsx";

export function ShaftIdentityField({plan,part,mutate,onLocate}) {
  const {groups}=cellularShaftGroups(plan);
  const suggestion=groups.find(g=>g.inferred&&g.entries.some(e=>e.id===part.id));
  const [name,setName]=React.useState("");
  const [open, setOpen] = React.useState("");
  const shaft = physicalShafts(plan).find((item) => item.id === part.shaftId);
  const managed = Boolean(shaft?.channels);
  React.useEffect(()=>setName(part.shaftName||""),[part.id,part.shaftName]);
  const confirmed=groups.filter(g=>!g.inferred && !physicalShafts(plan).some((item) => item.id === g.id && item.channels));
  const save=(all)=>{
    const value=name.trim();if(!value)return;
    const id=part.shaftId||crypto.randomUUID();
    const ids=all&&suggestion?suggestion.entries.map(e=>e.id):[part.id];
    mutate(p=>assignShaft(p,ids,id,value));
  };
  return <div className="grid gap-2">
    <button type="button" onClick={() => setOpen("settings")}>
      {shaft ? "Shaft settings" : "Riser settings"} · {riserChannels(plan, part).length} feeder channels
    </button>
    {!part.shaftId && <button type="button" onClick={() => setOpen("adopt")}>Create building shaft from this entry</button>}
    {open && <ShaftConfigDialog key={open} plan={plan} floorId={part.floorId} shaft={shaft} entry={part} adopt={open === "adopt"} onLocate={onLocate}
      onClose={() => setOpen("")} onSave={(next) => { mutate(next); setOpen(""); }} />}
    {!managed && !part.riserChannels && <>
    <Field label="Physical shaft" value={part.shaftId||""} options={["",...confirmed.map(g=>g.id)]}
      optionLabels={{"":"Unassigned",...Object.fromEntries(confirmed.map(g=>[g.id,g.name]))}}
      onChange={id=>mutate(p=>assignShaft(p,[part.id],id,confirmed.find(g=>g.id===id)?.name))}/>
    <Field label="Shaft name" value={name} onChange={setName} placeholder="For example, Shaft L"/>
    <button type="button" disabled={!name.trim()} onClick={()=>save(false)}>{part.shaftId?"Rename shaft":"Create shaft for this entry"}</button>
    {suggestion&&<><p className="hint">{suggestion.entries.length} floor entries form a suggested group. Check against the drawings before confirming; cable routes stay unchanged.</p>
      <button type="button" disabled={!name.trim()} onClick={()=>save(true)}>Confirm suggested group with this name</button></>}
    <p className="hint">Entries on different floors can share one shaft identity even when their coordinates differ. Unassigned entries and estimated cable transitions are not additional physical shafts.</p>
    </>}
  </div>;
}

const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "–");
// where the loss values come from (engine/catalogue.js)
const sourceNote = (entry) => (entry?.source ? <p className="hint">Values: {entry.source}.</p> : null);

/**
 * The installation floor of a DAS part or antenna. Changing it moves the item
 * to that floor (same id, ports, cables; Design Plan band follows), through the
 * same floorReassignment.js function as dragging on the Design Plan.
 */
export function InstallationFloorField({ plan, item, mutate, label = "Installation floor" }) {
  const [note, setNote] = React.useState("");
  const floors = [...(plan.floors || [])].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
  const placement = placementStatus(plan, item);
  const move = (floorId) => {
    const r = reassignFloor(plan, item.id, floorId);
    if (r.problem) return setNote(r.problem);
    mutate((p) => reassignFloor(p, item.id, floorId).plan);
    // where it now stands on the floor plan is shown live above, not in this note
    const others = r.warnings.filter((w) => w !== r.placement?.text);
    setNote(r.changed ? `Moved to ${floors.find((f) => f.id === floorId)?.name}; cables kept, lengths and RF recalculated.${others.length ? ` Check: ${others.join(" ")}` : ""}` : "");
  };
  return (
    <div className="grid gap-1">
      <Field label={label} value={item.floorId} options={floors.map((f) => f.id)}
        optionLabels={Object.fromEntries(floors.map((f) => [f.id, f.name]))} onChange={move} />
      {placement.status === "outside" && (
        <p className="m-0 rounded-control border border-warning bg-warning-soft p-1.5 text-ui-sm text-warning-strong" role="status">
          Needs placement: {placement.text}.
        </p>
      )}
      {note && <p className="m-0 text-ui-sm text-text-secondary" role="status">{note}</p>}
    </div>
  );
}

const activeCarrier = (plan, cellular) => cellularOf(plan).carriers.find((x) => x.id === cellular?.carrierId) || null;

/** Lock of an antenna, a part or a cable: designs and Fix EIRP leave it as it is. */
export function LockField({ item, patch }) {
  return (
    <label className="check col-span-full" data-lock>
      <input type="checkbox" checked={Boolean(item.locked)} onChange={(e) => patch({ locked: e.target.checked })} />
      Lock (Optimise does not change it)
    </label>
  );
}

export function BtsOutputFields({ plan, part, mutate }) {
  const carriers = cellularOf(plan).carriers;
  return carriers.length ? carriers.map((carrier) => (
    <Field key={carrier.id} label={`Output power at ${carrierLabel(carrier)} (dBm)`} type="number"
      value={part.powerDbm?.[carrier.id] ?? DEFAULT_SOURCE_POWER_DBM}
      onChange={(value) => mutate((current) => ({ ...current, sources: current.sources.map((source) =>
        source.id === part.id ? { ...source, powerDbm: { ...source.powerDbm, [carrier.id]: Number(value) } } : source),
      }))} />
  )) : <p className="hint">Add a band in the BTS radio-unit settings to set this source's output power.</p>;
}

export function DasPartInspector({ plan, part, mutate, cellular, onConnectPort, onLocate, settingsActive = true, surface = "all" }) {
  const c = cellularOf(plan);
  const carrier = activeCarrier(plan, cellular);
  const [modelProblem, setModelProblem] = React.useState("");
  const patch = (fields) =>
    mutate((p) => ({ ...p, sources: p.sources.map((s) => (s.id === part.id ? { ...s, ...fields } : s)) }));
  // a model change keeps every connected port (or is refused)
  const setModel = (partId) => {
    const r = withPartModel(plan, part.id, partId);
    setModelProblem(r.problem || "");
    if (!r.problem) mutate((p) => withPartModel(p, part.id, partId).plan || p);
  };
  // models that still have every port this part has connected
  const fits = (modelId) => modelId === part.partId || !withPartModel(plan, part.id, modelId).problem;
  const outputs = c.cables.filter((x) => x.from === part.id);
  const input = c.cables.find((x) => x.to === part.id);
  const name = (id) => plan.sources.find((s) => s.id === id)?.name || "?";
  const das = cellular?.budget;
  const inDbm = das?.nodeInputDbm?.[part.id];
  const choices = dasEquipmentOptions(plan, part.dasType, part.partId);
  const model = choices.find((item) => item.id === part.partId);
  const modelFields = <>
      {part.dasType === "splitter" && (
        <Field commit={surface === "ribbon"} label="Splitter model" value={part.partId || "s2"}
          options={choices.filter((sp) => fits(sp.id)).map((sp) => sp.id)}
          optionLabels={Object.fromEntries(choices.map((sp) => [
            sp.id, `${sp.model || sp.name} · ${sp.ways}-way · ${fmt(splitterLossDb(sp))} dB per output`,
          ]))}
          onChange={setModel}
        />
      )}
      {part.dasType === "coupler" && (
        <>
          <Field commit={surface === "ribbon"}
            label="Coupler model"
            value={part.partId || "c10"}
            options={choices.map((cp) => cp.id)}
            optionLabels={Object.fromEntries(
              choices.map((cp) => [
                cp.id,
                `${cp.model || cp.name} · tap ${fmt(couplerTapLossDb(cp))} dB, through ${fmt(couplerThroughLossDb(cp))} dB`,
              ]),
            )}
            onChange={setModel}
          />
          {surface !== "ribbon" && <p className="hint">The first cable drawn from a coupler is its through output, the second its tap (each cable can be switched).</p>}
        </>
      )}
      {part.dasType === "combiner" && (
        <Field commit={surface === "ribbon"}
          label="Combiner model"
          value={part.partId || "cm21"}
          options={choices.filter((x) => (x.model || x.imported) && fits(x.id)).map((x) => x.id)}
          optionLabels={Object.fromEntries(
            choices.map((x) => [x.id, `${x.model || x.name} · ${x.inputs > 1 ? `${x.inputs} inputs · ` : ""}${fmt(x.lossDb)} dB loss`]),
          )}
          onChange={setModel}
        />
      )}
      {part.dasType === "riser" && Object.keys(dasCatalogue(plan).risers).length > 1 && (
        <Field commit={surface === "ribbon"}
          label="Riser"
          value={part.partId || "riser"}
          options={Object.keys(dasCatalogue(plan).risers)}
          optionLabels={Object.fromEntries(
            Object.values(dasCatalogue(plan).risers).map((x) => [x.id, `${x.model || x.name}: −${fmt(x.lossDb)} dB`]),
          )}
          onChange={setModel}
        />
      )}
      {modelProblem && <span className="warn" role="status" title={modelProblem}>{surface === "ribbon" ? "Port conflict" : modelProblem}</span>}
  </>;
  if (surface === "ribbon") return modelFields;
  return (
    <div className="inspector-fields">
      {surface !== "details" && ["splitter", "coupler", "combiner"].includes(part.dasType) && <LockField item={part} patch={patch} />}
      <InstallationFloorField plan={plan} item={part} mutate={mutate} label={part.dasType === "source" ? "Installation floor" : "Floor"} />
      <p className="hint">
        <strong>{dasTypeLabel(part)}</strong>
        {input ? ` · fed from ${name(input.from)}` : part.dasType === "source" ? "" : " · not connected yet"}
        {outputs.length ? ` · ${outputs.length} output${outputs.length === 1 ? "" : "s"}: ${outputs.map((o) => name(o.to)).join(", ")}` : ""}
      </p>
      {surface !== "details" && part.dasType === "source" && (
        <BtsConfigPanel
          key={part.id}
          active={settingsActive}
          plan={plan}
          part={part}
          mutate={mutate}
          onChange={(next) => mutate((p) => ({ ...p, sources: p.sources.map((s) => (s.id === part.id ? next : s)) }))}
          settingsContent={<BtsOutputFields plan={plan} part={part} mutate={mutate} />}
        />
      )}
      {surface !== "details" && modelFields}
      {part.dasType === "riser" && (
        <ShaftIdentityField plan={plan} part={part} mutate={mutate} onLocate={onLocate}/>
      )}
      {part.dasType === "riser" && (
        <p className="hint">
          The shaft, where the feeder changes floor. It is not a source: it takes a cable from the BTS (or any part) and
          passes it on to the next floor's shaft or part (the floor height is added to the cable length). Shaft cables default
          to the 7/8" low-loss feeder.
        </p>
      )}
      {carrier && Number.isFinite(inDbm) && (
        <p className="hint">
          At {carrierLabel(carrier)}: {fmt(inDbm)} dBm {part.dasType === "source" ? "output" : "arriving at this part"}.
        </p>
      )}
      {das?.errors?.map((e) => (
        <p key={e} className="warn">
          {e}
        </p>
      ))}
      {sourceNote(model)}
      <PortManager plan={plan} componentId={part.id} mutate={mutate} onConnect={onConnectPort} onLocate={onLocate} />
    </div>
  );
}

export function DasCableInspector({ plan, cable, mutate, cellular, onDelete, onLocate, surface = "all" }) {
  const unit = useMeasurementUnit();
  const carrier = activeCarrier(plan, cellular);
  const from = plan.sources.find((s) => s.id === cable.from);
  const to = plan.sources.find((s) => s.id === cable.to);
  const floorName = (id) => plan.floors.find((f) => f.id === id)?.name || "";
  const patch = (fields) => mutate((p) => patchDasCable(p, cable.id, fields));
  const interior = cable.continuousFeederId && cable.feederSegment > 1 && cable.feederSegment < cable.feederSegmentCount;
  const loss = cellular?.budget?.cables[cable.id];
  const lengthM = loss?.lengthM;
  const lengthEstimated = loss?.estimated;
  // what makes the route uncertain: missing floors, invalid levels, a floor change without a riser point
  const routeIssues = cableRoute3D(plan, cable).issues || [];
  const hasSpecifiedLength = Number.isFinite(cable.specifiedLengthM) && cable.specifiedLengthM >= 0;
  const autoLengthM = hasSpecifiedLength ? null : cableLengthM(plan, cable);
  const specifications = <>
      <Field commit={surface === "ribbon"}
        label={cable.continuousFeederId ? "Physical feeder cable type" : "Cable"}
        disabled={surface === "ribbon" && cable.locked} value={cable.cableId || "1/2"}
        options={Object.values(dasCatalogue(plan).cables).filter((item) => !cable.continuousFeederId || !item.fixedLengthM).map((item) => item.id)}
        optionLabels={Object.fromEntries(Object.values(dasCatalogue(plan).cables).map((x) => [x.id, x.name]))}
        onChange={(v) => patch({ cableId: v })}
      />
      <Field commit={surface === "ribbon"}
        label="Specified length (m)" disabled={surface === "ribbon" && cable.locked}
        type="number"
        min={0}
        allowEmpty
        placeholder={Number.isFinite(autoLengthM) ? `Auto · ${formatLength(autoLengthM, unit)}` : undefined}
        value={hasSpecifiedLength ? cable.specifiedLengthM : ""}
        onChange={(v) => patch({ specifiedLengthM: String(v).trim() === "" ? null : Math.max(0, Number(v) || 0) })}
      />
      {!hasSpecifiedLength && (
        <Field commit={surface === "ribbon"} label="Extra length (m)" disabled={surface === "ribbon" && cable.locked} type="number" value={cable.extraM ?? 0} onChange={(v) => patch({ extraM: Number(v) || 0 })} />
      )}
      <Field commit={surface === "ribbon"} label="Connectors" type="number" min={0} step={1} disabled={Boolean(interior || (surface === "ribbon" && cable.locked))}
        value={cable.connectors ?? 2} onChange={(v) => patch({ connectors: Math.max(0, Math.round(Number(v) || 0)) })} />
  </>;
  if (surface === "ribbon") return specifications;
  return (
    <div className="inspector-fields">
      {surface !== "details" && <LockField item={cable} patch={patch} />}
      <CableEndpoints plan={plan} cable={cable} mutate={mutate} onLocate={onLocate} />
      {from && to && from.floorId !== to.floorId && (
        <p className="hint">
          {floorName(from.floorId)} → {floorName(to.floorId)}
        </p>
      )}
      <ShaftRouteField key={cable.id} plan={plan} cable={cable} mutate={mutate} />
      {!hasSpecifiedLength &&
        routeIssues.map((text) => (
          <p className="hint warn" key={text}>
            {text}
          </p>
        ))}
      <CableRouteFields plan={plan} cable={cable} patch={patch} />
      {surface !== "details" && specifications}
      <p className="hint">
        Connectors: {endConnector(plan, cable, "from")} → {endConnector(plan, cable, "to")}.
      </p>
      <p className="hint">
        Length {lengthEstimated ? "≈" : ""}{fmt(lengthM)} m {lengthEstimated
          ? "(estimated: cable route height is not fully recorded)."
          : hasSpecifiedLength
          ? "(specified cable length)."
          : `(along the 3D route${Number(cable.extraM) ? ` with ${fmt(Number(cable.extraM))} m adjustment` : ""}).`}
        {loss && !loss.error && carrier
          ? ` Loss at ${carrierLabel(carrier)}: cable ${fmt(loss.cableDb)} dB + connectors ${fmt(loss.connectorsDb)} dB = ${fmt(loss.totalDb)} dB.`
          : ""}
      </p>
      {loss?.error && <p className="warn">{loss.error}</p>}
      {sourceNote(dasCatalogue(plan).cables[cable.cableId || "1/2"])}
      {sourceNote(DEFAULT_CATALOGUE.connector)}
      <button type="button" className="danger-text" onClick={onDelete}>
        Delete cable
      </button>
    </div>
  );
}

// A cable that changes floor without a shaft: its vertical run is a guess
// (drawn as a slanted line). One click routes it through a shaft: start part →
// shaft → shaft on the other floor → end part, entries stacked, every change listed.
export function ShaftRouteField({ plan, cable, mutate }) {
  const choices = shaftChoices(plan, cable).map((choice) => ({ ...choice, key: JSON.stringify([choice.id, choice.channelId]) }));
  const [pick, setPick] = React.useState("");
  const [result, setResult] = React.useState(null);
  const [connectors, setConnectors] = React.useState(2);
  const chosen = choices.some((c) => c.key === pick) || pick === "new" ? pick : choices.length === 1 ? choices[0].key : "";
  if (result) {
    return (
      <div className="col-span-full rounded-control border border-border-soft p-2 text-ui-sm" role="status">
        {result.problem
          ? <p className="warn m-0">{result.problem}</p>
          : <>
              <strong>Review feeder route</strong>
              <ul className="m-0 pl-4">{result.changes.map((t) => <li key={t}>{t}</li>)}</ul>
              <button type="button" onClick={() => {
                if (result.base === plan) { mutate(result.plan); setResult(null); }
                else setResult({ problem: "The plan changed. Preview the route again." });
              }}>Apply route</button>
            </>}
        <button type="button" onClick={() => setResult(null)}>{result.problem ? "Back" : "Cancel preview"}</button>
      </div>
    );
  }
  if (!needsShaft(plan, cable)) {
    const [from, to] = [cable.from, cable.to].map((id) => plan.sources.find((item) => item.id === id));
    if (cable.continuousFeederId || from?.dasType !== "riser" || to?.dasType !== "riser" ||
      !from.shaftId || from.shaftId !== to.shaftId || from.floorId === to.floorId) return null;
    return <details className="col-span-full">
      <summary>Review legacy shaft connections</summary>
      <Field label="Physical connectors" type="number" min={0} step={1} value={connectors} onChange={setConnectors} />
      <button type="button" onClick={() => setResult({ ...reviewLegacyFeeder(plan, cable.id, connectors), base: plan })}>
        Preview conversion to continuous feeder
      </button>
    </details>;
  }
  const run = () => {
    const choice = choices.find((item) => item.key === chosen);
    const r = routeThroughShaft(plan, cable.id, { riserId: choice?.id || "new", channelId: choice?.channelId });
    setResult({ ...r, base: plan });
  };
  return (
    <section className="col-span-full grid gap-1.5 rounded-control border border-warning bg-warning-soft p-2" aria-label="Shaft">
      <span className="text-ui-sm text-warning-strong">
        Changes floor without a shaft: the vertical run is guessed (slanted line) and its length is estimated.
      </span>
      <Field label="Go through shaft" value={chosen} options={["", ...choices.map((c) => c.key), "new"]}
        optionLabels={{ "": "Choose shaft and feeder", ...Object.fromEntries(choices.map((c) => [c.key, c.label])), new: "New proposed shaft" }}
        onChange={setPick} />
      <button type="button" disabled={!chosen} onClick={run}>Preview shaft route</button>
    </section>
  );
}

// How a drawn cable's route was made, and a reset to what a routing mode
// proposes (asked first: the bends are replaced). The cable, its ports, type
// and radio unit stay; length and RF follow from the new route.
function CableRouteFields({ plan, cable, patch }) {
  const [first, setFirst] = React.useState("horizontal");
  const mode = routingMode(cable.routeMode);
  const bends = (cable.points || []).length;
  const reset = async () => {
    const what = mode === "orthogonal" ? "horizontal and vertical runs" : "a straight line";
    if (!await askConfirm(`Reset the route of this cable to ${what}? Its ${bends} bend${bends === 1 ? "" : "s"} on its own floors are replaced (bends on other floors stay). The cable, its ports and its type are kept.`)) return;
    patch({ points: resetRouteBends(plan, cable, mode, first), routeMode: mode });
  };
  return (
    <section className="col-span-full grid gap-1.5 rounded-control border border-border-soft p-2" aria-label="Cable route">
      <CableRoutingControls
        mode={mode}
        first={first}
        onChange={(f) => {
          if (f.routeMode) patch({ routeMode: f.routeMode });
          if (f.routeFirst) setFirst(f.routeFirst);
        }}
      />
      <span className="text-ui-xs text-muted">
        {bends} bend{bends === 1 ? "" : "s"}.{" "}
        {mode === "orthogonal"
          ? "Drag a run's handle to move it; drag a bend to move it, double-click or right-click it to remove it."
          : "Drag a round handle to add a bend, drag a bend to move it, double-click or right-click it to remove it."}
      </span>
      <span className="flex">
        <button type="button" className="min-h-0 px-2 py-1 text-ui-sm" onClick={reset} disabled={mode === "manual"} title={mode === "manual" ? "Choose Direct or Orthogonal to reset the route to it" : "Replace the bends with the route this mode proposes"}>
          Reset route…
        </button>
      </span>
    </section>
  );
}

// The connector recorded on a cable's port at one end, if any.
const endConnector = (plan, cable, side) => {
  const id = side === "from" ? cable.from : cable.to;
  const end = componentPorts(plan, id).find((p) => p.cableIds.includes(cable.id));
  if (end) return end.connector || "not recorded";
  return connectorOf(plan.sources.find((s) => s.id === id));
};

const radioUnitPortName = (source, unitId, portId) => {
  const unit = (source?.radioUnits || []).find((u) => u.id === unitId);
  const port = unit?.ports?.find((p) => p.id === portId);
  return [unit?.name, port?.name].filter(Boolean).join(" ");
};

// The loss chain of one antenna from its source, for the antenna's panel.
export function AntennaFeed({ plan, antenna, carrier, budget }) {
  if (!carrier) return null;
  const fed = budget?.antennas[antenna.id];
  if (!fed) return null;
  const name = (id) => plan.sources.find((s) => s.id === id)?.name || id;
  const source = plan.sources.find((s) => s.id === fed.sourceId);
  return (
    <div className="das-feed">
      <p className="hint">
        <strong>Port power from the DAS network: {fmt(fed.powerDbm)} dBm</strong> at {carrierLabel(carrier)} (the typed value is
        not used while a cable feeds this antenna).
      </p>
      {fed.combined?.length > 0 && (
        <p className="hint">
          Incoherent sum (stated assumption) of {fed.combined.map((c) => `${fmt(c.powerDbm)} dBm`).join(" + ")}.
        </p>
      )}
      <ol className="hint">
        <li>
          {source?.name}
          {fed.radioUnitId ? ` ${radioUnitPortName(source, fed.radioUnitId, fed.sourcePort)}` : ""}:{" "}
          {fmt(Number.isFinite(fed.sourcePowerDbm) ? fed.sourcePowerDbm : budget.nodeInputDbm[fed.sourceId])} dBm
        </li>
        {fed.steps.map((s, i) => (
          <li key={i}>
            {s.kind === "cable"
              ? `${fmt(s.lengthM)} m ${dasCatalogue(plan).cables[s.cableId]?.name || s.cableId}`
              : s.kind === "connectors"
                ? "connectors"
                : `${name(s.id)}${s.port ? ` (${s.port})` : ""}`}
            : −{fmt(s.lossDb, 2)} dB → {fmt(s.powerAfterDbm)} dBm
          </li>
        ))}
      </ol>
    </div>
  );
}

// Options of the DAS tool in use, shown over the plan: the type the next part
// gets (2/3/4-way splitter, coupler value, combiner) or the cable type, with the
// state of the cable being drawn.
export const DAS_TOOL_IDS = ["dassource", "splitter", "coupler", "combiner", "riser", "dascable"];

export function DasToolBar({
  tool,
  plan,
  dasOptions,
  setDasOptions,
  cableFrom,
  cablePoints = [],
  cancelCable,
  undoCableBend,
  cablePick,
  cableStartPort,
  chooseCableEnd,
  view = "2d",
  cableSuggestion = null,
  nearConnections = null,
  onConnectNear,
  startCableAt,
  onCableSettings,
  onPartSettings,
}) {
  if (!DAS_TOOL_IDS.includes(tool)) return null;
  const pickItem = tool === "dascable" && cablePick ? plan.sources.find((s) => s.id === cablePick) : null;
  // on the 2D plan the port picker opens beside the equipment; the 3D view has it here
  if (pickItem && view === "3d")
    return (
      <div className="das-toolbar" role="toolbar" aria-label="Choose the end">
        <strong>{pickItem.name}</strong>
        <small>{cableStartPort ? "Connect to which end?" : "Start the cable at which end?"}</small>
        <div className="max-h-72 min-w-64 overflow-y-auto">
          <PortPicker
            plan={plan}
            componentId={pickItem.id}
            direction={cableStartPort ? (cableStartPort.dir === "out" ? "in" : "out") : null}
            onPick={(p) => chooseCableEnd({ id: pickItem.id, port: p.id, dir: p.direction === "in" ? "in" : "out", radioUnitId: p.radioUnitId })}
            note={(p) => {
              const cp = pickItem.dasType === "coupler" ? dasCatalogue(plan).couplers[pickItem.partId] : null;
              const loss = cp ? (p.id === "tap" ? couplerTapLossDb(cp) : p.id === "through" ? couplerThroughLossDb(cp) : null) : null;
              return Number.isFinite(loss) ? ` (−${fmt(loss)} dB)` : "";
            }}
          />
        </div>
        <button type="button" onClick={cancelCable}>
          Cancel
        </button>
      </div>
    );
  // Cable drawing controls live in the 2D canvas contextual toolbar.
  if (tool === "dascable" && view === "2d") return null;
  const set = (key, value) => setDasOptions((o) => ({ ...o, [key]: value }));
  const choice = (key, items) => (
    <div className="segmented" role="group">
      {items.map(([value, label, title]) => (
        <button key={value} type="button" title={title} className={dasOptions[key] === value ? "active" : ""} onClick={() => set(key, value)}>
          {label}
        </button>
      ))}
    </div>
  );
  const start = cableFrom ? plan.sources.find((s) => s.id === cableFrom) : null;
  return (
    <div className="das-toolbar" role="toolbar" aria-label="DAS tool options">
      {tool === "splitter" && (
        <>
          <strong>Splitter: {dasCatalogue(plan).splitters[dasOptions.splitter]?.model || dasCatalogue(plan).splitters[dasOptions.splitter]?.name || "–"}</strong>
          <small>{dasCatalogue(plan).splitters[dasOptions.splitter]?.name}</small>
          {onPartSettings && (
            <button type="button" onClick={onPartSettings}>
              Change…
            </button>
          )}
          <small>Click on the plan to place it.</small>
        </>
      )}
      {tool === "coupler" && (
        <>
          <strong>Coupler: {dasCatalogue(plan).couplers[dasOptions.coupler]?.model || dasCatalogue(plan).couplers[dasOptions.coupler]?.name || "–"}</strong>
          <small>{dasCatalogue(plan).couplers[dasOptions.coupler]?.name}</small>
          {onPartSettings && (
            <button type="button" onClick={onPartSettings}>
              Change…
            </button>
          )}
          <small>Click on the plan to place it.</small>
        </>
      )}
      {tool === "combiner" && (
        <>
          <strong>Combiner: {dasCatalogue(plan).inline[dasOptions.combiner]?.model || dasCatalogue(plan).inline[dasOptions.combiner]?.name || "–"}</strong>
          <small>{dasCatalogue(plan).inline[dasOptions.combiner]?.name}</small>
          {onPartSettings && (
            <button type="button" onClick={onPartSettings}>
              Change…
            </button>
          )}
          <small>Click on the plan to place it.</small>
        </>
      )}
      {tool === "riser" && (
        <>
          <strong>Shaft: {dasCatalogue(plan).risers[dasOptions.riser]?.model || dasCatalogue(plan).risers[dasOptions.riser]?.name || "–"}</strong>
          {onPartSettings && (
            <button type="button" onClick={onPartSettings}>
              Change…
            </button>
          )}
          <small>Click on the plan to place the shaft (where the feeder changes floor).</small>
        </>
      )}
      {tool === "dassource" && <small>Click on the plan to place the source (BTS / repeater).</small>}
      {tool === "dascable" && (
        <>
          <strong>
            Cable: {dasOptions.cable === "auto" || !dasCatalogue(plan).cables[dasOptions.cable]
              ? "Auto"
              : dasCatalogue(plan).cables[dasOptions.cable].name}
          </strong>
          {onCableSettings && (
            <button type="button" onClick={onCableSettings}>
              Change…
            </button>
          )}
          <CableRoutingControls mode={routingMode(dasOptions.routeMode)} first={dasOptions.routeFirst} onChange={(fields) => setDasOptions((o) => ({ ...o, ...fields }))} />
          <small className="text-ui-xs" role="status">
            {pickItem
              ? `${pickItem.name}: choose the port beside it (green = free and compatible).`
              : start && cableStartPort
                ? `From ${start.name} ${portsOf(plan, start).find((p) => p.id === cableStartPort.port)?.label || ""}${
                    cableStartPort.floorId && cableStartPort.floorId !== plan.selectedFloorId ? ` (${plan.floors.find((f) => f.id === cableStartPort.floorId)?.name || "another floor"})` : ""
                  }: ${routingMode(dasOptions.routeMode) === "direct" ? "click" : `click bends${cablePoints.length ? ` (${cablePoints.length} so far)` : ""}, then`} the other part, antenna or port. Change floor to continue there.`
                : "Click a part, antenna or port to start. Green ports are free; one free port is used at once."}
          </small>
          {start && cableStartPort && onConnectNear && nearConnections && (
            <NearestConnections list={nearConnections} onConnect={onConnectNear} unit={plan.property?.unit || "m"} />
          )}
          {cableSuggestion && startCableAt && (
            <button
              type="button"
              title="Start the next cable at this output (nothing is connected until you click the other end)"
              onClick={() => startCableAt({ componentId: cableSuggestion.componentId, id: cableSuggestion.port, direction: "out", radioUnitId: cableSuggestion.radioUnitId, name: cableSuggestion.portName })}
            >
              Next: {cableSuggestion.name}
            </button>
          )}
          <label className="inline-flex items-center gap-1 text-ui-xs text-text-secondary" title="After a cable from a splitter, coupler or combiner output, offer its next free output">
            <input type="checkbox" checked={dasOptions.autoAdvance !== false} onChange={(e) => setDasOptions((o) => ({ ...o, autoAdvance: e.target.checked }))} />
            Suggest next output
          </label>
          {start && cablePoints.length > 0 && (
            <button type="button" onClick={undoCableBend} title="Remove the last bend (Backspace)">
              Undo bend
            </button>
          )}
          {(start || pickItem) && (
            <button type="button" onClick={cancelCable} title="Cancel this cable (Esc or right-click)">
              Cancel
            </button>
          )}
        </>
      )}
    </div>
  );
}
