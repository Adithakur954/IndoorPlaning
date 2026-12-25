import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import BtsConfigPanel from "./BtsConfigPanel.jsx";
import ShaftConfigDialog from "./ShaftConfigDialog.jsx";
import ClearFloorDialog from "./ClearFloorDialog.jsx";
import { CellularAntennaInspector } from "./CellularPanel.jsx";
import { BtsOutputFields, DasCableInspector, DasPartInspector } from "./DasInspector.jsx";
import { antennaModels } from "../../infra/cellular/model.js";
import { cableEndsLabel, cableLengthEstimated, cableLengthM } from "../../infra/cellular/das.js";
import { componentPorts, patchDasCable } from "../../infra/cellular/physicalPorts.js";
import { physicalShafts, riserChannels, shaftEntryLocked } from "../../infra/cellular/physicalShafts.js";
import { radioUnitsOf } from "../../infra/cellular/radioUnits.js";
import { BUILDING_EQUIPMENT_NAMES } from "../../infra/cellular/equipmentNames.js";
import { routingMode, ROUTING_MODE_IDS } from "../../infra/cellular/cableDrawing.js";
import { floorStack } from "../../utils/buildingCoords.js";
import { ownThickness, wallThicknessOf } from "../../utils/wallSolids.js";
import { roomThickness } from "../../utils/wallGraph.js";
import { formatLength, useMeasurementUnit } from "../../utils/measurementUnits.jsx";
import { commonGeometry, quickPropertyGroups, selectionObject } from "./propertySelection.js";

const LENGTHS = new Set(["x", "z", "width", "depth", "height", "heightM", "radius", "thickness", "wallThickness", "length", "offset", "sillHeight"]);

// A room's wall thickness as shown in Properties: { value, label }. A room
// found from walls shows its walls' thickness ("" when they differ); a drawn
// room its own value, else the thickness measured on the import, else its material's.
export function roomWallThickness(room, plan) {
  if (room.wallBound) {
    const ids = new Set(room.wallIds || []);
    const values = [...new Set((plan.interiorWalls || []).filter((w) => ids.has(w.id)).map((w) => wallThicknessOf(w, plan)))];
    return values.length === 1 ? { value: values[0], label: "Wall thickness" }
      : { value: "", label: values.length ? "Wall thickness (mixed)" : "Wall thickness" };
  }
  const own = roomThickness(room);
  if (own != null) return { value: own, label: "Wall thickness (set)" };
  const measured = [...new Set((room.edgeThickness || []).map((e) => Number(e?.m)).filter((t) => t > 0))];
  if (measured.length === 1) return { value: measured[0], label: "Wall thickness (from drawing)" };
  if (measured.length > 1) return { value: "", label: "Wall thickness (from drawing, mixed)" };
  return { value: wallThicknessOf({ material: room.material || "drywall" }, plan), label: "Wall thickness (default)" };
}
const MODEL_OPTIONS = {
  shape: ["rectangle", "circle", "polygon"],
  material: ["drywall", "wood", "glass", "brick", "concrete", "metal"],
};

export function FloorPropertyFields({ plan, floor, mutate, commit = false }) {
  if (!floor) return null;
  const update = (fields) => mutate((current) => ({ ...current,
    floors: current.floors.map((item) => item.id === floor.id ? { ...item, ...fields } : item),
  }));
  return <>
    <Field label="Floor name" value={floor.name || ""} commit={commit}
      onChange={(name) => { if (!commit || name.trim()) update({ name }); }} />
    <Field label="Elevation (m)" type="number" value={floor.elevation ?? 0} commit={commit}
      onChange={(elevation) => update({ elevation })} />
    <Field label="Wall thickness (m)" type="number" min={0.01} value={plan.wallThickness} commit={commit}
      onChange={(wallThickness) => mutate((current) => ({ ...current, wallThickness, wallThicknessSource: "manual" }))} />
  </>;
}

