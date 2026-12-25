// Physical RF ports: a picker for connecting cables, the port list of a
// selected component (edit, connect, disconnect, locate) and the two exact
// endpoints of a selected cable. The floor plan and the design plan both use
// these, over the same port model (infra/cellular/physicalPorts.js).
import { askConfirm } from "../ui/confirmDialog.jsx";
import React, { useState } from "react";
import { Badge, Button, Checkbox, Input, Select } from "../ui/Controls.jsx";
import {
  cableEndpoints,
  componentPorts,
  endpointLabel,
  endpointOk,
  networkIssues,
  patchPartPort,
  reconnectCable,
  unassignedCables,
  withoutCables,
} from "../../infra/cellular/physicalPorts.js";
import { issueFixes } from "../../infra/cellular/issueFixes.js";
import IssueFixes from "./IssueFixes.jsx";
import { RU_CONNECTORS, patchRadioUnitPort, radioUnitPortIssues, radioUnitsOf } from "../../infra/cellular/radioUnits.js";

const DIR_LABEL = { in: "IN", out: "OUT", bidirectional: "IN/OUT" };
const STATE_BADGE = {
  free: ["success", "Free"],
  connected: ["neutral", "Connected"],
  disabled: ["warning", "Disabled"],
  conflict: ["error", "Two cables"],
};
const fieldLabel = "grid gap-1 text-ui-sm font-semibold text-text-secondary";

const portTitle = (p) =>
  [
    `${p.unitName ? `${p.unitName} ` : ""}${p.name} (${DIR_LABEL[p.direction]})`,
    p.connected ? `Cable to ${p.connected.componentName}${p.connected.portName ? ` ${p.connected.portName}` : ""}` : p.enabled ? "Free" : "Disabled",
    p.virtual ? "Logical feeder port" : `Connector: ${p.connector || "not recorded"}`,
    p.pairedPortId ? `Paired with ${p.direction === "in" ? "OUT" : "IN"} on the same feeder channel` : null,
    p.fromMHz != null ? `Frequency: ${p.fromMHz}–${p.toMHz} MHz` : "Frequency range: not specified",
    p.maxPowerW != null ? `Rated ${p.maxPowerW} W` : null,
    p.unitEnabled === false ? "Radio unit switched off" : null,
    p.description || null,
  ]
    .filter(Boolean)
    .join("\n");

// Ports in groups: one per radio unit, then the component's own ports.
function groupsOf(plan, item, ports) {
  const units = radioUnitsOf(item);
  const groups = units.map((u) => ({ id: u.id, title: u.name || "Radio unit", unit: u, ports: ports.filter((p) => p.radioUnitId === u.id) }));
  const own = ports.filter((p) => !p.radioUnitId);
  if (own.length) groups.push({ id: "own", title: units.length ? "Legacy BTS outputs" : null, ports: own });
  return groups.filter((g) => g.ports.length);
}

const usable = (p, direction, ignoreCableId) =>
  p.enabled &&
  (!direction || p.direction === direction || p.direction === "bidirectional") &&
  p.cableIds.filter((id) => id !== ignoreCableId).length < p.maxCables;

/**
 * Choose one port of a component. direction: "in" | "out" | null (either).
 * Used ports, disabled ports and ports of the wrong direction cannot be picked.
 */
