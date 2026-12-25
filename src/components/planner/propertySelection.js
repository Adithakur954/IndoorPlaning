import { physicalShafts, riserChannels } from "../../infra/cellular/physicalShafts.js";
import { radioUnitsOf } from "../../infra/cellular/radioUnits.js";

const lists = {
  room: "rooms", wall: "interiorWalls", door: "doors", window: "windows",
  furniture: "furniture", boundary: "boundaries", dimension: "dimensions", source: "sources",
};

export const DAS_PLAN_SELECTION = { part: "source", cable: "dascable" };
export const WIFI_PLAN_SELECTION = { ap: "source", rack: "wifiRack", riser: "wifiRiser",
  cable: "wifiCable", switch: "wifiSwitch", patchPanel: "wifiPatchPanel" };

export function fromPlanSelection(item, types) {
  return item && types[item.type] ? { ...item, type: types[item.type] } : null;
}

export function toPlanSelection(item, types) {
  const type = item && Object.keys(types).find((key) => types[key] === item.type);
  return type ? { ...item, type } : null;
}

export function selectionObject(plan, selection, wifiDesign) {
  if (!selection) return null;
  const { type, id } = selection;
  const nested = {
    dascable: plan.cellular?.cables, wifiRiser: plan.cabling?.risers, wifiRack: plan.cabling?.racks,
    wifiCable: wifiDesign?.runs, wifiSwitch: wifiDesign?.racks, wifiPatchPanel: wifiDesign?.racks,
    shaft: physicalShafts(plan),
  };
  if (type === "radioUnit") {
    const bts = plan.sources.find((item) => item.id === selection.btsId);
    return bts ? radioUnitsOf(bts).find((unit) => unit.id === id) : null;
  }
  return (plan[lists[type]] || nested[type])?.find((item) => (item.id ?? item.apId ?? item.rackId) === id) || null;
}

export function propertySelection(plan, { floorId, selection, multiple = [], building = false, wifiDesign } = {}) {
  const floor = plan.floors?.find((item) => item.id === floorId);
  if (multiple.length > 1 && !building) return { kind: "multiple", items: multiple, floor };
  const item = selectionObject(plan, selection, wifiDesign);
  if (!item) return { kind: building ? "building" : floor ? "floor" : "building", item: floor };
  let kind = selection.type;
  if (kind === "source") {
    if (item.kind === "wifi") kind = "ap";
    else if (item.kind === "cellular") kind = "antenna";
    else if (item.dasType === "source") kind = "bts";
    else if (item.dasType === "riser") kind = riserChannels(plan, item).length > 1 ? "multiRiser" : "riser";
    else kind = item.dasType || "source";
  }
  return { kind, item, selection, floor };
}

export function activatesProperties({ tool, drafting, collaborating, panel }) {
  return tool === "select" && !drafting && !collaborating && !["cellular", "prediction", "optimize"].includes(panel);
}

const position = ["x", "z"];
const openings = (kind) => [["Size and position", ["width", "height", "offset", ...(kind === "window" ? ["sillHeight"] : [])]]];
export function quickPropertyGroups({ kind, item }, managedNames) {
  const name = managedNames ? [] : ["name"];
  switch (kind) {
    case "room":
      return [["Room", item.wallBound ? ["name", "wallThickness"] : ["name", "shape", "material", "wallThickness"]],
        ["Dimensions", item.wallBound || item.shape === "polygon" ? ["height"] :
          item.shape === "circle" ? ["radius", "height"] : ["width", "depth", "height"]], ["Position", position]];
    case "wall": return [["Wall", ["name", "material", "thickness", "height", item.curve ? "radius" : "length"]]];
    case "door":
    case "window": return openings(kind);
    case "furniture": return [["Furniture", ["name", "width", "depth", "height"]], ["Position", position]];
    case "boundary": return [["Boundary", ["name", "height", "material"]]];
    case "dimension": return [["Measurement", ["name"]]];
    case "ap": return [["Access point", ["name", "heightM", "txPowerDbm", "freqMHz"]], ["Position", position]];
    case "antenna": return [["Position", position]];
    case "bts":
    case "splitter":
    case "coupler":
    case "combiner":
    case "riser":
    case "multiRiser": return [["Equipment", [...name, ...position, "heightM"]]];
    default: return [];
  }
}

export function commonGeometry(plan, selections) {
  if (!selections.length || !["wall", "room", "furniture"].includes(selections[0].type) ||
      !selections.every((item) => item.type === selections[0].type)) return [];
  const items = selections.map((item) => selectionObject(plan, item)).filter(Boolean);
  return [
    ["Height", items.map((item) => item.height), true],
    ["Material", items.map((item) => item.material), false],
  ].flatMap(([label, values, length]) => {
    if (values.every((value) => value == null || value === "")) return [];
    const mixed = !values.every((value) => value === values[0]);
    return [{ label, value: values[0], mixed, length }];
  });
}