function ObjectField({ field, item, plan, edit, editCurve }) {
  const wall = item.kind !== "das" && "x1" in item && "x2" in item;
  const length = field === "length" && wall
    ? Math.hypot(Number(item.x2) - Number(item.x1), Number(item.z2) - Number(item.z1))
    : null;
  const label = { x: "X", z: "Z", heightM: "Mounting height", txPowerDbm: "Power (dBm)", freqMHz: "Frequency (MHz)",
    thickness: ownThickness(item) == null ? "Thickness (default)"
      : { measured: "Thickness (from drawing)", estimated: "Thickness (estimate: check)", manual: "Thickness (set)" }[item.thicknessStatus]
        || "Thickness",
  }[field] || field[0].toUpperCase() + field.slice(1).replace(/([A-Z])/g, " $1");
  const roomWalls = field === "wallThickness" ? roomWallThickness(item, plan) : null;
  const lengthField = LENGTHS.has(field);
  const min = field === "radius" ? 0.1 : ["width", "depth", "height", "heightM", "sillHeight", "length", "offset"].includes(field) ? 0 : undefined;
  const value = roomWalls ? roomWalls.value : field === "thickness" ? wallThicknessOf(item, plan) : field === "radius" && item.curve ? item.curve.radius :
    field === "length" && length != null ? Number(length.toFixed(4)) : item[field] ?? (wall && field === "height" ? 3 : "");
  const disabled = (["x", "z", "heightM"].includes(field) && shaftEntryLocked(plan, item)) ||
    (["room", "furniture"].includes(item.kind) && item.locked);
  return <Field label={roomWalls?.label || label} commit allowEmpty={field === "thickness" || field === "wallThickness"} value={value}
    type={lengthField || ["txPowerDbm", "freqMHz"].includes(field) ? "number" : "text"}
    measurement={lengthField ? "length" : null} min={min} disabled={disabled}
    options={MODEL_OPTIONS[field]} onChange={(value) => {
      if (field === "radius" && item.curve) editCurve?.(item.id, { radius: value });
      else if (field !== "name" || String(value).trim()) edit(field, value);
    }} />;
}

// Material, thickness and height of several walls at once ("" / "Mixed" while
// they differ); a value chosen here is written to every one of them
export function MultiWallFields({ plan, walls = [], rooms = [], edit }) {
  const common = (values) => (values.length && values.every((v) => v === values[0]) ? values[0] : "");
  const material = common([...walls.map((w) => w.material || "drywall"), ...rooms.map((r) => r.material || "drywall")]);
  const thickness = common([...walls.map((w) => wallThicknessOf(w, plan)), ...rooms.map((r) => roomWallThickness(r, plan).value)]);
  const height = common([...walls.map((w) => Number(w.height) || 3), ...rooms.map((r) => Number(r.height) || 3)]);
  const materials = [...new Set([...MODEL_OPTIONS.material, ...walls.map((w) => w.material), ...rooms.map((r) => r.material)].filter(Boolean))];
  return <>
    <Field label="Material" value={material} options={material ? materials : ["", ...materials]}
      optionLabels={{ "": "Mixed" }} onChange={(value) => { if (value) edit("material", value); }} />
    <Field label={thickness === "" ? "Thickness (mixed)" : "Thickness"} type="number" measurement="length" min={0.01}
      commit allowEmpty value={thickness} onChange={(value) => edit("thickness", value)} />
    <Field label={height === "" ? "Height (mixed)" : "Height"} type="number" measurement="length" min={0.1}
      commit value={height} onChange={(value) => edit("height", value)} />
  </>;
}

function Value({ label, children }) {
  return <div className="ribbon-property-value"><span>{label}</span><strong title={typeof children === "string" ? children : undefined}>{children}</strong></div>;
}