export function PortPicker({ plan, componentId, direction = null, onPick, ignoreCableId = null, note }) {
  const item = plan.sources.find((s) => s.id === componentId);
  // only the ports of the direction asked for (an output picker lists no inputs)
  const ports = componentPorts(plan, componentId).filter((p) => !direction || p.direction === direction || p.direction === "bidirectional");
  if (!item) return null;
  const groups = groupsOf(plan, item, ports);
  const anyUsable = ports.some((p) => usable(p, direction, ignoreCableId));
  return (
    <div className="grid gap-1.5" role="group" aria-label={`Ports of ${item.name}`}>
      {groups.map((g) => {
        const free = g.ports.filter((p) => usable(p, direction, ignoreCableId)).length;
        const list = (
          <div className="flex flex-wrap gap-1">
            {g.ports.map((p) => {
              const ok = usable(p, direction, ignoreCableId);
              return (
                <Button
                  key={p.id}
                  size="sm"
                  variant={ok ? "secondary" : "ghost"}
                  disabled={!ok}
                  title={portTitle(p)}
                  aria-label={`${g.title ? `${g.title} ` : ""}${p.name}, ${DIR_LABEL[p.direction]}, ${p.connected ? "used" : p.enabled ? "free" : "disabled"}`}
                  onClick={() => onPick(p)}
                  className="gap-1"
                >
                  <span className="text-ui-xs font-bold text-muted">{DIR_LABEL[p.direction]}</span>
                  {p.name}
                  {note?.(p)}
                  {!p.enabled ? " · off" : p.connected && !p.cableIds.includes(ignoreCableId) ? " · used" : ""}
                </Button>
              );
            })}
          </div>
        );
        if (!g.title) return <React.Fragment key={g.id}>{list}</React.Fragment>;
        return (
          <details key={g.id} open={groups.length <= 3 || free > 0} className="rounded-control border border-border-soft px-2 py-1">
            <summary className="cursor-pointer text-ui-sm font-semibold text-text">
              {g.title}
              {g.unit?.enabled === false && " (switched off)"}
              <span className="ml-1 font-normal text-muted">
                {free} of {g.ports.length} free
              </span>
            </summary>
            <div className="pt-1">{list}</div>
          </details>
        );
      })}
      {!anyUsable && (
        <p className="m-0 text-ui-sm text-warning-strong">
          No free {direction === "in" ? "input" : direction === "out" ? "output" : "port"} on {item.name}.
          {item.dasType === "source" && radioUnitsOf(item).length === 0 ? "" : item.dasType === "source" ? " Add radio unit ports in the BTS settings." : ""}
        </p>
      )}
    </div>
  );
}

