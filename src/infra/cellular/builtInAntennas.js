// Built-in generic SISO profiles. Each band retains its gain and beamwidth.
import { validateAntenna } from "./catalogueImport.js";

export const BUILT_IN_ANTENNA_LIST = [
  {
    "id": "builtin-omni-siso",
    "name": "Omni SISO",
    "vendor": "Generic",
    "model": "Omni SISO",
    "type": "omni",
    "polarization": "Horizontal",
    "maxPowerW": 50,
    "source": "Built-in generic profile",
    "bands": [
      {
        "fromMHz": 698,
        "toMHz": 960,
        "gainDbi": 2.5,
        "hBeamwidthDeg": 360,
        "vBeamwidthDeg": 116
      },
      {
        "fromMHz": 1425,
        "toMHz": 1710,
        "gainDbi": 3.5,
        "hBeamwidthDeg": 360,
        "vBeamwidthDeg": 90
      },
      {
        "fromMHz": 1710,
        "toMHz": 2170,
        "gainDbi": 4,
        "hBeamwidthDeg": 360,
        "vBeamwidthDeg": 78
      },
      {
        "fromMHz": 2170,
        "toMHz": 2700,
        "gainDbi": 5,
        "hBeamwidthDeg": 360,
        "vBeamwidthDeg": 70
      },
      {
        "fromMHz": 3300,
        "toMHz": 3800,
        "gainDbi": 4,
        "hBeamwidthDeg": 360,
        "vBeamwidthDeg": 65
      }
    ]
  },
  {
    "id": "builtin-panel-siso",
    "name": "Panel SISO",
    "vendor": "Generic",
    "model": "Panel SISO",
    "type": "panel",
    "polarization": "Vertical",
    "maxPowerW": 50,
    "source": "Built-in generic profile",
    "bands": [
      {
        "fromMHz": 698,
        "toMHz": 806,
        "gainDbi": 5.5,
        "hBeamwidthDeg": 100,
        "vBeamwidthDeg": 90,
        "frontToBackDb": 9
      },
      {
        "fromMHz": 806,
        "toMHz": 960,
        "gainDbi": 6.5,
        "hBeamwidthDeg": 85,
        "vBeamwidthDeg": 82,
        "frontToBackDb": 10
      },
      {
        "fromMHz": 1710,
        "toMHz": 2700,
        "gainDbi": 8,
        "hBeamwidthDeg": 65,
        "vBeamwidthDeg": 60,
        "frontToBackDb": 15
      },
      {
        "fromMHz": 3300,
        "toMHz": 3800,
        "gainDbi": 7,
        "hBeamwidthDeg": 50,
        "vBeamwidthDeg": 45,
        "frontToBackDb": 11
      }
    ]
  }
];

// { id: entry }, checked like an imported catalogue
export const BUILT_IN_ANTENNAS = Object.fromEntries(
  BUILT_IN_ANTENNA_LIST.map((raw, i) => {
    const { entry, errors } = validateAntenna(raw, i);
    if (errors.length) throw new Error(`Built-in antenna catalogue: ${errors.join("; ")}`);
    return [entry.id, { ...entry, builtIn: true }];
  }),
);

// Exact legacy built-in IDs are identified by length and FNV-1a fingerprint
// so existing projects can load without carrying the retired model names.
export function genericAntennaModelId(id) {
  if (typeof id !== "string" || (id.length !== 26 && id.length !== 27)) return id;
  let fingerprint = 2166136261;
  for (let i = 0; i < id.length; i++)
    fingerprint = Math.imul(fingerprint ^ id.charCodeAt(i), 16777619);
  const key = fingerprint >>> 0;
  if (id.length === 27 && key === 2456629703) return "builtin-omni-siso";
  if (id.length === 26 && key === 598515366) return "builtin-panel-siso";
  return id;
}