export default function PropertiesRibbon({ context, plan, projectName, mutate, edit, editCurve, cellular,
  Group, Action, actions, wifiDesign }) {
  const { kind, item, selection } = context;
  const unit = useMeasurementUnit();
  const [shaftSettings, setShaftSettings] = useState("");
  const [radioId, setRadioId] = useState("");
  const [clearing, setClearing] = useState(null); // "das" | "prediction" while its dialog is open
  const format = (value) => value == null || !Number.isFinite(Number(value)) ? "—" : formatLength(Number(value), unit);
  const fieldGroups = quickPropertyGroups(context, plan.equipmentNaming === BUILDING_EQUIPMENT_NAMES);
  const riser = kind === "riser" || kind === "multiRiser";
  const wifiInfrastructure = ["wifiRack", "wifiRiser", "wifiSwitch", "wifiPatchPanel", "wifiCable"].includes(kind);
  const toggleLock = (value) => {
    if (kind === "dascable") mutate((current) => patchDasCable(current, item.id, { locked: value }));
    else mutate((current) => ({ ...current, sources: current.sources.map((source) =>
      source.id === item.id ? { ...source, locked: value } : source) }));
  };
  const internalSegment = kind === "dascable" && item.continuousFeederId && item.feederSegment > 1 && item.feederSegment < item.feederSegmentCount;

  if (kind === "building") return <>
    <Group label="Building"><Value label="Project">{projectName}</Value><Value label="Floors">{plan.floors.length}</Value></Group>
    <Group label="Building actions" actionRows><Action icon="props" label="Building settings" onClick={actions.settings} />
      <Action icon="boundary" label="Add floor" onClick={actions.addFloor} /></Group>
  </>;

  if (kind === "floor") {
    const dimensions = floorStack(plan).find((floor) => floor.id === item.id);
    const image = plan.images?.[item.id];
    return <>
      <Group label="Floor information">
        <FloorPropertyFields plan={plan} floor={item} mutate={mutate} commit />
      </Group>
      <Group label="Floor dimensions">
        <Value label="Floor to floor">{format(dimensions?.floorToFloorM)}</Value>
        <Value label="Clear height">{format(dimensions?.clearHeightM)}</Value>
        {image && <Field label="Image rotation (°)" type="number" commit value={image.rotationDeg ?? 0}
          onChange={(rotationDeg) => mutate((current) => ({ ...current, images: { ...current.images,
            [item.id]: { ...current.images[item.id], rotationDeg },
          } }))} />}
      </Group>
      <Group label="Geometry" actionRows>
        <Action icon="measure" label="Correct floor size" onClick={() => actions.correctSize()} />
        <Action icon="image" label="Import and calibrate" onClick={actions.imports} />
        <Action icon="wall" label={plan.property?.static !== false ? "Unlock room movement" : "Lock room movement"}
          onClick={() => actions.setStatic(plan.property?.static === false)} />
      </Group>
      <Group label="Floor actions" actionRows>
        <Action icon="boundary" label="Add floor" onClick={actions.addFloor} />
        <Action icon="duplicate" label="Duplicate floor" onClick={actions.duplicateFloor} />
        <Action icon="mirror" label="Move contents" disabled={plan.floors.length < 2} onClick={() => actions.moveFloor(item.id)} />
        <Action icon="props" label="Building settings" onClick={actions.settings} />
        <Action icon="brush" label="Clear floor" onClick={actions.clearFloor} />
        <Action icon="trash" label="Delete floor" disabled={plan.floors.length < 2} onClick={actions.deleteFloor} />
      </Group>
      <Group label="Clear" actionRows>
        {actions.workspace === "cellular" && <Action icon="antenna" label="Clear DAS" onClick={() => setClearing("das")} />}
        <Action icon="prediction" label="Clear prediction" onClick={() => setClearing("prediction")} />
        {clearing && (() => {
          const predicted = clearing === "prediction" ? actions.predictionFloorIds() : [];
          const antennas = (ids) => plan.sources.filter((s) => s.kind === "cellular" && ids.includes(s.floorId)).length;
          const counts = clearing === "das"
            ? { floor: antennas([item.id]), building: antennas(plan.floors.map((f) => f.id)) }
            : { floor: predicted.includes(item.id) ? 1 : 0, building: predicted.length };
          return <ClearFloorDialog kind={clearing} floor={item} floorCount={plan.floors.length} counts={counts}
            bands={clearing === "prediction" ? actions.predictionBands?.() || [] : []}
            onClose={() => setClearing(null)}
            onClear={(scope, bands) => {
              if (clearing === "das") actions.clearDas(scope);
              else actions.clearPrediction(scope, bands);
              setClearing(null);
            }} />;
        })()}
      </Group>
    </>;
  }

  if (kind === "multiple") {
    const items = context.items.map((item) => selectionObject(plan, item, wifiDesign)).filter(Boolean);
    const allEquipment = context.items.every((item) => item.type === "source");
    const lockable = allEquipment && items.every((item) => ["das", "cellular"].includes(item.kind));
    const lockCount = items.filter((item) => item.locked).length;
    const wallSet = actions.selectedWalls?.() || { walls: [], rooms: [] };
    const wallGroup = actions.editWalls && (wallSet.walls.length > 0 || wallSet.rooms.length > 0)
      ? <Group label={`Walls (${wallSet.walls.length + wallSet.rooms.length})`}>
          <MultiWallFields plan={plan} {...wallSet} edit={actions.editWalls} />
        </Group>
      : null;
    return <>
      <Group label="Selection">
        <Value label="Selected objects">{items.length}</Value>
        {lockable && <Value label="Lock">{lockCount === items.length ? "Locked" : lockCount ? "Mixed" : "Unlocked"}</Value>}
        {!wallGroup && commonGeometry(plan, context.items).map(({ label, value, mixed, length }) => (
          <Value key={label} label={label}>{mixed ? "Mixed" : length ? format(value) : value}</Value>
        ))}
      </Group>
      {wallGroup}
      <Group label="Selection actions" actionRows>
        {allEquipment && <>
          <Action icon="align" label="Align horizontal" onClick={actions.alignHorizontal} />
          <Action icon="align" label="Align vertical" onClick={actions.alignVertical} />
        </>}
        {lockable && <Action icon="props" label={lockCount === items.length ? "Unlock selection" : "Lock selection"}
          onClick={() => actions.lockMultiple(lockCount !== items.length)} />}
        <Action icon="angle" label="Rotate 90°" onClick={() => actions.rotate(90)} />
        <Action icon="duplicate" label="Duplicate" onClick={actions.duplicate} />
        <Action icon="group" label="Group" onClick={actions.group} />
        {actions.groupName && <Action icon="ungroup" label="Ungroup" onClick={actions.ungroup} />}
        <Action icon="trash" label="Delete" onClick={actions.remove} />
      </Group>
    </>;
  }

  if (wifiInfrastructure) {
    const rackInfo = wifiDesign?.racks?.find((rack) => rack.rackId === item?.id) || item;
    return <>
      <Group label="Wi-Fi infrastructure">
        <Value label={kind === "wifiCable" ? "Cable" : "Equipment"}>{item?.name || item?.cableName || "Rack equipment"}</Value>
        {kind === "wifiCable" && <Value label="Permanent link">{format(item?.permanentLinkM)}</Value>}
        {["wifiRack", "wifiSwitch", "wifiPatchPanel"].includes(kind) && <>
          <Value label="Switches">{rackInfo?.switches ?? "—"}</Value>
          <Value label="Patch panels">{rackInfo?.patchPanels ?? "—"}</Value>
        </>}
      </Group>
      <Group label="Infrastructure actions"><Action icon="cable" label="Open Cabling" onClick={actions.cabling} /></Group>
    </>;
  }

  const shaft = kind === "shaft" ? item : riser ? physicalShafts(plan).find((shaft) => shaft.id === item.shaftId) : null;
  const channels = riser ? riserChannels(plan, item) : shaft?.channels || [];
  const units = kind === "bts" ? radioUnitsOf(item) : [];
  const ports = item.kind === "das" ? componentPorts(plan, item) : [];
  const occupied = new Set(ports.filter((port) => port.cableId).map((port) => port.channelId)).size;
  const activeModel = kind === "antenna" ? antennaModels(plan)[item.antennaModelId] : null;
  const lockable = kind === "dascable" || ["das", "cellular"].includes(item.kind);
  return <>
    {fieldGroups.map(([label, keys]) => keys.length > 0 && <Group key={label} label={label}>
      {keys.map((field) => <ObjectField key={field} field={field} item={item} plan={plan} edit={edit} editCurve={editCurve} />)}
    </Group>)}
    {kind === "bts" && <Group label="RF equipment">
      <BtsConfigPanel plan={plan} part={item} mutate={mutate}
        settingsContent={<BtsOutputFields plan={plan} part={item} mutate={mutate} />} renderTrigger={(open) => <>
        <Action icon="source" label="BTS settings" onClick={() => open()} />
        {units.length > 0 && <Field label="Radio unit" value={radioId}
          options={["", ...units.map((unit) => unit.id)]}
          optionLabels={{ "": "Select a radio unit", ...Object.fromEntries(units.map((unit) => [unit.id, unit.name || unit.id])) }}
          onChange={setRadioId} />}
        {units.length > 0 && <Action icon="source" label="Radio unit settings" disabled={!radioId} onClick={() => open(radioId)} />}
      </>} />
      <Action icon="prediction" label="Carriers" onClick={actions.carriers} />
    </Group>}
    {["combiner", "splitter", "coupler"].includes(kind) && <Group label="Passive equipment model">
      <DasPartInspector plan={plan} part={item} mutate={mutate} surface="ribbon" />
      <Value label="Ports in use">{`${ports.filter((port) => port.cableId).length} of ${ports.length}`}</Value>
    </Group>}
    {(riser || kind === "shaft") && <Group label="Shaft and channels">
      <Value label={kind === "shaft" ? "Physical shaft" : kind === "multiRiser" ? "Multi-Port Riser" : "Standard Riser"}>
        {shaft?.name || item.shaftName || "Unassigned"}
      </Value>
      <Value label="Feeder channels">{riser ? `${occupied} connected of ${channels.length}` : channels.length || "—"}</Value>
      <Action icon="riser" label={shaft ? "Shaft settings" : "Riser settings"} onClick={() => setShaftSettings("main")} />
      <Action icon="cable" label="Feeder channels" onClick={() => setShaftSettings("channels")} />
      {riser && shaft && <Action icon="riser" label="Physical shaft" onClick={() => actions.selectShaft?.(shaft.id)} />}
      {riser && <Action icon="prediction" label="Trace feeder" onClick={() => actions.trace?.(item.id)} />}
      {shaftSettings && <ShaftConfigDialog plan={plan} floorId={item.floorId || context.floor?.id} initialPage={shaftSettings}
        shaft={shaft} entry={riser ? item : undefined} onLocate={actions.locate}
        onClose={() => setShaftSettings("")} onSave={(next) => { mutate(next); setShaftSettings(""); }} />}
    </Group>}
    {kind === "antenna" && <Group label="Antenna">
      <CellularAntennaInspector plan={plan} antenna={item} mutate={mutate} cellular={cellular} surface="ribbon" />
      <Value label="Catalogue gain">{Number.isFinite(activeModel?.gainDbi) ? `${activeModel.gainDbi} dBi` : "By band"}</Value>
      <Action icon="antenna" label="Antenna pattern" onClick={() => actions.antennaPattern(item.antennaModelId)} />
    </Group>}
    {kind === "dascable" && <>
      <Group label="Cable specifications">
        <Value label="Physical route">{`${cableLengthEstimated(plan, item) ? "≈ " : ""}${format(cableLengthM(plan, item))}`}</Value>
        <DasCableInspector plan={plan} cable={item} mutate={mutate} cellular={cellular} surface="ribbon" />
      </Group>
      <Group label="Routing and connections">
        <Value label={item.continuousFeederId ? "Feeder segment" : "Connection"}>{item.continuousFeederId
          ? `${item.feederSegment} of ${item.feederSegmentCount}` : cableEndsLabel(plan, item)}</Value>
        <Field label="Routing" options={ROUTING_MODE_IDS} optionLabels={{ direct: "Direct", manual: "Manual", orthogonal: "Orthogonal" }}
          value={routingMode(item.routeMode)} disabled={item.locked}
          onChange={(routeMode) => mutate((current) => patchDasCable(current, item.id, { routeMode }))} />
        <Action icon="cable" label="Edit route" onClick={() => actions.locateCable(item.id)} />
        <Action icon="optimise" label="Auto Tidy" disabled={item.locked || internalSegment} onClick={() => actions.tidy(item.id)} />
      </Group>
    </>}
    <Group label="Actions" actionRows>
      {lockable && <Action icon="props" label={item.locked ? "Unlock" : "Lock"} onClick={() => toggleLock(!item.locked)} />}
      {selection?.type === "source" && <Action icon="fit" label="Locate" onClick={() => actions.locate(item.id)} />}
      {kind === "furniture" && <Action icon="angle" label="Rotate" onClick={() => actions.rotate(90)} />}
      <Action icon="props" label={kind === "dascable" ? "Connections" : item.kind === "das" || kind === "antenna" ? "Ports and details" : "More details"}
        onClick={actions.details} />
      {selection?.type !== "shaft" && <>
        <Action icon="duplicate" label="Duplicate" disabled={kind === "dascable"} onClick={actions.duplicate} />
        <Action icon="trash" label="Delete" onClick={actions.remove} />
      </>}
    </Group>
  </>;
}
