// Compact BTS summary with a shared dialog for equipment and radio-unit settings.
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import {
  Badge,
  Button,
  Card,
  Dialog,
  Input,
  Textarea,
} from "../ui/Controls.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import OptionPicker from "./OptionPicker.jsx";
import RadioUnitsEditor, { RadioUnitConfigPage } from "./RadioUnitsEditor.jsx";
import SlidingDialogPages from "./SlidingDialogPages.jsx";
import { linkRadioUnitCarriers } from "../../infra/cellular/radioUnitCarrierLink.js";
import {
  cablesOnPorts,
  cablesOfRadioUnit,
  componentPorts,
  withoutCables,
} from "../../infra/cellular/physicalPorts.js";
import { allocateRadioUnitPower } from "../../infra/cellular/carrierMapping.js";
import { useRadioUnitOptions } from "../../services/radioUnitOptions.js";
import {
  addRadioUnit,
  normalizeRadioUnit,
  wattsToDbm,
} from "../../infra/cellular/radioUnits.js";
import {
  BTS_STATUSES,
  btsIssues,
  btsOf,
  duplicateEquipmentIds,
  optionChoices,
  patchBts,
  radioUnitsOf,
} from "../../infra/cellular/radioUnits.js";

const newId = () =>
  globalThis.crypto?.randomUUID?.() ||
  `ru-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const formatPower = (watts) =>
  Number.isFinite(watts) && watts > 0
    ? `${wattsToDbm(watts).toFixed(1)} dBm (${watts.toFixed(watts < 1 ? 3 : 1)} W)`
    : "—";

export default function BtsConfigPanel({
  plan,
  part,
  onChange: replacePart,
  mutate,
  settingsContent = null,
}) {
  // every change of the BTS or radio unit links matching carrier data automatically: one step, one undo
  const onChange = (next) =>
    mutate
      ? mutate((p) => {
          const current = p.sources.find((source) => source.id === next.id);
          const changedUnits =
            JSON.stringify(current?.radioUnits || []) !==
            JSON.stringify(next.radioUnits || []);
          const updated = {
            ...p,
            sources: p.sources.map((source) =>
              source.id === next.id ? next : source,
            ),
          };
          return changedUnits ? linkRadioUnitCarriers(updated) : updated;
        })
      : replacePart(next);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState("overview");
  const [pageBusy, setPageBusy] = useState(false);
  const [ruDraft, setRuDraft] = useState(null);
  const [ruBase, setRuBase] = useState(null);
  const [ruId, setRuId] = useState(null);
  const [ruIsNew, setRuIsNew] = useState(false);
  const [btsForm, setBtsForm] = useState(null);
  const saved = useRadioUnitOptions();
  const bts = btsOf(part);
  const units = radioUnitsOf(part);
  const displayBts = btsForm?.bts || bts;
  const displayName = btsForm?.name ?? part.name ?? "";
  const set = (fields) =>
    setBtsForm((current) => ({
      ...(current || { name: part.name || "", bts }),
      bts: { ...(current?.bts || bts), ...fields },
    }));
  const setSize = (field, v) =>
    set({ dimensions: { ...displayBts.dimensions, [field]: v } });
  const btsDraftPart = btsForm
    ? patchBts({ ...part, name: displayName }, displayBts)
    : part;
  const issues = btsIssues(btsDraftPart, {
    duplicateIds: duplicateEquipmentIds(plan),
  });
  const pageRequest = (next) => {
    if (pageBusy) return;
    setPage(next);
  };
  const openRadioUnit = ({ kind, unitId }) => {
    if (pageBusy) return;
    const baseline = structuredClone(part);
    const id = kind === "new" ? newId() : unitId;
    const draftPart = kind === "new" ? addRadioUnit(baseline, id) : baseline;
    const draft =
      kind === "new"
        ? {
            ...draftPart,
            radioUnits: radioUnitsOf(draftPart).map(normalizeRadioUnit),
          }
        : draftPart;
    setRuBase(baseline);
    setRuDraft(draft);
    setRuId(id);
    setRuIsNew(kind === "new");
    pageRequest("radio");
  };
  const dirty = Boolean(
    ruDraft && ruBase && JSON.stringify(ruDraft) !== JSON.stringify(ruBase),
  );
  const btsDirty = Boolean(
    btsForm &&
    (btsForm.name !== (part.name || "") ||
      JSON.stringify(btsForm.bts) !== JSON.stringify(btsOf(part))),
  );
  const discardRadioUnit = () => {
    if (dirty && !window.confirm("Discard unsaved radio unit changes?")) return;
    pageRequest("overview");
  };
  const closeDialog = () => {
    if (dirty && btsDirty) {
      if (!window.confirm("Discard unsaved radio unit and BTS detail changes?"))
        return;
    } else if (dirty) {
      if (
        !window.confirm(
          "Discard unsaved radio unit changes and close BTS settings?",
        )
      )
        return;
    } else if (btsDirty) {
      if (!window.confirm("Discard unsaved BTS details and close settings?"))
        return;
    }
    setOpen(false);
    setPage("overview");
    setRuDraft(null);
    setRuBase(null);
    setRuId(null);
    setBtsForm(null);
  };
  const saveBtsAndClose = () => {
    if (btsDirty)
      onChange({ ...patchBts(part, displayBts), name: displayName });
    setOpen(false);
    setPage("overview");
    setRuDraft(null);
    setRuBase(null);
    setRuId(null);
    setBtsForm(null);
  };
  const saveRadioUnit = () => {
    if (!ruDraft) return;
    if (!dirty) {
      pageRequest("overview");
      return;
    }
    const oldUnit = radioUnitsOf(part).find((unit) => unit.id === ruId);
    const nextUnit = radioUnitsOf(ruDraft).find((unit) => unit.id === ruId);
    const kept = new Set((nextUnit?.ports || []).map((port) => port.id));
    const removed = (oldUnit?.ports || []).filter((port) => !kept.has(port.id));
    const affected = cablesOnPorts(
      plan,
      part.id,
      removed.map((port) => port.id),
    );
    if (affected.length) {
      const ports = removed
        .filter((port) => affected.some((cable) => cable.port === port.id))
        .map((port) => port.name || port.id);
      const connectionDetails = componentPorts(plan, part.id)
        .filter(
          (port) =>
            removed.some((gone) => gone.id === port.id) && port.cableIds.length,
        )
        .map(
          (port) =>
            `${port.name} → ${port.connected?.componentName || "connected equipment"}${port.connected?.portName ? ` ${port.connected.portName}` : ""}`,
        );
      if (
        !window.confirm(
          `Removing ports ${ports.join(", ")} affects ${affected.length} connected cable${affected.length === 1 ? "" : "s"}: ${connectionDetails.join("; ")}. Remove those cables and save the radio unit?`,
        )
      )
        return;
    }
    if (mutate) {
      const cableIds = affected.map((cable) => cable.id);
      mutate((p) => {
        const cleaned = cableIds.length ? withoutCables(p, cableIds) : p;
        return linkRadioUnitCarriers({
          ...cleaned,
          sources: cleaned.sources.map((source) =>
            source.id === part.id ? ruDraft : source,
          ),
        });
      });
    } else onChange(ruDraft);
    pageRequest("overview");
  };
  const transitionChanged = (busy) => {
    setPageBusy(busy);
    if (!busy && page === "overview") {
      setRuDraft(null);
      setRuBase(null);
      setRuId(null);
    }
  };
  const renderPage = (key) =>
    key === "radio" && ruDraft && ruId ? (
      <RadioUnitConfigPage
        plan={plan}
        part={ruDraft}
        unitId={ruId}
        isNew={ruIsNew}
        onChange={setRuDraft}
        onBack={discardRadioUnit}
        onCancel={discardRadioUnit}
        onSave={saveRadioUnit}
      />
    ) : (
      <div className="grid gap-3 pb-2">
        {(!units.length ||
          componentPorts(plan, part).some(
            (p) => !p.radioUnitId && p.direction !== "in" && p.cableIds.length,
          )) &&
          settingsContent}
        <div className="grid gap-2 rounded-card border border-border-soft bg-panel p-3">
          <div className="flex items-center gap-1 text-ui-sm font-bold text-text">
            <h3
              data-page-focus
              tabIndex={-1}
              className="m-0 text-ui-sm font-bold"
            >
              BTS configuration
            </h3>
            <InfoPopover
              title="BTS configuration"
              description="Basic equipment identity and operational details. The installation floor is inherited from the placed BTS."
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field
              label="BTS name"
              value={displayName}
              onChange={(v) =>
                setBtsForm((current) => ({
                  ...(current || { bts }),
                  name: v,
                }))
              }
            />
            <OptionPicker
              label="Manufacturer"
              kind="manufacturer"
              value={displayBts.manufacturer}
              choices={optionChoices(
                "manufacturer",
                saved,
                displayBts.manufacturer,
              )}
              onChange={(v) => set({ manufacturer: v })}
            />
            <OptionPicker
              label="Model"
              kind="model"
              value={displayBts.model}
              choices={optionChoices("model", saved, displayBts.model)}
              onChange={(v) => set({ model: v })}
            />
            <Field
              label="Installation location"
              value={displayBts.location}
              onChange={(v) => set({ location: v })}
              placeholder="e.g. Terrace equipment room"
            />
            <label className="grid gap-1 text-ui-sm font-semibold text-text-secondary">
              Installation floor
              <Input
                readOnly
                aria-readonly="true"
                value={
                  plan.floors?.find((floor) => floor.id === part.floorId)
                    ?.name ||
                  part.floorId ||
                  "Not set"
                }
              />
            </label>
            <Field
              label="Operational status"
              value={displayBts.status}
              options={[
                "",
                ...BTS_STATUSES,
                ...(displayBts.status &&
                !BTS_STATUSES.includes(displayBts.status)
                  ? [displayBts.status]
                  : []),
              ]}
              optionLabels={{ "": "Not set" }}
              onChange={(v) => set({ status: v })}
            />
          </div>
          {issues.map((issue) => (
            <p
              key={issue.field}
              className="m-0 rounded-control border border-warning/30 bg-warning-soft p-2 text-ui-sm text-warning-strong"
            >
              {issue.text}
            </p>
          ))}
        </div>
        <details className="rounded-card border border-border-soft bg-panel p-3">
          <summary className="flex cursor-pointer items-center gap-1 text-ui-sm font-semibold text-text">
            Additional Equipment Details
            <InfoPopover
              title="Additional equipment details"
              description="Optional asset identifiers, physical dimensions, descriptions and installation notes."
            />
          </summary>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            <Field
              label="Equipment ID"
              value={displayBts.equipmentId}
              onChange={(v) => set({ equipmentId: v })}
            />
            <Field
              label="Description"
              value={displayBts.description}
              onChange={(v) => set({ description: v })}
            />
            <Field
              label="Width (mm)"
              type="number"
              allowEmpty
              value={displayBts.dimensions.widthMm}
              onChange={(v) => setSize("widthMm", v)}
            />
            <Field
              label="Height (mm)"
              type="number"
              allowEmpty
              value={displayBts.dimensions.heightMm}
              onChange={(v) => setSize("heightMm", v)}
            />
            <Field
              label="Depth (mm)"
              type="number"
              allowEmpty
              value={displayBts.dimensions.depthMm}
              onChange={(v) => setSize("depthMm", v)}
            />
            <label className="grid gap-1 text-ui-sm font-semibold text-text-secondary">
              Installation notes
              <Textarea
                rows={2}
                value={displayBts.notes || ""}
                onChange={(e) => set({ notes: e.target.value })}
              />
            </label>
          </div>
        </details>
        <div className="grid gap-2 rounded-card border border-border-soft bg-panel p-3">
          <div className="flex items-center gap-1 text-ui-sm font-bold text-text">
            BTS summary
            <InfoPopover
              title="BTS summary"
              description="Ports are counted from the saved physical connections. Power totals include allocations the RF engineering model can evaluate."
            />
          </div>
          {(() => {
            const allPorts = componentPorts(plan, part).filter(
              (port) => port.direction !== "in",
            );
            const validAllocations = units
              .map((unit) => allocateRadioUnitPower(normalizeRadioUnit(unit)))
              .filter(
                (allocation) =>
                  allocation.pairs.some(
                    (pair) =>
                      pair.status === "ok" &&
                      Number.isFinite(pair.allocatedDbm),
                  ) &&
                  !allocation.issues.some((issue) => issue.level === "error"),
              );
            const totalAllocatedW = validAllocations.reduce(
              (sum, allocation) => sum + allocation.totalAllocatedW,
              0,
            );
            const operators = new Set(
              units.map((unit) => unit.operator).filter(Boolean),
            );
            return (
              <div className="grid grid-cols-2 gap-2 text-ui-sm sm:grid-cols-3">
                <span>{units.length} radio units</span>
                <span>{operators.size} operators</span>
                <span>{allPorts.length} RF output ports</span>
                <span>
                  {allPorts.filter((port) => port.cableIds.length).length}{" "}
                  connected
                </span>
                <span>
                  {allPorts.filter((port) => !port.cableIds.length).length}{" "}
                  available
                </span>
                <span>Evaluated RF power: {formatPower(totalAllocatedW)}</span>
              </div>
            );
          })()}
        </div>
        <RadioUnitsEditor
          plan={plan}
          part={part}
          onChange={onChange}
          mutate={mutate}
          onOpen={openRadioUnit}
        />
      </div>
    );

  return (
    <div className="grid gap-2">
      <Card className="flex items-center justify-between gap-2 bg-app p-2">
        <div className="grid min-w-0 gap-0.5 text-ui-sm text-text">
          <strong className="truncate">{part.name || "BTS"}</strong>
          <span className="truncate text-muted">
            {[
              bts.model || bts.manufacturer,
              bts.location,
              `${units.length} radio unit${units.length === 1 ? "" : "s"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
          {bts.status && (
            <Badge variant="success" className="w-fit">
              {bts.status}
            </Badge>
          )}
        </div>
        <Button
          size="sm"
          onClick={() => {
            setBtsForm({ name: part.name || "", bts });
            setPage("overview");
            setOpen(true);
          }}
        >
          Settings
        </Button>
      </Card>

      <Dialog
        open={open}
        onClose={closeDialog}
        onRequestClose={closeDialog}
        title={`${part.name || "BTS"} settings`}
        description={
          page === "overview"
            ? "Equipment details and radio units for this BTS."
            : undefined
        }
        footer={
          page === "overview" ? (
            <Button variant="primary" onClick={saveBtsAndClose}>
              Save and Done
            </Button>
          ) : null
        }
      >
        <SlidingDialogPages
          page={page}
          direction={page === "radio" ? "forward" : "backward"}
          renderPage={renderPage}
          onTransitionChange={transitionChanged}
        />
      </Dialog>
    </div>
  );
}