function PortEditor({ plan, item, port, mutate }) {
  const unitId = port.radioUnitId;
  const stored = unitId
    ? radioUnitsOf(item).find((u) => u.id === unitId)?.ports?.find((p) => p.id === port.id) || {}
    : item.portSettings?.[port.id] || {};
  const set = (fields) =>
    mutate((p) => ({
      ...p,
      sources: p.sources.map((s) => (s.id !== item.id ? s : unitId ? patchRadioUnitPort(s, unitId, port.id, fields) : patchPartPort(s, port.id, fields))),
    }));
  const issues = radioUnitPortIssues(stored);
  const value = (k) => stored[k] ?? "";
  const listId = `connectors-${item.id}-${port.id}`;
  return (
    <div className="grid gap-2 rounded-control border border-border-soft bg-app p-2">
      <div className="grid grid-cols-2 gap-2">
        <label className={fieldLabel}>
          Port name
          <Input value={value("name") || port.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className={fieldLabel}>
          Connector
          <Input list={listId} disabled={port.virtual} value={value("connector")} placeholder={port.virtual ? "Logical port" : port.connector || "Not recorded"} onChange={(e) => set({ connector: e.target.value })} />
          <datalist id={listId}>
            {RU_CONNECTORS.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <label className={fieldLabel}>
          Max power (W)
          <Input type="number" min={0} step="any" value={value("maxPowerW")} placeholder={port.maxPowerW ?? "Unknown"} onChange={(e) => set({ maxPowerW: e.target.value })} />
        </label>
        <label className={fieldLabel}>
          From (MHz)
          <Input type="number" min={0} step="any" value={value("fromMHz")} placeholder={port.fromMHz ?? "Unknown"} onChange={(e) => set({ fromMHz: e.target.value })} />
        </label>
        <label className={fieldLabel}>
          To (MHz)
          <Input type="number" min={0} step="any" value={value("toMHz")} placeholder={port.toMHz ?? "Unknown"} onChange={(e) => set({ toMHz: e.target.value })} />
        </label>
      </div>
      <label className={fieldLabel}>
        Description
        <Input value={value("description")} onChange={(e) => set({ description: e.target.value })} />
      </label>
      <label className="flex items-center gap-2 text-ui-sm text-text">
        <Checkbox disabled={Boolean(port.channelId && port.cableIds.length)} checked={stored.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} />
        Port enabled
        {port.connected && stored.enabled === false && <span className="text-warning-strong">(its cable is kept, but not used for RF)</span>}
      </label>
      {issues.map((i) => (
        <p key={i.field} className="m-0 text-ui-sm text-error-strong">
          {i.text}.
        </p>
      ))}
    </div>
  );
}

/**
 * The ports of the selected component: name, direction, connector, status and
 * what each connects to, with Edit, Connect, Disconnect and Locate.
 * onConnect(port): start a cable at that port (the host decides how);
 * onLocate(componentId): select the equipment at the other end.
 */
export function PortManager({ plan, componentId, mutate, onConnect, onLocate, title = "Ports" }) {
  const item = plan.sources.find((s) => s.id === componentId);
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState("");
  if (!item) return null;
  const ports = componentPorts(plan, componentId);
  const groups = groupsOf(plan, item, ports);
  const loose = unassignedCables(plan, componentId);
  const name = (id) => plan.sources.find((s) => s.id === id)?.name || "?";
  const disconnect = async (p) => {
    const other = p.connected;
    if (!await askConfirm(`Disconnect ${p.unitName ? `${p.unitName} ` : ""}${p.name} from ${other?.componentName || "the other end"}? The cable is deleted.`, { title: "Disconnect cable", confirmLabel: "Disconnect", danger: true })) return;
    mutate((plan_) => withoutCables(plan_, p.cableIds));
  };
  const resolve = (cable, side, portId) => {
    const r = reconnectCable(plan, cable.id, side, { componentId, portId });
    if (r.problem) setMessage(r.problem);
    else {
      setMessage("");
      mutate((p) => reconnectCable(p, cable.id, side, { componentId, portId }).plan || p);
    }
  };
  const issues = networkIssues(plan).filter(
    (i) => i.level !== "unknown" && (i.componentId === componentId || (i.cableId && (plan.cellular?.cables || []).some((c) => c.id === i.cableId && (c.from === componentId || c.to === componentId)))),
  );
  // problems with options to resolve them; their plain warning is not repeated
  const fixes = issueFixes(plan, { kinds: ["no-input", "connector"] }).filter((f) => f.componentIds.includes(componentId));
  const fixedCables = new Set(fixes.map((f) => f.cableId).filter(Boolean));
  const plainIssues = issues.filter((i) => !(i.code === "compatibility" && /Connectors differ/.test(i.text) && fixedCables.has(i.cableId)));
  return (
    <section className="grid gap-2 border-t border-border-soft pt-2" aria-label={`${title} of ${item.name}`}>
      <div className="flex items-center justify-between gap-2">
        <strong className="text-ui-base text-text">{title}</strong>
        <span className="text-ui-sm text-muted">
          {ports.filter((p) => p.cableIds.length).length} of {ports.length} connected
        </span>
      </div>
      {groups.map((g) => (
        <div key={g.id} className="grid gap-1">
          {g.title && (
            <span className="text-ui-sm font-semibold text-text-secondary">
              {g.title}
              {g.unit?.enabled === false && <Badge variant="warning" className="ml-1">Off</Badge>}
            </span>
          )}
          <ul className="m-0 grid list-none gap-1 p-0">
            {g.ports.map((p) => {
              const [variant, label] = STATE_BADGE[p.state];
              const open = editing === p.id;
              return (
                <li key={p.id} className="grid gap-1 rounded-control border border-border-soft p-1.5" title={portTitle(p)}>
                  <div className="flex flex-wrap items-center gap-1.5 text-ui-sm text-text">
                    <strong>{p.name}</strong>
                    <span className="text-ui-xs font-bold text-muted">{DIR_LABEL[p.direction]}</span>
                    <span className="text-muted">{p.connector || "connector ?"}</span>
                    <Badge variant={variant}>{label}</Badge>
                    {p.legacy && <Badge variant="neutral">Legacy</Badge>}
                  </div>
                  {p.connected && (
                    <span className="text-ui-sm text-text-secondary">
                      {(() => {
                        const e = cableEndpoints(plan, p.connected.cableId);
                        const mine = e.from?.componentId === componentId && e.from?.port?.id === p.id;
                        return `${mine ? "To" : "From"} ${endpointLabel(plan, mine ? e.to : e.from)}`;
                      })()}
                    </span>
                  )}
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setEditing(open ? null : p.id)}>
                      {open ? "Close" : "Edit port"}
                    </Button>
                    {onConnect && !p.cableIds.length && p.enabled && (
                      <Button size="sm" variant="ghost" onClick={() => onConnect(p)}>
                        Connect
                      </Button>
                    )}
                    {p.cableIds.length > 0 && (
                      <Button size="sm" variant="ghost" onClick={() => disconnect(p)}>
                        Disconnect
                      </Button>
                    )}
                    {onLocate && p.connected && (
                      <Button size="sm" variant="ghost" onClick={() => onLocate(p.connected.componentId, p.connected.cableId)}>
                        Locate {p.connected.componentName}
                      </Button>
                    )}
                  </div>
                  {open && <PortEditor plan={plan} item={item} port={p} mutate={mutate} />}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {loose.length > 0 && (
        <div className="grid gap-1 rounded-control border border-warning/40 bg-warning-soft p-2 text-ui-sm text-warning-strong">
          <strong>Cables without a port</strong>
          {loose.map(({ cable, side, end }) => {
            const choices = ports.filter((p) => usable(p, side === "to" ? "in" : "out", cable.id));
            return (
              <label key={cable.id} className="grid gap-1">
                {side === "to" ? `From ${name(cable.from)}` : `To ${name(cable.to)}`}: {end.text}.
                <Select value="" onChange={(e) => e.target.value && resolve(cable, side, e.target.value)}>
                  <option value="">Choose the {side === "to" ? "input" : "output"} port…</option>
                  {choices.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.unitName ? `${p.unitName} ` : ""}
                      {p.name}
                    </option>
                  ))}
                </Select>
              </label>
            );
          })}
        </div>
      )}
      <IssueFixes plan={plan} issues={fixes} mutate={mutate} title="Resolve" />
      {plainIssues.slice(0, 6).map((i, n) => (
        <p key={n} className={`m-0 text-ui-sm ${i.level === "error" ? "text-error-strong" : "text-warning-strong"}`}>
          {i.level === "error" ? "Error" : "Check"}: {i.text}
        </p>
      ))}
      {message && (
        <p role="alert" className="m-0 text-ui-sm text-error-strong">
          {message}
        </p>
      )}
    </section>
  );
}

const STATUS_TEXT = {
  explicit: null,
  resolved: "older cable: port worked out from the part",
  legacy: "legacy BTS output",
  ambiguous: "port not chosen",
};

/**
 * The exact endpoints of a cable ("From: BTS-01 / RU-02 / P1", "To: COM-01 /
 * In 2") with their state, and moving either end to another port or part.
 */
export function CableEndpoints({ plan, cable, mutate, onLocate }) {
  const [side, setSide] = useState(null);
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState("");
  const ends = cableEndpoints(plan, cable);
  const candidates = (plan.sources || []).filter((s) =>
    side === "from" ? s.kind === "das" : side === "to" ? (s.kind === "cellular" || (s.kind === "das" && s.dasType !== "source")) : false,
  );
  const floorName = (id) => plan.floors?.find((f) => f.id === id)?.name || "";
  const move = (port) => {
    const endpoint = { componentId: target, radioUnitId: port.radioUnitId, portId: port.id };
    const r = reconnectCable(plan, cable.id, side, endpoint);
    if (r.problem) {
      setMessage(r.problem);
      return;
    }
    mutate((p) => reconnectCable(p, cable.id, side, endpoint).plan || p);
    setSide(null);
    setMessage("");
  };
  const open = (which) => {
    setSide(side === which ? null : which);
    setTarget(ends[which]?.componentId || "");
    setMessage("");
  };
  const row = (which, label) => {
    const end = ends[which];
    const note = end && (endpointOk(end) ? STATUS_TEXT[end.status] : end.text);
    const field = which === "from" ? "fromConnector" : "toConnector";
    return (
      <div className="grid gap-0.5">
        <div className="flex flex-wrap items-center gap-1.5 text-ui-sm text-text">
          <strong>{label}:</strong>
          <span>{endpointLabel(plan, end)}</span>
          {end && !endpointOk(end) && <Badge variant={end.status === "ambiguous" ? "warning" : "error"}>{end.status === "ambiguous" ? "Choose port" : "Invalid"}</Badge>}
          <Button size="sm" variant="ghost" aria-expanded={side === which} onClick={() => open(which)}>
            {side === which ? "Cancel" : "Reconnect"}
          </Button>
          {onLocate && end?.componentId && (
            <Button size="sm" variant="ghost" onClick={() => onLocate(end.componentId)}>
              Locate
            </Button>
          )}
        </div>
        {note && <span className="text-ui-xs text-muted">{note}</span>}
        <label className={fieldLabel}>
          {which === "from" ? "Cable start connector" : "Cable end connector"}
          <Select value={cable[field] || ""} onChange={(e) => {
            const value = e.target.value;
            mutate((p) => ({ ...p, cellular: { ...p.cellular, cables: p.cellular.cables.map((item) =>
              item.id === cable.id ? { ...item, [field]: value || undefined } : item,
            ) } }));
          }}>
            <option value="">Not recorded</option>
            {[...new Set([...RU_CONNECTORS, ...(cable[field] ? [cable[field]] : [])])].map((type) =>
              <option key={type} value={type}>{type}</option>,
            )}
          </Select>
          {end?.port?.connector && <span className="text-ui-xs font-normal text-muted">Equipment port: {end.port.connector}</span>}
        </label>
      </div>
    );
  };
  return (
    <section className="grid gap-1.5 rounded-control border border-border-soft p-2" aria-label="Cable endpoints">
      {row("from", "From")}
      {row("to", "To")}
      {side && (
        <div className="grid gap-1.5 border-t border-border-soft pt-1.5">
          <label className={fieldLabel}>
            {side === "from" ? "Start at" : "End at"}
            <Select value={target} onChange={(e) => setTarget(e.target.value)}>
              {candidates.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} {floorName(s.floorId) ? `(${floorName(s.floorId)})` : ""}
                </option>
              ))}
            </Select>
          </label>
          {target && (
            <PortPicker plan={plan} componentId={target} direction={side === "from" ? "out" : "in"} ignoreCableId={cable.id} onPick={move} />
          )}
          <span className="text-ui-xs text-muted">The route, cable type, length and connectors stay as they are.</span>
        </div>
      )}
      {message && (
        <p role="alert" className="m-0 text-ui-sm text-error-strong">
          {message}
        </p>
      )}
    </section>
  );
}

/**
 * The number of RF input ports of a placed antenna (multi-port antennas from
 * their datasheet). Physical connections only: the prediction does not model
 * MIMO from the number of ports. A connected port cannot be removed here.
 */
export function AntennaPortCount({ plan, antenna, mutate }) {
  const ports = componentPorts(plan, antenna.id);
  const [message, setMessage] = useState("");
  const set = (value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 16) {
      setMessage("Enter a whole number of RF ports from 1 to 16.");
      return;
    }
    const lost = ports.slice(n).filter((p) => p.cableIds.length);
    if (lost.length) {
      setMessage(`${lost.map((p) => p.name).join(", ")} ${lost.length === 1 ? "is" : "are"} connected: disconnect first.`);
      return;
    }
    setMessage("");
    mutate((p) => ({ ...p, sources: p.sources.map((s) => (s.id === antenna.id ? { ...s, rfPorts: n === 1 ? undefined : n } : s)) }));
  };
  return (
    <label className={fieldLabel}>
      RF input ports
      <Input type="number" min={1} max={16} step={1} value={ports.length} onChange={(e) => set(e.target.value)} />
      <span className="text-ui-xs font-normal text-muted">Physical ports only: the prediction does not assume MIMO from the port count.</span>
      {message && (
        <span role="alert" className="font-normal text-error-strong">
          {message}
        </span>
      )}
    </label>
  );
}
