import { askConfirm } from "../ui/confirmDialog.jsx";
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import { Button, Dialog } from "../ui/Controls.jsx";
import SlidingDialogPages from "./SlidingDialogPages.jsx";
import { newDasPart } from "../../infra/cellular/das.js";
import {
  channelConnections, configureRiserChannels, floorsByElevation, MAX_RISER_CHANNELS,
  primaryChannel, resizeChannels, RISER_CHANNEL_PRESETS, riserChannels, savePhysicalShaft, shaftEntries,
} from "../../infra/cellular/physicalShafts.js";

const uid = () => crypto.randomUUID();
const statusLabels = { proposed: "Proposed", verified: "Verified", unavailable: "Unavailable" };
const number = (value) => value === "" ? null : Number(value);

export default function ShaftConfigDialog({ plan, floorId, shaft, entry, adopt = false, initialPage = "main", onClose, onSave, onLocate }) {
  const floors = floorsByElevation(plan);
  const standalone = entry && !shaft && !adopt;
  const startFloor = floors.find((floor) => floor.id === floorId) || floors[0];
  const [draft, setDraft] = useState(() => shaft || {
    id: uid(), name: adopt ? entry.name : "", status: "proposed", startFloorId: startFloor?.id, endFloorId: startFloor?.id,
  });
  const [channels, setChannels] = useState(() =>
    entry ? riserChannels(plan, entry) : shaft?.channels || [primaryChannel(draft.id)]);
  const [entries, setEntries] = useState(() =>
    standalone || adopt ? [entry] : shaft ? shaftEntries(plan, shaft.id) : []);
  const [page, setPage] = useState(initialPage);
  const [problem, setProblem] = useState("");
  const [dirty, setDirty] = useState(false);
  const [count, setCount] = useState(String(channels.length));
  const [placement, setPlacement] = useState(shaft ? "selected" : "current");
  const [copyFrom, setCopyFrom] = useState("");
  const originalEntries = standalone || adopt ? [entry] : shaft ? shaftEntries(plan, shaft.id) : [];
  const floorsLabel = Object.fromEntries(floors.map((floor) => [floor.id, floor.name]));
  const first = floors.findIndex((floor) => floor.id === draft.startFloorId);
  const last = floors.findIndex((floor) => floor.id === draft.endFloorId);
  const inRange = first >= 0 && last >= first ? floors.slice(first, last + 1) : [];
  const touch = () => { setDirty(true); setProblem(""); };
  const patch = (fields) => { touch(); setDraft((value) => ({ ...value, ...fields })); };
  const patchEntry = (id, fields) => {
    touch();
    setEntries((value) => value.map((item) => item.id === id ? { ...item, ...fields } : item));
  };
  const setChannelList = (value) => {
    if (!value) { setProblem(`Enter a channel count from 1 to ${MAX_RISER_CHANNELS}.`); return; }
    const removed = channels.filter((channel) => !value.some((next) => next.id === channel.id));
    if (removed.some((channel) => channelConnections(plan, originalEntries, channel).length)) {
      setProblem("Disconnect the affected channels before reducing the channel count.");
      return;
    }
    touch();
    setChannels(value);
    setCount(String(value.length));
  };
  const close = async () => {
    if (!dirty || await askConfirm("Discard unsaved shaft changes?")) onClose();
  };
  const proposed = (floor) => {
    const source = entries.find((item) => item.id === copyFrom && item.positionStatus === "verified");
    return {
      ...newDasPart(plan, "riser", floor.id, source || { x: 0, z: 0 }, uid()),
      name: `${draft.name.trim() || "Shaft"} · ${floor.name}`,
      shaftId: draft.id, logicalRiser: true, positionStatus: "proposed",
      ...(source && { heightM: source.heightM }),
    };
  };
  const addEntries = (list) => {
    touch();
    setEntries([...entries, ...list.filter((floor) => !entries.some((item) => item.floorId === floor.id)).map(proposed)]);
  };
  const save = async () => {
    const requested = Number(count);
    if (!Number.isInteger(requested) || requested < 1 || requested > MAX_RISER_CHANNELS) {
      setProblem(`Enter a channel count from 1 to ${MAX_RISER_CHANNELS}.`);
      return;
    }
    const savedChannels = requested === channels.length ? channels : resizeChannels(channels, requested);
    const savedEntries = entries.length || standalone ? entries : placement === "current" && startFloor ? [proposed(startFloor)] : [];
    const result = standalone ? configureRiserChannels(plan, entry.id, savedChannels)
      : savePhysicalShaft(plan, { ...draft, name: draft.name.trim(),
        permittedCableTypes: (draft.permittedCableTypes || []).filter(Boolean), channels: savedChannels }, savedEntries,
        { adoptEntryId: adopt ? entry.id : undefined });
    if (result.problem) { setProblem(result.problem); return; }
    const moved = originalEntries.some((item) => {
      const next = savedEntries.find((candidate) => candidate.id === item.id);
      return next && [item.x, item.z, item.heightM].some((value, index) => value !== [next.x, next.z, next.heightM][index]) &&
        (plan.cellular?.cables || []).some((cable) => cable.from === item.id || cable.to === item.id);
    });
    if (moved && !await askConfirm("Apply the updated entry coordinates and recalculate connected feeder lengths?")) return;
    onSave(result.plan);
  };

  const countFields = <div className="grid grid-cols-2 items-end gap-2">
    <Field label="Riser type" value={channels.length === 1 ? "standard" : "multi"}
      options={["standard", "multi"]} optionLabels={{ standard: "Standard Riser", multi: "Multi-Port Riser" }}
      onChange={(value) => setChannelList(resizeChannels(channels, value === "standard" ? 1 : Math.max(2, channels.length)))} />
    <Field label="Feeder channels" type="number" min={1} max={MAX_RISER_CHANNELS} value={count}
      onChange={(value) => { touch(); setCount(value); }} />
    <Button onClick={() => setChannelList(resizeChannels(channels, Number(count)))}>Apply count</Button>
    <Field label="Channel presets" value="" options={["", ...RISER_CHANNEL_PRESETS.map(String)]}
      optionLabels={{ "": "Choose a preset" }} onChange={(value) => value && setChannelList(resizeChannels(channels, Number(value)))} />
  </div>;

  function renderPage(key) {
    if (key === "channels") return <div className="grid gap-3 p-1">
      <Button data-page-focus onClick={() => setPage("main")}>Back to shaft</Button>
      {channels.map((channel) => {
        const cables = channelConnections(plan, originalEntries, channel);
        const update = (fields) => setChannelList(channels.map((item) => item.id === channel.id ? { ...item, ...fields } : item));
        return <section className="grid gap-1 border-b border-border-soft pb-2" key={channel.id}>
          <Field label={`Channel ${channel.sequence}`} value={channel.name} onChange={(name) => update({ name })} />
          <div className="flex items-center justify-between gap-2">
            <label><input type="checkbox" checked={channel.enabled !== false} disabled={Boolean(cables.length)}
              onChange={(event) => update({ enabled: event.target.checked })} /> Enabled</label>
            <span>{cables.length ? `${cables.length} connected segments` : "Unused"}</span>
            <Button disabled={channel.primary || Boolean(cables.length)} onClick={() => setChannelList(channels.filter((item) => item.id !== channel.id))}>Remove</Button>
          </div>
          {cables.length > 0 && <details><summary>Inspect connections</summary><ul className="pl-4">
            {cables.map((cable) => <li key={cable.id}>
              {plan.sources.find((item) => item.id === cable.from)?.name} → {plan.sources.find((item) => item.id === cable.to)?.name}
            </li>)}
          </ul></details>}
        </section>;
      })}
      <Button disabled={channels.length >= MAX_RISER_CHANNELS} onClick={() => setChannelList(resizeChannels(channels, channels.length + 1))}>Add channel</Button>
    </div>;
    if (key !== "main") {
      const item = entries.find((candidate) => candidate.id === key);
      if (!item) return null;
      const locked = item.locked || (shaft?.positionLocked && originalEntries.some((candidate) => candidate.id === key));
      return <div className="grid gap-3 p-1">
        <Button data-page-focus onClick={() => setPage("main")}>Back to shaft</Button>
        <p className="m-0">{floorsLabel[item.floorId]} · {draft.name || "New shaft"} · {channels.length} feeder channels</p>
        <Field label="Entry name" value={item.name} onChange={(name) => patchEntry(key, { name })} />
        <div className="grid grid-cols-3 gap-2">
          {[["x", "X (m)"], ["z", "Z (m)"], ["heightM", "Height (m)"]].map(([field, label]) =>
            <Field key={field} label={label} type="number" step="any" disabled={locked} value={item[field] ?? ""}
              onChange={(value) => patchEntry(key, { [field]: number(value), positionStatus: "proposed" })} />)}
        </div>
        <Field label="Position status" value={item.positionStatus || "proposed"} options={["proposed", "verified"]}
          optionLabels={statusLabels} onChange={(positionStatus) => patchEntry(key, { positionStatus })} />
        <label><input type="checkbox" checked={Boolean(item.locked)}
          onChange={(event) => patchEntry(key, { locked: event.target.checked })} /> Lock entry position</label>
        {onLocate && originalEntries.some((candidate) => candidate.id === key) &&
          <Button onClick={async () => { if (!dirty || await askConfirm("Discard unsaved shaft changes and locate this entry?")) { onClose(); onLocate(item.id); } }}>Locate on floor</Button>}
      </div>;
    }
    return <div className="grid gap-3 p-1">
      {!standalone && <>
        <Field label="Shaft name" value={draft.name} onChange={(name) => patch({ name })} />
        <Field label="Location" value={draft.location || ""} onChange={(location) => patch({ location })} />
        <div className="grid grid-cols-2 gap-2">
          {[["startFloorId", "Starting floor"], ["endFloorId", "Ending floor"]].map(([key, label]) =>
            <Field key={key} label={label} value={draft[key] || ""} options={floors.map((floor) => floor.id)}
              optionLabels={floorsLabel} onChange={(value) => patch({ [key]: value })} />)}
        </div>
        <Field label="Shaft status" value={draft.status} options={Object.keys(statusLabels)} optionLabels={statusLabels}
          onChange={(status) => patch({ status })} />
      </>}
      {countFields}
      <Button onClick={() => setPage("channels")}>Feeder channel settings</Button>
      {!standalone && <>
        <Field label="Generate entries" value={placement} options={["current", "selected", "range", "all"]}
          optionLabels={{ current: "Current floor", selected: "Selected floors", range: "Continuous range", all: "All building floors" }}
          onChange={setPlacement} />
        <Field label="Copy verified entry position" value={copyFrom} options={["", ...entries.filter((item) => item.positionStatus === "verified").map((item) => item.id)]}
          optionLabels={{ "": "No reference position", ...Object.fromEntries(entries.map((item) => [item.id, item.name])) }}
          onChange={setCopyFrom} />
        {placement !== "selected" && <Button onClick={() => {
          if (placement === "all" && floors.length) patch({ startFloorId: floors[0].id, endFloorId: floors.at(-1).id });
          addEntries(placement === "all" ? floors : placement === "range" ? inRange : inRange.filter((floor) => floor.id === startFloor?.id));
        }}>Add proposed entries</Button>}
        {(placement === "selected" ? inRange : floors.filter((floor) => entries.some((item) => item.floorId === floor.id))).map((floor) => {
          const item = entries.find((candidate) => candidate.floorId === floor.id);
          const connected = item && (plan.cellular?.cables || []).some((cable) => cable.from === item.id || cable.to === item.id);
          return <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-soft pb-1" key={floor.id}>
            <span>{floor.name}{item && ` · ${item.name} · ${channels.length} channels · ${statusLabels[item.positionStatus || "proposed"]}`}</span>
            {item ? <div className="flex gap-2">
              <Button onClick={() => setPage(item.id)}>Settings</Button>
              <Button disabled={connected || item.locked} onClick={() => { touch(); setEntries(entries.filter((candidate) => candidate.id !== item.id)); }}>Remove</Button>
            </div> : <Button onClick={() => addEntries([floor])}>Add entry</Button>}
          </div>;
        })}
        <details><summary>Physical specifications</summary>
          <div className="grid gap-2 pt-2">
            {[["widthM", "Width (m)"], ["depthM", "Depth (m)"], ["usableAreaM2", "Usable cable area (m²)"], ["maxFeeders", "Maximum feeders"]].map(([key, label]) =>
              <Field key={key} label={label} type="number" step={key === "maxFeeders" ? 1 : "any"} value={draft[key] ?? ""}
                allowEmpty onChange={(value) => patch({ [key]: number(value) })} />)}
            <Field label="Permitted cable type IDs (comma separated)" value={(draft.permittedCableTypes || []).join(",")}
              onChange={(value) => patch({ permittedCableTypes: value.split(",").map((part) => part.trim()) })} />
            <Field label="Installation notes" value={draft.notes || ""} onChange={(notes) => patch({ notes })} />
            <label><input type="checkbox" checked={Boolean(draft.positionLocked)}
              onChange={(event) => patch({ positionLocked: event.target.checked })} /> Lock shaft positions</label>
          </div>
        </details>
      </>}
    </div>;
  }

  return <Dialog open stableLayout onClose={close} onRequestClose={close}
    title={standalone ? `${entry.name} settings` : shaft ? `${shaft.name} settings` : "Create building shaft"}
    footer={<>
      {problem && <p role="alert" className="text-warning-strong">{problem}</p>}
      <Button onClick={close}>Cancel</Button>
      <Button variant="primary" onClick={save}>Save and Done</Button>
    </>}>
    <SlidingDialogPages page={page} direction={page === "main" ? "backward" : "forward"} renderPage={renderPage} />
  </Dialog>;
}
