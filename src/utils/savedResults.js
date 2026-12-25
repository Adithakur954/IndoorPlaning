// A project keeps the latest prediction and optimisation comparison (all bands):
// references in plan.savedResults, not the map data itself.
// The data stays in the simulation service's data folder; a new run replaces the
// reference and the service's files for the old one.
import { deleteJob } from "../services/maintenance.js";
import { genericAntennaModelId } from "../infra/cellular/builtInAntennas.js";

// Everything about the plan that changes a Wi-Fi simulation. A saved result
// whose fingerprint differs from the current plan is out of date. Cellular
// antennas are not part of it: they are not in the Wi-Fi scene.
export const planStamp = (plan) =>
  JSON.stringify([
    plan.floors,
    plan.rooms,
    plan.boundaries,
    plan.doors,
    plan.windows,
    plan.interiorWalls,
    // `radios` only remembers an AP's settings on the bands it is not on now (bandVariants.js switchWifiBand)
    (plan.sources || []).filter((s) => s.kind !== "cellular" && s.kind !== "das").map(({ radios, ...s }) => s), // eslint-disable-line no-unused-vars
    plan.wallTypes,
    plan.wallThickness,
    plan.materialOverrides,
    ...(plan.rf?.predictionArea ? [plan.rf.predictionArea,
      plan.rf.predictionArea.scope === "current" ? plan.selectedFloorId : null] : []),
  ]);

// The building only (no access points): what every band's result depends on.
export const buildingStamp = (plan) =>
  JSON.stringify([
    plan.floors,
    plan.rooms,
    plan.boundaries,
    plan.doors,
    plan.windows,
    plan.interiorWalls,
    plan.wallTypes,
    plan.wallThickness,
    plan.materialOverrides,
  ]);

export const cellularStamp = (plan, request) => JSON.stringify([buildingStamp(plan), request || null]);

function comparableCellularInput(input) {
  // labels and a combiner's input count (the cables already say what is connected) do not change the signal
  const omitCatalogueLabels = ({ name, model, vendor, manufacturer, source, inputs, ...fields }) => fields;
  const antennify = (items, convert = (value) => value) => {
    const entries = Object.entries(items || {}).map(([id, value]) => [genericAntennaModelId(id), convert(value)]);
    if (new Set(entries.map(([id]) => id)).size !== entries.length) throw Error("Ambiguous antenna IDs");
    return Object.fromEntries(entries);
  };
  // Only what the design uses changes a prediction: a part or antenna model
  // added to the catalogue (or to the optimiser's allowed list) does not.
  const usedParts = new Set([
    ...input.network.sources.flatMap((node) => [node.partId, node.antennaModelId]),
    ...(input.network.cables || []).map((cable) => cable.cableId),
    input.defaultModel,
  ].filter(Boolean));
  const used = (items) => Object.fromEntries(Object.entries(items || {}).filter(([id]) => usedParts.has(id)));
  const { antennas: allAntennas, connector, ...groups } = input.catalogue;
  const antennas = used(allAntennas);
  // the floors a run predicted are not a design input: which floors have a map is kept with the run (runFloors.js)
  const { policy, floorIds, ...rest } = input; // eslint-disable-line no-unused-vars
  return {
    ...rest,
    // a band's map colours (RSRP legend) and its display name do not change the signal: recolouring
    // the legend must not make the prediction out of date (it was then left out of reports and the 3D export)
    ...(Array.isArray(rest.carriers) && {
      carriers: rest.carriers.map(({ rsrpLegend, name, ...band }) => band), // eslint-disable-line no-unused-vars
    }),
    catalogue: {
      ...Object.fromEntries(Object.entries(groups).map(([group, parts]) =>
        [group, Object.fromEntries(Object.entries(used(parts)).map(([id, part]) => [id, omitCatalogueLabels(part)]))])),
      antennas: antennify(antennas, (part) => {
        const fields = { ...omitCatalogueLabels(part), id: genericAntennaModelId(part.id) };
        // The current RT request uses a vertical array for these built-ins;
        // their catalogue polarization label never reaches the solver.
        if (part.builtIn && ["builtin-omni-siso", "builtin-panel-siso"].includes(fields.id)) delete fields.polarization;
        return fields;
      }),
      connector: connector && omitCatalogueLabels(connector),
    },
    defaultModel: genericAntennaModelId(input.defaultModel),
    gains: Object.fromEntries(Object.entries(input.gains).map(([carrier, values]) => [carrier, antennify(used(values))])),
    network: {
      ...input.network,
      // a BTS's equipment record and radio units, and port names/notes, are documentation, not RF inputs
      // eslint-disable-next-line no-unused-vars
      sources: input.network.sources.map(({ name, originalName, radioUnits, bts, portSettings, rfPorts, ...node }) => Object.hasOwn(node, "antennaModelId")
        ? { ...node, antennaModelId: genericAntennaModelId(node.antennaModelId) } : node),
    },
    profile: { ...input.profile, patterns: antennify(used(input.profile.patterns), ({ model, ...pattern }) => pattern) },
  };
}

// A catalogue display rename or the built-in antenna ID migration can leave a
// saved grid current. Everything else, including numeric RF inputs, stays in
// the comparison. Unknown stamp formats retain the exact-match policy.
export function cellularStampMatches(saved, current) {
  if (!saved || !current) return false;
  if (saved === current) return true;
  try {
    const [savedBuilding, savedInput] = JSON.parse(saved);
    const [currentBuilding, currentInput] = JSON.parse(current);
    if (typeof savedBuilding !== "string" || savedBuilding !== currentBuilding) return false;
    const stable = (input) => JSON.stringify(comparableCellularInput(input), (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]])) : value);
    return stable(savedInput) === stable(currentInput);
  } catch {
    return false;
  }
}

// What ONE band's optimisation depends on: the building and that band's own APs. Another band's APs do not
// change it (applying the 2.4 GHz result leaves the 5 GHz result valid), and neither do the APs an Apply of
// the optimiser added (origin "optimized"): applying a result does not make that result out of date.
export const bandStamp = (plan, band) =>
  JSON.stringify([
    buildingStamp(plan),
    (plan.sources || [])
      .filter((s) => s.kind === "wifi" && String(s.band ?? "") === String(band) && s.origin !== "optimized")
      .map((s) => [s.id, s.floorId, s.x, s.z, s.heightM, s.txPowerDbm, s.antennaGainDbi, s.freqMHz, s.channel, s.bandwidthMHz]),
  ]);

// Points the project at the new run and removes the old run's files.
export const savedJobIds = (reference) => [...new Set([
  ...(typeof reference === "string" ? [reference] : [reference?.jobId]),
  ...Object.values(reference?.runs || {}).map((run) => run.jobId),
  ...Object.values(reference?.runs || {}).flatMap((run) => (run.floors || []).map((floor) => floor.jobId)),
].filter(Boolean))];

export function replaceSavedResult(mutate, slot, reference, previousReference) {
  mutate((p) => ({
    ...p,
    savedResults: { ...(p.savedResults || {}), [slot]: reference },
  }));
  const keep = new Set(savedJobIds(reference));
  for (const id of savedJobIds(previousReference))
    if (!keep.has(id)) deleteJob(id).catch(() => {});
}

// "The saved result is gone" (deleted, cleaned up) versus "the service is down".
export const isMissingResult = (error) =>
  /unknown|not found|no longer/i.test(error?.message || "");

export const timeLabel = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString();
};
