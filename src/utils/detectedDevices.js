// Advanced reconstruction only: the antennas and RF devices the floor-plan model (run 7) found on a drawing,
// turned into editor equipment marked "detected" for you to check. Nothing here runs for the current
// reconstruction: its results carry no `devices`.
//   "ap" (the import as it is now): Wi-Fi access point symbols, the only equipment the model in use (run 6) was
//                      taught. Never placed in a cellular project.
//   Wi-Fi project:     antenna / AP symbols become access points (as the single-drawing import already does).
//   Cellular project:  antenna symbols become cellular antennas (the project's default antenna model, first
//                      sector); RF devices become DAS parts placed as splitters whose real type is to be checked
//                      (the drawing's mask does not say splitter, coupler or combiner). No cables, no radio unit.
import { getProfiles, sourceFieldsFromProfile } from "../config/apProfiles.js";
import { newAntennaFields } from "../infra/cellular/model.js";
import { newDasPart } from "../infra/cellular/das.js";
import { nextEquipmentName } from "../infra/cellular/equipmentNames.js";

const NOTE = {
  antenna: "Found on the drawing by the model: check its position, model and sector.",
  rfDevice: "Found on the drawing by the model: its type (splitter, coupler, combiner) is to be checked.",
  ap: "Found on the drawing by the model: check its position.",
};

/** Equipment sources for the devices of one drawing (metres, plan coordinates x/z), placed on floorId. */
export function detectedDeviceSources(plan, devices, floorId, workspace, newId) {
  const out = [];
  let p = plan;
  let apFields = null;
  for (const d of devices || []) {
    if (d.x == null || d.z == null) continue;
    let s = null;
    if (d.kind === "antenna" && workspace === "cellular") {
      const fields = newAntennaFields(p);
      s = { id: newId(), floorId, ...fields, name: nextEquipmentName(p, { kind: "cellular" }), x: d.x, z: d.z,
            origin: "detected", typeToCheck: true, note: NOTE.antenna };
    } else if ((d.kind === "antenna" || d.kind === "ap") && workspace === "wifi") {
      if (!apFields) {
        const profile = getProfiles(p)[0];
        apFields = profile ? sourceFieldsFromProfile(profile, profile.bands["5"] ? "5" : Object.keys(profile.bands)[0]) : {};
      }
      const taken = new Set((p.sources || []).map((x) => x.name));
      let n = 1;
      while (taken.has(`AP${n}`)) n += 1;
      s = { id: newId(), floorId, kind: "wifi", name: `AP${n}`, origin: "detected", x: d.x, z: d.z, heightM: 2.5,
            azimuthDeg: 0, beamwidthDeg: 120, sectors: [], mounting: "ceiling", ...apFields, note: NOTE.ap };
    } else if (d.kind === "rfDevice" && workspace === "cellular") {
      const part = newDasPart(p, "splitter", floorId, { x: d.x, z: d.z }, newId());
      s = { ...part, origin: "detected", typeToCheck: true, note: NOTE.rfDevice };
    }
    if (s) {
      out.push(s);
      p = { ...p, sources: [...(p.sources || []), s] };   // the next name follows this one
    }
  }
  return out;
}
