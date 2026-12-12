// Which Network & RF carriers one radio unit transmits, on which of its RF
// ports, and how its output power is allocated to them. The calculation is in
// infra/cellular/carrierMapping.js; nothing here picks a carrier or a power for
// the user: a suggestion is shown only when exactly one carrier matches.
import React from "react";
import { Badge, Button, Checkbox, Input, Select } from "../ui/Controls.jsx";
import { carrierLabel } from "../../infra/cellular/bands.js";
import {
  ALLOCATION_POLICIES,
  addCarrierAssignment,
  allocateRadioUnitPower,
  assignmentIssues,
  assignmentsOf,
  pairKey,
  patchCarrierAssignment,
  radioUnitPortRange,
  removeCarrierAssignment,
  setAllocationPolicy,
  setAllocationShare,
  suggestCarriers,
} from "../../infra/cellular/carrierMapping.js";
import { patchRadioUnit } from "../../infra/cellular/radioUnits.js";
import { FROM_RADIO_UNIT, linkableUnit } from "../../infra/cellular/radioUnitCarrierLink.js";
import { dbmToWatts } from "../../infra/cellular/engine/signalFlow.js";

const fieldLabel = "grid gap-1 text-ui-sm font-semibold text-text-secondary";
const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const STATUS = {
  ok: ["success", "Allocated"],
  unevaluated: ["warning", "Not evaluated"],
  inactive: ["neutral", "Inactive"],
  invalid: ["error", "Invalid"],
};

