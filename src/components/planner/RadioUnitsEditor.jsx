// Radio units mounted in one BTS, with editable RF and physical properties.
import { askConfirm, showAlert } from "../ui/confirmDialog.jsx";
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Input,
  Select,
  Textarea,
} from "../ui/Controls.jsx";
import { AppIcon } from "../ui/AppIcon.jsx";
import OptionPicker from "./OptionPicker.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import RadioUnitCarriers from "./RadioUnitCarriers.jsx";
import { useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import { cellularOf } from "../../infra/cellular/model.js";
import {
  DUPLEX_MODES,
  POWER_BASES,
  POWER_UNITS,
  convertPower,
  duplicateEquipmentIds,
  duplicateRadioUnit,
  moveRadioUnit,
  normalizeRadioUnit,
  optionChoices,
  patchRadioUnit,
  radioUnitIssues,
  radioUnitPower,
  radioUnitsOf,
  RU_CONNECTORS,
  patchRadioUnitPort,
  portsRemovedBy,
  radioUnitPortIssues,
  removeRadioUnit,
  setPortCount,
  setRadioUnitEnabled,
  technologyLabel,
} from "../../infra/cellular/radioUnits.js";
import { bandInfo, carrierLabel } from "../../infra/cellular/bands.js";
import {
  assignmentIssues,
  assignmentsOf,
} from "../../infra/cellular/carrierMapping.js";
import {
  cablesOfRadioUnit,
  cablesOnPorts,
  componentPorts,
  withoutCables,
} from "../../infra/cellular/physicalPorts.js";

const newId = () =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `ru-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const fmt = (v, d) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const fieldLabel = "grid gap-1 text-ui-sm font-semibold text-text-secondary";
const groupStyle =
  "grid min-w-0 gap-2 rounded-card border border-border-soft p-2";

function Issues({ issues }) {
  const missing = issues.filter((i) => i.level === "missing");
  const rest = issues.filter((i) => i.level !== "missing");
  if (!issues.length) return null;
  return (
    <ul className="m-0 grid list-disc gap-0.5 px-6 pb-2 text-ui-sm">
      {missing.length > 0 && (
        <li className="text-warning-strong">
          Draft: {missing.map((i) => i.text).join(", ")}.
        </li>
      )}
      {rest.map((i) => (
        <li
          key={`${i.field}-${i.text}`}
          className={
            i.level === "error" ? "text-error-strong" : "text-warning-strong"
          }
        >
          {i.level === "error" ? "Error" : "Check"}: {i.text}.
        </li>
      ))}
    </ul>
  );
}

// The RF output ports of one radio unit: how many (applied on Enter or when the
// box is left, never per keystroke), and each port's name, connector, on/off
// and what it is connected to. Removing a connected port needs a decision.
function PortsField({ plan, unit, part, onChange, mutate, draft = false }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState(null);
  const states = plan
    ? componentPorts(plan, part.id).filter((p) => p.radioUnitId === unit.id)
    : [];
  const stateOf = (id) => states.find((p) => p.id === id);
  const commit = async () => {
    if (text == null) return;
    try {
      const next = setPortCount(part, unit.id, text);
      const removed = portsRemovedBy(part, unit.id, Number(text));
      const cables = plan
        ? cablesOnPorts(
            plan,
            part.id,
            removed.map((p) => p.id),
          )
        : [];
      if (draft) {
        onChange(next);
        setText(null);
        setError("");
        return;
      }
      if (cables.length) {
        const names = removed
          .filter((p) => stateOf(p.id)?.cableIds.length)
          .map((p) => p.name)
          .join(", ");
        if (!mutate)
          throw new Error(
            `${names} ${cables.length === 1 ? "is" : "are"} connected: disconnect first.`,
          );
        if (
          !await askConfirm(
            `${unit.name || "This radio unit"} ${names} ${cables.length === 1 ? "is" : "are"} connected. Remove ${cables.length === 1 ? "that port" : "those ports"} and delete ${cables.length === 1 ? "its cable" : `their ${cables.length} cables`}?`,
          )
        ) {
          setText(null);
          return;
        }
        const count = text;
        mutate((p) => {
          const cur = p.sources.find((x) => x.id === part.id);
          if (!cur) return p;
          const cleared = withoutCables(p, cables);
          return {
            ...cleared,
            sources: cleared.sources.map((x) =>
              x.id === part.id ? setPortCount(cur, unit.id, count) : x,
            ),
          };
        });
      } else onChange(next);
      setText(null);
      setError("");
    } catch (err) {
      setError(err.message);
    }
  };
  const setPort = (portId, fields) =>
    onChange(patchRadioUnitPort(part, unit.id, portId, fields));
  return (
    <div className="grid gap-1.5">
      <label className={fieldLabel}>
        RF output ports
        <Input
          type="number"
          min={1}
          max={64}
          step={1}
          value={text ?? unit.ports.length}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            }
            if (e.key === "Escape") setText(null);
          }}
        />
      </label>
      {error && <small className="text-ui-xs text-error-strong">{error}</small>}
      <ul
        className="m-0 grid list-none gap-1 p-0"
        aria-label={`Ports of ${unit.name || "radio unit"}`}
      >
        {unit.ports.map((port) => {
          const state = stateOf(port.id);
          const off = port.enabled === false;
          const open = details === port.id;
          return (
            <li
              key={port.id}
              className="grid gap-1 rounded-control border border-border-soft p-1.5"
            >
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] items-center gap-1.5">
                <Input
                  aria-label="Port name"
                  value={port.name}
                  onChange={(e) => setPort(port.id, { name: e.target.value })}
                />
                <Select
                  aria-label="Port connector"
                  value={port.connector || ""}
                  onChange={(e) =>
                    setPort(port.id, { connector: e.target.value })
                  }
                >
                  <option value="">
                    {unit.connector
                      ? `Unit: ${unit.connector}`
                      : "Connector not set"}
                  </option>
                  {[
                    ...new Set([
                      ...RU_CONNECTORS,
                      ...(port.connector ? [port.connector] : []),
                    ]),
                  ].map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
                <label className="flex items-center gap-1 text-ui-sm text-text">
                  <Checkbox
                    checked={!off}
                    onChange={(e) =>
                      setPort(port.id, { enabled: e.target.checked })
                    }
                  />
                  On
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-ui-sm">
                {state?.connected ? (
                  <span className="text-text-secondary">
                    To {state.connected.componentName}
                    {state.connected.portName
                      ? ` ${state.connected.portName}`
                      : ""}
                  </span>
                ) : (
                  <Badge variant={off ? "warning" : "success"}>
                    {off ? "Disabled" : "Unused"}
                  </Badge>
                )}
                {state?.connected && off && (
                  <Badge variant="warning">
                    Disabled: cable kept, no new connections
                  </Badge>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={open}
                  onClick={() => setDetails(open ? null : port.id)}
                >
                  {open ? "Less" : "Details"}
                </Button>
              </div>
              {open && (
                <div className="grid grid-cols-3 gap-1.5">
                  <label className={fieldLabel}>
                    Max power (W)
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      value={port.maxPowerW ?? ""}
                      onChange={(e) =>
                        setPort(port.id, { maxPowerW: e.target.value })
                      }
                    />
                  </label>
                  <label className={fieldLabel}>
                    From (MHz)
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      value={port.fromMHz ?? ""}
                      placeholder={state?.fromMHz ?? "Band"}
                      onChange={(e) =>
                        setPort(port.id, { fromMHz: e.target.value })
                      }
                    />
                  </label>
                  <label className={fieldLabel}>
                    To (MHz)
                    <Input
                      type="number"
                      min={0}
                      step="any"
                      value={port.toMHz ?? ""}
                      placeholder={state?.toMHz ?? "Band"}
                      onChange={(e) =>
                        setPort(port.id, { toMHz: e.target.value })
                      }
                    />
                  </label>
                  <label className={`${fieldLabel} col-span-3`}>
                    Description
                    <Input
                      value={port.description || ""}
                      onChange={(e) =>
                        setPort(port.id, { description: e.target.value })
                      }
                    />
                  </label>
                  {radioUnitPortIssues(port).map((i) => (
                    <small
                      key={i.field}
                      className="col-span-3 text-ui-xs text-error-strong"
                    >
                      {i.text}.
                    </small>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function UnitBody({
  plan,
  unit,
  part,
  onChange,
  saved,
  sectors,
  carriers,
  issues,
  onAddSector,
}) {
  const set = (fields) => onChange(patchRadioUnit(part, unit.id, fields));
  const bad = (field) =>
    issues.some((i) => i.field === field && i.level === "error");
  const picker = (kind, label, field, extra = {}) => (
    <OptionPicker
      label={label}
      kind={kind}
      value={unit[field]}
      choices={optionChoices(kind, saved, unit[field], extra.context)}
      onChange={(v) => set({ [field]: v })}
      invalid={bad(field)}
      {...extra}
    />
  );
  const power = radioUnitPower(unit);
  const info = bandInfo(unit.technology, unit.band);
  // what the unit sends, in one line; the carrier details open only when something needs fixing
  const linked = assignmentsOf(unit).filter((a) => a.enabled !== false);
  const sent = linked
    .map((a) => carriers.find((c) => c.id === a.carrierId))
    .filter(Boolean)
    .map((c) => carrierLabel(c));
  const carrierErrors = plan
    ? linked.reduce(
        (n, a) =>
          n +
          assignmentIssues(plan, unit, a, { carriers, sectors }).filter(
            (i) => i.level === "error",
          ).length,
        0,
      )
    : 0;
  return (
    <div className="@container grid w-full min-w-0 gap-2 p-2 pt-1">
      <fieldset className={`${groupStyle} min-w-0 grid-cols-1 [&>*]:min-w-0 @md:grid-cols-2`}>
        <legend className="flex items-center px-1 text-ui-sm font-bold text-text">
          Basic configuration
          <InfoPopover
            title="Basic RF configuration"
            description="Set the operator, radio technology, band and channel parameters. Built-in band rules fill compatible frequency and duplex values; exact overrides are available in Advanced RF settings."
          />
        </legend>
        <Field
          label="Radio unit name"
          value={unit.name}
          onChange={(v) => set({ name: v })}
          placeholder="RU1"
        />
        {picker("operator", "Operator", "operator")}
        {picker("technology", "Technology", "technology", {
          labelOf: technologyLabel,
        })}
        {picker("band", "Band", "band", {
          context: { technology: unit.technology },
          labelOf: (b) =>
            bandInfo(unit.technology, b)
              ? `${bandInfo(unit.technology, b).name} MHz (${b})`
              : b,
        })}
        {picker("bandwidth", "Channel bandwidth (MHz)", "bandwidthMHz", {
          numeric: true,
          labelOf: (f) => `${f} MHz`,
          context: { technology: unit.technology, band: unit.band },
        })}
        <Field
          label="Downlink frequency (MHz)"
          type="number"
          allowEmpty
          value={unit.freqMHz}
          onChange={(v) => set({ freqMHz: v })}
          description="Band selection supplies a valid default; override only for a specific channel."
        />
        {info && (
          <small className="text-ui-xs text-text-secondary @md:col-span-2">
            Band {unit.band}: {info.dl[0]}–{info.dl[1]} MHz downlink ·{" "}
            {info.duplex}
          </small>
        )}
        <div className="grid min-w-0 grid-cols-1 items-end gap-2 @lg:col-span-2 @lg:grid-cols-3">
          <Field
            label={`Output power (${unit.power.unit})`}
            type="number"
            allowEmpty
            value={unit.power.value}
            onChange={(v) => set({ power: { ...unit.power, value: v } })}
            description="Output power is reported on the selected total, per-carrier or per-port basis."
          />
          <Field
            label="Power unit"
            value={unit.power.unit}
            options={POWER_UNITS}
            onChange={(v) => set({ power: convertPower(unit.power, v) })}
          />
          <Field
            label="Power basis"
            value={unit.power.basis}
            options={Object.keys(POWER_BASES)}
            optionLabels={POWER_BASES}
            onChange={(v) => set({ power: { ...unit.power, basis: v } })}
          />
          {Number.isFinite(power.dbm) && (
            <small className="col-span-full text-ui-xs text-text-secondary">
              {fmt(power.dbm, 2)} dBm ·{" "}
              {fmt(power.watts, power.watts < 1 ? 4 : 2)} W per{" "}
              {POWER_BASES[power.basis].toLowerCase()}
            </small>
          )}
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-2 @md:col-span-2 @md:grid-cols-2">
          <span className="text-ui-sm text-text-secondary">
            {unit.ports.length} RF output port
            {unit.ports.length === 1 ? "" : "s"}
          </span>
          <span className="text-ui-sm text-text-secondary">
            Default connector: {unit.connector || "not set"}
          </span>
        </div>
        <div className="min-w-0 @md:col-span-2">
          {picker("connector", "Default connector type", "connector")}
        </div>
      </fieldset>
      <details className={`${groupStyle} group relative w-full min-w-0`}>
        <summary className="flex cursor-pointer items-center pr-8 text-ui-sm font-bold text-text">
          <span className="mr-auto">Equipment details</span><AppIcon name="chevronDown" size={15} className="text-muted transition-transform group-open:rotate-180" />
        </summary>
        <InfoPopover className="absolute right-3 top-2 z-10" title="Equipment details" description="Optional manufacturer and asset details for this radio unit." />
        <div className="grid min-w-0 gap-2 @md:grid-cols-2">
          <Field
            label="Equipment ID"
            value={unit.equipmentId}
            onChange={(v) => set({ equipmentId: v })}
          />
          {picker("manufacturer", "Manufacturer", "manufacturer")}
          {picker("model", "Model", "model")}
          <Field
            label="Description"
            value={unit.description}
            onChange={(v) => set({ description: v })}
          />
          <label className={fieldLabel}>
            Installation notes
            <Textarea
              rows={2}
              value={unit.installNotes || ""}
              onChange={(e) => set({ installNotes: e.target.value })}
            />
          </label>
        </div>
      </details>
      <details className={`${groupStyle} group relative w-full min-w-0`}>
        <summary className="flex cursor-pointer items-center pr-8 text-ui-sm font-bold text-text">
          <span className="mr-auto">Advanced RF settings</span><AppIcon name="chevronDown" size={15} className="text-muted transition-transform group-open:rotate-180" />
        </summary>
        <InfoPopover className="absolute right-3 top-2 z-10" title="Advanced RF settings" description="Exact frequency, duplex, MIMO, sector, carrier assignment and individual RF port settings." />
        <div className="grid min-w-0 gap-2 @md:grid-cols-2">
          <div className="grid min-w-0 gap-2">
            {picker("frequency", "Downlink frequency (MHz)", "freqMHz", {
              numeric: true,
              labelOf: (f) => `${f} MHz`,
              context: { technology: unit.technology, band: unit.band },
            })}
            {picker("frequency", "Uplink frequency (MHz)", "ulFreqMHz", {
              numeric: true,
              labelOf: (f) => `${f} MHz`,
            })}
            <Field
              label="Duplex mode"
              value={unit.duplex}
              options={["", ...DUPLEX_MODES]}
              optionLabels={{
                "": info
                  ? `Not set (band ${unit.band} is ${info.duplex})`
                  : "Not set",
              }}
              onChange={(v) => set({ duplex: v })}
            />
            {picker("mimo", "MIMO", "mimo")}
            <Field
              label="Sector"
              value={unit.sectorId}
              options={[
                "",
                ...sectors.map((s) => s.id),
                ...(unit.sectorId &&
                !sectors.some((s) => s.id === unit.sectorId)
                  ? [unit.sectorId]
                  : []),
              ]}
              optionLabels={{
                "": "Not assigned",
                ...Object.fromEntries(
                  sectors.map((s) => [s.id, s.name || s.id]),
                ),
                ...(unit.sectorId &&
                !sectors.some((s) => s.id === unit.sectorId)
                  ? { [unit.sectorId]: `${unit.sectorId} (deleted)` }
                  : {}),
              }}
              onChange={(v) => set({ sectorId: v })}
            />
            {onAddSector && <Button size="sm" className="w-fit" onClick={onAddSector}>
              + Add sector
            </Button>}
            <div className="@md:col-span-2">
              <PortsField
                plan={plan}
                unit={unit}
                part={part}
                onChange={onChange}
                draft
              />
            </div>
          </div>
          <details
            className="grid min-w-0 gap-2 rounded-control border border-border-soft p-2"
            open={carrierErrors > 0 || undefined}
          >
            <summary className="cursor-pointer text-ui-sm font-semibold text-text">
              Carrier assignments and power{" "}
              <span
                className={
                  carrierErrors ? "text-error-strong" : "text-text-secondary"
                }
              >
                {carrierErrors
                  ? `· ${carrierErrors} errors`
                  : sent.length
                    ? `· automatic: ${sent.join(", ")}`
                    : "· no carrier assignments"}
              </span>
            </summary>
            <RadioUnitCarriers
              plan={plan}
              part={part}
              unit={unit}
              carriers={carriers}
              sectors={sectors}
              onChange={onChange}
            />
          </details>
        </div>
      </details>
    </div>
  );
}

export default function RadioUnitsEditor({
  plan,
  part,
  onChange,
  mutate,
  onOpen,
}) {
  const saved = useRadioUnitOptions();
  const units = radioUnitsOf(part).map(normalizeRadioUnit);
  const sectors = plan ? cellularOf(plan).sectors : [];
  const carriers = plan ? cellularOf(plan).carriers : [];
  const duplicateIds = plan ? duplicateEquipmentIds(plan) : new Set();
  const duplicate = (unitId) => {
    const id = newId();
    onChange(duplicateRadioUnit(part, unitId, id));
  };
  // a unit whose ports carry cables is deleted with them only when the user says so
  const remove = async (unit) => {
    const cables = plan ? cablesOfRadioUnit(plan, part.id, unit.id) : [];
    if (!cables.length) {
      if (await askConfirm(`Delete radio unit ${unit.name || ""}?`, { title: "Delete radio unit", confirmLabel: "Delete", danger: true }))
        onChange(removeRadioUnit(part, unit.id));
      return;
    }
    if (!mutate) {
      showAlert(
        `${unit.name || "This radio unit"} has ${cables.length} connected cable(s). Disconnect them first.`,
      );
      return;
    }
    const connections = componentPorts(plan, part.id)
      .filter((port) => port.radioUnitId === unit.id && port.cableIds.length)
      .map(
        (port) =>
          `${port.name} → ${port.connected?.componentName || "connected equipment"}${port.connected?.portName ? ` ${port.connected.portName}` : ""}`,
      );
    if (
      !await askConfirm(
        `Delete radio unit ${unit.name || ""} and these connected cables: ${connections.join("; ")}?`,
      )
    )
      return;
    const ids = cables.map((c) => c.id);
    mutate((p) => {
      const cleared = withoutCables(p, ids);
      return {
        ...cleared,
        sources: cleared.sources.map((x) =>
          x.id === part.id ? removeRadioUnit(x, unit.id) : x,
        ),
      };
    });
  };

  return (
    <section className="grid gap-2 py-1" aria-label="Radio units">
      <div className="flex flex-wrap items-center justify-between gap-2 text-text">
        <div className="flex items-center gap-1">
          <strong className="text-ui-base">Radio units ({units.length})</strong>
          <InfoPopover
            title="Radio units"
            description="Each radio unit carries its own band, power basis, carrier assignments and physical RF output ports. These values feed cable link budgets and cellular predictions."
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="primary"
            onClick={() => onOpen({ kind: "new" })}
          >
            + Add Radio Unit
          </Button>
        </div>
      </div>
      {!units.length && (
        <EmptyState
          title="No radio units yet"
          description="Add a unit for each operator band connected to this BTS."
        />
      )}
      {units.map((unit, index) => {
        const issues = radioUnitIssues(unit, { sectors, duplicateIds });
        const errors = issues.filter((x) => x.level === "error").length;
        const incomplete = issues.some((x) => x.level === "missing");
        const warnings = issues.filter((x) => x.level === "warning").length;
        const power = radioUnitPower(unit);
        const ports = plan
          ? componentPorts(plan, part.id).filter(
              (p) => p.radioUnitId === unit.id,
            )
          : [];
        const technology =
          technologyLabel(unit.technology) ||
          unit.technology ||
          "Technology not set";
        const band =
          [unit.band, bandInfo(unit.technology, unit.band)?.name]
            .filter(Boolean)
            .join(" · ") || "Band not set";
        const status = errors
          ? `${errors} error${errors === 1 ? "" : "s"}`
          : incomplete
            ? "Incomplete"
            : warnings
              ? "Check configuration"
              : "Valid";
        const closeMenu = (event) => {
          const menu = event.currentTarget.closest("details");
          if (menu) menu.open = false;
        };
        return (
          <article
            key={unit.id}
            className={`grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-control border border-border-soft px-3 py-2 ${unit.enabled ? "bg-panel" : "bg-disabled"}`}
          >
            <button
              type="button"
              onClick={() => onOpen({ kind: "edit", unitId: unit.id })}
              title="Open the radio unit settings"
              className="grid min-w-0 cursor-pointer gap-1 rounded-control border-0 bg-transparent p-0 text-left shadow-none hover:bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                <strong className="truncate text-ui-base text-text">
                  {unit.name || `RU${index + 1}`}
                </strong>
                <span className="text-ui-sm text-text-secondary">
                  {unit.operator || "Operator not set"}
                </span>
                <Badge variant={unit.enabled ? "success" : "neutral"}>
                  {unit.enabled ? "Enabled" : "Disabled"}
                </Badge>
                {errors ? (
                  <Badge variant="error">Validation error</Badge>
                ) : incomplete || warnings ? (
                  <Badge variant="warning">
                    {incomplete ? "Incomplete" : "Review"}
                  </Badge>
                ) : (
                  <Badge variant="success">Valid</Badge>
                )}
              </span>
              <span className="truncate text-ui-sm text-text-secondary">
                {technology} · {band} · {unit.freqMHz || "—"} MHz ·{" "}
                {unit.bandwidthMHz || "—"} MHz
              </span>
              <span className="text-ui-sm text-text-secondary">
                {Number.isFinite(power.dbm)
                  ? `${fmt(power.dbm, 0)} dBm/${unit.power.basis === "port" ? "port" : unit.power.basis === "carrier" ? "carrier" : "RU"}`
                  : "Power not set"}{" "}
                · {unit.ports.length} RF port
                {unit.ports.length === 1 ? "" : "s"} ·{" "}
                {ports.filter((p) => p.cableIds.length).length} connected
              </span>
            </button>
            <div className="flex items-start gap-0.5">
              <button
                type="button"
                onClick={() => onOpen({ kind: "edit", unitId: unit.id })}
                className="flex size-8 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-text hover:bg-app focus-visible:outline-2 focus-visible:outline-focus"
                aria-label={`Settings for ${unit.name || "radio unit"}`}
                title="Radio unit settings"
                data-radio-unit-settings
              >
                <AppIcon name="settings" size={17} />
              </button>
              <details className="relative" onBlur={(event) => {
                // close the menu when focus leaves it
                if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
              }}>
                <summary
                  className="flex size-8 cursor-pointer list-none items-center justify-center rounded-control text-text hover:bg-app focus-visible:outline-2 focus-visible:outline-focus"
                  aria-label={`Actions for ${unit.name || "radio unit"}`}
                  title="Radio unit actions"
                >
                  <AppIcon name="more" size={18} />
                </summary>
                <div className="absolute right-0 z-20 mt-1 grid min-w-40 gap-0.5 rounded-control border border-border bg-panel p-1 shadow-dialog">
                  <button
                    className="rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui-sm hover:bg-app"
                    onClick={(event) => {
                      closeMenu(event);
                      onOpen({ kind: "edit", unitId: unit.id });
                    }}
                  >
                    Edit
                  </button>
                  <button
                    className="rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui-sm hover:bg-app"
                    onClick={(event) => {
                      closeMenu(event);
                      duplicate(unit.id);
                    }}
                  >
                    Duplicate
                  </button>
                  <button
                    className="rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui-sm hover:bg-app"
                    onClick={(event) => {
                      closeMenu(event);
                      onChange(
                        setRadioUnitEnabled(part, unit.id, !unit.enabled),
                      );
                    }}
                  >
                    {unit.enabled ? "Disable" : "Enable"}
                  </button>
                  <button
                    disabled={index === 0}
                    className="rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui-sm hover:bg-app disabled:opacity-40"
                    onClick={(event) => {
                      closeMenu(event);
                      onChange(moveRadioUnit(part, unit.id, -1));
                    }}
                  >
                    Move up
                  </button>
                  <button
                    disabled={index === units.length - 1}
                    className="rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui-sm hover:bg-app disabled:opacity-40"
                    onClick={(event) => {
                      closeMenu(event);
                      onChange(moveRadioUnit(part, unit.id, 1));
                    }}
                  >
                    Move down
                  </button>
                  <button
                    className="rounded-control border-0 bg-transparent px-2 py-1.5 text-left text-ui-sm text-error-strong hover:bg-error-soft"
                    onClick={(event) => {
                      closeMenu(event);
                      remove(unit);
                    }}
                  >
                    Delete
                  </button>
                </div>
              </details>
            </div>
          </article>
        );
      })}
    </section>
  );
}

export function RadioUnitConfigPage({
  plan,
  part,
  unitId,
  isNew,
  onAddSector,
  onChange,
  onBack,
  onCancel,
  onSave,
}) {
  const saved = useRadioUnitOptions();
  const unit = normalizeRadioUnit(
    radioUnitsOf(part).find((u) => u.id === unitId),
  );
  const sectors = plan ? cellularOf(plan).sectors : [];
  const carriers = plan ? cellularOf(plan).carriers : [];
  const issues = radioUnitIssues(unit, {
    sectors,
    duplicateIds: duplicateEquipmentIds(plan),
  });
  const update = (next) => onChange(next);
  return (
    <div className="grid w-full min-w-0 gap-2">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b border-border-soft bg-panel px-1 py-2">
        <IconButton label="Back to BTS" onClick={onBack}>
          <AppIcon name="arrowLeft" size={16} />
        </IconButton>
        <div className="min-w-0">
          <div className="truncate text-ui-xs text-text-secondary">
            {part.name || "BTS"}
          </div>
          <h3
            data-page-focus
            tabIndex={-1}
            className="m-0 text-ui-base font-bold"
          >
            {isNew ? "Add Radio Unit" : `Edit ${unit.name || "Radio Unit"}`}
          </h3>
        </div>
      </header>
      <div className="grid w-full min-w-0 content-start gap-2 p-1">
        <UnitBody
          plan={plan}
          unit={unit}
          part={part}
          onChange={update}
          saved={saved}
          sectors={sectors}
          carriers={carriers}
          issues={issues}
          onAddSector={onAddSector}
        />
        <div className="w-full min-w-0">
          <Issues issues={issues} />
        </div>
      </div>
      <footer className="sticky bottom-0 z-10 flex justify-end gap-2 border-t border-border-soft bg-panel px-1 py-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={onSave}>
          {isNew ? "Add Radio Unit" : "Save Changes"}
        </Button>
      </footer>
    </div>
  );
}