export default function RadioUnitCarriers({ plan, part, unit, carriers, sectors, onChange }) {
  // only the mapping fields are written back, so the saved unit keeps its shape
  const save = (next) =>
    onChange(patchRadioUnit(part, unit.id, {
      carrierAssignments: next.carrierAssignments,
      ...(next.assignmentSeq != null && { assignmentSeq: next.assignmentSeq }),
      ...(next.powerAllocation && { powerAllocation: next.powerAllocation }),
    }));
  const assignments = assignmentsOf(unit);
  const portRanges = new Map(unit.ports.map((p) => [p.id, radioUnitPortRange(unit, p)]));
  const portName = (id) => unit.ports.find((p) => p.id === id)?.name || id;
  const suggestion = suggestCarriers(unit, carriers);
  const assigned = new Set(assignments.map((a) => a.carrierId).filter(Boolean));
  const allocation = allocateRadioUnitPower(unit, {
    portRatings: new Map(unit.ports.filter((p) => Number(p.maxPowerW) > 0).map((p) => [p.id, Number(p.maxPowerW)])),
    portEnabled: (id) => unit.ports.find((p) => p.id === id)?.enabled !== false,
  });
  const policy = unit.powerAllocation?.policy || "";
  const shares = unit.powerAllocation?.shares || {};
  const carrierName = (a) => {
    if (!a.carrierId) return "Documented only (not predicted)";
    const c = carriers.find((x) => x.id === a.carrierId);
    return c ? carrierLabel(c) : `${a.carrierId} (deleted)`;
  };
  const carrierOptions = (a) => [
    ...carriers.map((c) => ({ id: c.id, label: carrierLabel(c) })),
    ...(a.carrierId && !carriers.some((c) => c.id === a.carrierId) ? [{ id: a.carrierId, label: `${a.carrierId} (deleted)` }] : []),
  ];
  const sectorOptions = [{ id: "", label: unit.sectorId ? "Radio unit's sector" : "Not assigned" }, ...sectors.map((s) => ({ id: s.id, label: s.name || s.id }))];

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" onClick={() => save(addCarrierAssignment(unit, suggestion.suggested && !assigned.has(suggestion.suggested) ? suggestion.suggested : null, []))}>
          + Assign carrier
        </Button>
        {suggestion.suggested && !assigned.has(suggestion.suggested) && (
          <small className="text-ui-xs text-text-secondary">
            Matches {carrierLabel(carriers.find((c) => c.id === suggestion.suggested))}
          </small>
        )}
        {suggestion.ambiguous && (
          <small className="text-ui-xs text-warning-strong">Several carriers match this radio unit: choose one.</small>
        )}
      </div>
      {!assignments.length && (
        <p className="m-0 text-ui-sm leading-relaxed text-muted">
          {linkableUnit(unit)
            ? "No carrier assigned. Cabled ports of this radio unit send nothing until a carrier is assigned."
            : "Set the operator, technology and band above: the carrier is then made and linked by itself (no need to add it in Network & RF)."}
        </p>
      )}
      <ul className="m-0 grid list-none gap-1 p-0" aria-label={`Carriers of ${unit.name || "radio unit"}`}>
        {assignments.map((a) => {
          const issues = assignmentIssues(plan, unit, a, { carriers, sectors, portRanges });
          const set = (fields) => save(patchCarrierAssignment(unit, a.id, fields));
          const auto = carriers.find((c) => c.id === a.carrierId)?.source === FROM_RADIO_UNIT;
          return (
            <li key={a.id} className={`grid gap-1.5 rounded-control border p-1.5 ${a.enabled === false ? "border-border-soft bg-disabled" : "border-border-soft"}`}>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1.5">
                <Select aria-label="Carrier" value={a.carrierId || ""} onChange={(e) => set({ carrierId: e.target.value || null, documentedOnly: !e.target.value })} title={carrierName(a)}>
                  <option value="">Documented only (not predicted)</option>
                  {carrierOptions(a).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </Select>
                <label className="flex items-center gap-1 text-ui-sm text-text">
                  <Checkbox checked={a.enabled !== false} onChange={(e) => set({ enabled: e.target.checked })} />
                  On
                </label>
                <Button size="sm" variant="danger" onClick={() => save(removeCarrierAssignment(unit, a.id))}>
                  Remove
                </Button>
              </div>
              <fieldset className="m-0 flex flex-wrap gap-x-3 gap-y-1 border-0 p-0">
                <legend className="mb-0.5 p-0 text-ui-xs font-semibold text-text-secondary">RF ports</legend>
                {auto && (
                  <p className="m-0 mb-1 w-full text-ui-xs text-text-secondary" data-carrier-from-unit>
                    Made from this radio unit's operator, technology and band, and kept in step with its frequency and
                    bandwidth: change them on the radio unit.
                  </p>
                )}
                {unit.ports.map((p) => (
                  <label key={p.id} className="flex items-center gap-1 text-ui-sm text-text">
                    <Checkbox
                      checked={(a.portIds || []).includes(p.id)}
                      onChange={(e) =>
                        set({ portIds: e.target.checked ? [...(a.portIds || []), p.id] : (a.portIds || []).filter((id) => id !== p.id) })
                      }
                    />
                    {p.name}
                    {p.enabled === false && <span className="text-ui-xs text-muted">(off)</span>}
                  </label>
                ))}
              </fieldset>
              <div className="grid grid-cols-2 gap-1.5">
                <label className={fieldLabel}>
                  Sector
                  <Select value={a.sectorId || ""} onChange={(e) => set({ sectorId: e.target.value })}>
                    {sectorOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                    {a.sectorId && !sectors.some((s) => s.id === a.sectorId) && <option value={a.sectorId}>{a.sectorId} (deleted)</option>}
                  </Select>
                </label>
                <label className={fieldLabel}>
                  Branch
                  <Input value={a.branch || ""} placeholder="e.g. A" onChange={(e) => set({ branch: e.target.value })} />
                </label>
              </div>
              <label className="flex items-start gap-1.5 text-ui-sm text-text" title="Only when this cell is sent by several radio units into the same antenna port">
                <Checkbox checked={a.sameCellCombining === "incoherent"} onChange={(e) => set({ sameCellCombining: e.target.checked ? "incoherent" : "" })} />
                <span>Same cell from several radio units may be summed as incoherent power (stated assumption)</span>
              </label>
              {issues.map((i) => (
                <small key={`${i.field}-${i.text}`} className={`text-ui-xs ${i.level === "error" ? "text-error-strong" : "text-warning-strong"}`}>
                  {i.level === "error" ? "Error" : "Check"}: {i.text}.
                </small>
              ))}
            </li>
          );
        })}
      </ul>
      {assignments.length > 0 && (
        <div className="grid gap-1.5">
          <label className={fieldLabel}>
            Power allocation
            <Select value={policy} onChange={(e) => save(setAllocationPolicy(unit, e.target.value))}>
              <option value="">Not chosen</option>
              {Object.entries(ALLOCATION_POLICIES).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
          <table className="w-full border-collapse text-ui-sm" aria-label="Power per carrier and port">
            <thead>
              <tr className="text-left text-ui-xs text-text-secondary">
                <th className="py-0.5 pr-1 font-semibold">Carrier</th>
                <th className="py-0.5 pr-1 font-semibold">Port</th>
                {(policy === "percent" || policy === "explicit") && <th className="py-0.5 pr-1 font-semibold">{policy === "percent" ? "%" : "dBm"}</th>}
                <th className="py-0.5 pr-1 text-right font-semibold">Allocated</th>
                <th className="py-0.5 font-semibold">State</th>
              </tr>
            </thead>
            <tbody>
              {allocation.pairs.map((p) => {
                const a = assignments.find((x) => x.id === p.assignmentId);
                const [variant, label] = STATUS[p.status] || STATUS.invalid;
                return (
                  <tr key={p.key} className="border-t border-border-soft align-top">
                    <td className="max-w-0 truncate py-0.5 pr-1" title={carrierName(a)}>{carrierName(a)}</td>
                    <td className="py-0.5 pr-1">{portName(p.portId)}</td>
                    {(policy === "percent" || policy === "explicit") && (
                      <td className="w-20 py-0.5 pr-1">
                        <Input
                          type="number"
                          step="any"
                          aria-label={`${policy === "percent" ? "Percentage" : "Power"} ${portName(p.portId)}`}
                          value={shares[pairKey(p.assignmentId, p.portId)] ?? ""}
                          onChange={(e) => save(setAllocationShare(unit, p.assignmentId, p.portId, e.target.value))}
                        />
                      </td>
                    )}
                    <td className="whitespace-nowrap py-0.5 pr-1 text-right tabular-nums">
                      {Number.isFinite(p.allocatedDbm) ? `${fmt(p.allocatedDbm, 2)} dBm · ${fmt(dbmToWatts(p.allocatedDbm), 2)} W` : "–"}
                    </td>
                    <td className="py-0.5" title={p.reasons.join("; ")}>
                      <Badge variant={variant}>{label}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {Number.isFinite(allocation.availableW) && (
            <small className="text-ui-xs text-text-secondary">
              {fmt(allocation.totalAllocatedW, 2)} W of {fmt(allocation.availableW, 2)} W allocated (summed in watts).
            </small>
          )}
          {allocation.issues.map((i) => (
            <small key={i.text} className={`text-ui-xs ${i.level === "error" ? "text-error-strong" : "text-warning-strong"}`}>
              {i.text}.
            </small>
          ))}
        </div>
      )}
    </div>
  );
}
