// Cellular (IBS/DAS) panel of the editor: carriers, sectors, antenna models,
// the selected antenna and the RSRP / SINR prediction. Everything here edits
// plan.cellular and the cellular antennas only; Wi-Fi APs, the Wi-Fi prediction
// and the optimiser are never touched.
import { askConfirm } from "../ui/confirmDialog.jsx";
import React, { useEffect, useRef, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import { timeLabel } from "../../utils/savedResults.js";
import {
  BANDS,
  bandwidthsFor,
  BAND_PRESETS,
  carrierLabel,
  carrierProblems,
  generation,
  presetCarrierFields,
  presetOf,
  subcarrierSpacingsFor,
} from "../../infra/cellular/bands.js";
import { bandEntry, bandProblems, patternFileFor } from "../../infra/cellular/antennaPattern.js";
import { BUILT_IN_ANTENNAS } from "../../infra/cellular/builtInAntennas.js";
import { parseCatalogue, validateAntenna } from "../../infra/cellular/catalogueImport.js";
import { patternChoiceRows } from "../../infra/cellular/patternUpload.js";
import { PatternChoiceList } from "./AntennaPatternView.jsx";
import FloorPicker from "./FloorPicker.jsx";
import { openAntennaSetup } from "./antennaSetup.js";
import { designPlanNotices } from "../../infra/cellular/designPlanView.js";
import { AntennaFeed, InstallationFloorField, LockField } from "./DasInspector.jsx";
import { BUILDING_EQUIPMENT_NAMES } from "../../infra/cellular/equipmentNames.js";
import DasOptimizer from "./DasOptimizer.jsx";
import EirpOptimizer from "./EirpOptimizer.jsx";
import DesignScenarios from "./DesignScenarios.jsx";
import AutoDasDesign from "./AutoDasDesign.jsx";
import SectorPlan from "./SectorPlan.jsx";
import { usesPortAwareRf } from "../../infra/cellular/rfSignals.js";
import PredictionWorkspace from "./PredictionWorkspace.jsx";
import EquipmentLibraryEditor from "./EquipmentLibraryEditor.jsx";
import { AntennaImportFromProject } from "./AntennaImport.jsx";
import { usePredictionPreflight } from "../../hooks/usePredictionPreflight.js";
import RunBlockers from "./RunBlockers.jsx";
import { buildCellularRequest } from "../../infra/cellular/request.js";
import { cellularContractRequest } from "../../infra/prediction/adapters.js";
import { api } from "../../services/api.js";
import { sourceNetworkLayouts } from "../../infra/cellular/reportNetworkLayout.js";
import { areaConfig, buildAreas } from "../../infra/prediction/areas.js";
import { dasPowers } from "../../infra/cellular/das.js";
import { bandsFromBts } from "../../infra/cellular/radioUnitCarrierLink.js";
import {
  antennaModels,
  cellularAntennas,
  IBWAVE_RECEIVER_PRESET,
  SIMPLE_RSRP_EDGES,
  cellularOf,
  defaultAntennaModel,
  newCarrier,
  newSector,
  predictionFloorIds,
  NR_RSRP_LEGEND,
  RSRP_LEGEND,
  rsrpLegendFor,
} from "../../infra/cellular/model.js";

const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "–");

function HelpPopover({ label, text }) {
  return <InfoPopover ariaLabel={label} description={text} />;
}

// Up to twelve colour-band edges typed as "-105, -95, -85, -75"; applied when the box loses focus.
function EdgesField({ label, edges, onChange }) {
  const [text, setText] = useState(null);
  const apply = () => {
    const next = String(text ?? "")
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(Number);
    if (text !== null && next.length >= 1 && next.length <= 12 && next.every(Number.isFinite))
      onChange([...next].sort((a, b) => a - b));
    setText(null);
  };
  return (
    <label className="field">
      <span>{label}</span>
      <input
        value={text ?? edges.join(", ")}
        onChange={(e) => setText(e.target.value)}
        onBlur={apply}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
    </label>
  );
}

function approvedAntennaModels(c, models) {
  return c.optimizationParts?.mode === "approved"
    ? c.optimizationParts.antennas.map((id) => models[id]).filter(Boolean)
    : [];
}

export function CellularAntennaInspector({ plan, antenna: selected, mutate, cellular, surface = "all" }) {
  const c = cellularOf(plan);
  const models = antennaModels(plan);
  const selectedModel = models[selected.antennaModelId];
  const approvedModels = approvedAntennaModels(c, models);
  const antennaChoices = approvedModels.length
    ? [...approvedModels, ...(selectedModel && !approvedModels.includes(selectedModel) ? [selectedModel] : [])]
    : Object.values(models);
  const carrier = c.carriers.find((item) => item.id === cellular?.carrierId);
  const dasFeed = cellular?.budget;
  const patchAntenna = (patch) => mutate((p) => ({
    ...p,
    sources: p.sources.map((source) => source.id === selected.id ? { ...source, ...patch } : source),
  }));
  const modelFields = <>
      {plan.equipmentNaming === BUILDING_EQUIPMENT_NAMES
        ? <span className="ribbon-property-value">{selected.name}</span>
        : <Field commit={surface === "ribbon"} label="Name" value={selected.name} onChange={(v) => patchAntenna({ name: v })} />}
      <Field commit={surface === "ribbon"}
        label="Antenna model"
        value={selected.antennaModelId || ""}
        options={antennaChoices.map((m) => m.id)}
        optionLabels={Object.fromEntries(antennaChoices.map((m) => [
          m.id, m.model && !m.name.includes(m.model) ? `${m.name} · ${m.model}` : m.name,
        ]))}
        onChange={(v) => patchAntenna({ antennaModelId: v })}
      />
  </>;
  const mountingFields = <>
      <Field commit={surface === "ribbon"} label="Mounting height (m)" type="number" value={selected.heightM ?? ""}
        onChange={(v) => patchAntenna({ heightM: Number(v) })} />
      {selectedModel?.type !== "omni" && (
        <Field commit={surface === "ribbon"} label="Mounting" value={selected.mount || "wall"} options={["wall", "ceiling"]}
          optionLabels={{ wall: "Wall (faces the azimuth)", ceiling: "Ceiling (faces down)" }}
          onChange={(v) => patchAntenna({ mount: v })} />
      )}
      {selectedModel?.type !== "omni" && (selected.mount || "wall") === "wall" && (
        <Field commit={surface === "ribbon"} label="Azimuth (deg)" type="number" value={selected.azimuthDeg ?? 0}
          onChange={(v) => patchAntenna({ azimuthDeg: Number(v) })} />
      )}
      <Field commit={surface === "ribbon"} label="Downtilt (deg)" type="number" value={selected.downtiltDeg ?? 0}
        onChange={(v) => patchAntenna({ downtiltDeg: Number(v) })} />
  </>;
  if (surface === "ribbon") return <>{modelFields}{mountingFields}</>;
  return (
    <div className="inspector-fields">
      {selectedModel && (
        <p className="hint">
          <strong>{selectedModel.model || selectedModel.name}</strong>
          {(selectedModel.manufacturer || selectedModel.vendor) && ` \u00b7 ${selectedModel.manufacturer || selectedModel.vendor}`}
        </p>
      )}
      {surface !== "details" && <>{modelFields}<LockField item={selected} patch={patchAntenna} /></>}
      <Field
        label="Sector"
        value={selected.sectorId || c.sectors[0].id}
        options={c.sectors.map((s) => s.id)}
        optionLabels={Object.fromEntries(c.sectors.map((s) => [s.id, s.name]))}
        onChange={(v) => patchAntenna({ sectorId: v })}
      />
      {dasFeed?.antennas?.[selected.id] ? (
        <AntennaFeed plan={plan} antenna={selected} carrier={carrier} budget={dasFeed} />
      ) : (
        <Field label="Power at the antenna port (dBm)" type="number" value={selected.inputPowerDbm ?? ""}
          onChange={(v) => patchAntenna({ inputPowerDbm: Number(v) })} />
      )}
      <InstallationFloorField plan={plan} item={selected} mutate={mutate} label="Floor" />
      {surface !== "details" && mountingFields}
      {carrier && selectedModel && (
        <p className={bandProblems(selectedModel, carrier.freqMHz).length ? "warn" : "hint"}>
          {bandProblems(selectedModel, carrier.freqMHz)[0] ||
            (patternFileFor(selectedModel, carrier.freqMHz)
              ? `At ${carrier.freqMHz} MHz: measured pattern ${patternFileFor(selectedModel, carrier.freqMHz).file}.`
              : `At ${carrier.freqMHz} MHz: ${bandEntry(selectedModel, carrier.freqMHz).gainDbi} dBi from the datasheet; EIRP ${fmt(
                  (dasFeed?.antennas?.[selected.id]?.powerDbm ?? Number(selected.inputPowerDbm)) +
                    bandEntry(selectedModel, carrier.freqMHz).gainDbi,
                )} dBm.`)}
        </p>
      )}
      {selectedModel && (
        <div className="button-row">
          <span className="hint">
            Pattern: {selectedModel.patternFiles?.length
              ? selectedModel.patternChoice === "default" ? "datasheet (uploaded files not used)" : `uploaded (${selectedModel.patternFiles.length} file${selectedModel.patternFiles.length === 1 ? "" : "s"})`
              : "datasheet (default)"}
          </span>
          <button type="button" onClick={() => openAntennaSetup({ modelId: selected.antennaModelId, tab: "pattern" })}>Antenna pattern…</button>
        </div>
      )}
    </div>
  );
}

// parts "editor": the prediction and the selected antenna (Editor > Cellular);
// parts "network": carriers, sectors, antenna models and settings (Network & RF),
// as Wi-Fi keeps its AP profile in Network & RF and its prediction in the editor.
export { bandsFromBts };

export default function CellularPanel({ plan, mutate, cellular, floorId, selectedSource, setTool, setTab, onOpenSource, onFocusItem = null, onShowItem = null, parts = "editor" }) {
  const editor = parts === "editor";
  const network = parts === "network";
  const c = cellularOf(plan);
  const models = antennaModels(plan);
  const carrier = c.carriers.find((x) => x.id === cellular.carrierId) || null;
  // one RSRP legend for every band and frequency (cellular.settings.rsrpLegend)
  const rsrpLegend = rsrpLegendFor(plan);
  const [catalogueNote, setCatalogueNote] = useState(null);
  const [antennaEdit, setAntennaEdit] = useState(null);
  const [equipmentLibrary, setEquipmentLibrary] = useState([]);
  const catalogueInput = useRef(null);
  // Run pressed while a model's uploaded pattern has no choice yet: "one" | "all"
  const [askPatterns, setAskPatterns] = useState(null);
  const [patternAnswers, setPatternAnswers] = useState({});
  // the editor panel shows Prediction or Optimise (tabs at its top)
  // the tab and optimisation stay as they were while a part's properties are open (kept by the hook)
  const [localView, setLocalView] = useState("prediction");
  const view = cellular.panelUi?.view || localView;
  const setView = (v) => (cellular.setPanelUi ? cellular.setPanelUi((u) => ({ ...u, view: v })) : setLocalView(v));
  // Optimise › which optimisation (each has its own inputs and result)
  const [localOptimise, setLocalOptimise] = useState("eirp");
  const optimise = cellular.panelUi?.optimise || localOptimise;
  const setOptimise = (v) => (cellular.setPanelUi ? cellular.setPanelUi((u) => ({ ...u, optimise: v })) : setLocalOptimise(v));
  // opened again (Prediction button): the Prediction tab, unless "Back to the Fix EIRP results" asked for Optimise
  useEffect(() => {
    if (!cellular.setPanelUi) return;
    cellular.setPanelUi((u) => (u.resume ? { ...u, resume: false } : { ...u, view: "prediction" }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!network) return;
    const controller = new AbortController();
    api("/equipment", { signal: controller.signal }).then(setEquipmentLibrary).catch((error) => {
      if (!controller.signal.aborted) setCatalogueNote({ error: `Equipment library unavailable: ${error.message}` });
    });
    return () => controller.abort();
  }, [network]);

  const setCellular = (fn) =>
    mutate((p) => {
      const cur = cellularOf(p);
      return { ...p, cellular: fn(cur) };
    });
  const compatibleEquipmentPlan = (candidatePlan) => {
    const sourceNodes = candidatePlan.sources.filter((node) => node.kind === "das" || node.kind === "cellular");
    const graph = sourceNetworkLayouts(sourceNodes, cellularOf(candidatePlan).cables);
    const reachable = new Set(graph.layouts.flatMap((layout) => layout.terminals.filter((node) => node.kind === "cellular").map((node) => node.id)));
    for (const carrier of cellularOf(candidatePlan).carriers) {
      const evaluated = dasPowers(candidatePlan, carrier);
      if (evaluated.errors.length) return evaluated.errors[0];
      // port-aware: a carrier reaches only the antennas its radio units feed; unevaluated feeds are errors above
      if (evaluated.portAware) continue;
      const fed = Object.keys(evaluated.antennas).filter((id) => Number.isFinite(evaluated.antennas[id].powerDbm));
      if (fed.length !== reachable.size) return `${carrier.name || carrier.id}: only ${fed.length} of ${reachable.size} physically reachable antennas have a valid RF feed.`;
    }
    return null;
  };
  const applyGlobalEquipment = (item) => {
    const candidatePlan = structuredClone(plan);
    candidatePlan.cellular = { ...(candidatePlan.cellular || {}), catalogue: { ...(candidatePlan.cellular?.catalogue || {}), [item.category]: { ...(candidatePlan.cellular?.catalogue?.[item.category] || {}), [item.id]: { ...item.spec, libraryId: item.id, libraryRevision: item.revision } } } };
    const issue = compatibleEquipmentPlan(candidatePlan);
    if (issue) { setCatalogueNote({ error: `Cannot apply ${item.spec.name}: ${issue}` }); return; }
    setCellular((current) => ({ ...current, prediction: undefined, catalogue: { ...current.catalogue, [item.category]: { ...current.catalogue[item.category], [item.id]: { ...item.spec, libraryId: item.id, libraryRevision: item.revision } } } }));
    setCatalogueNote({ ok: `${item.spec.name} revision ${item.revision} copied into this project. Existing projects stay pinned to their own revision.` });
  };
  const patchCarrier = (id, patch) =>
    setCellular((cur) => ({ ...cur, carriers: cur.carriers.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
  const patchSettings = (patch) => setCellular((cur) => ({ ...cur, settings: { ...cur.settings, ...patch } }));
  // the legend the user sets applies to all bands: any older legend kept on a band is dropped
  const setRsrpLegend = (legend) =>
    setCellular((cur) => ({
      ...cur,
      settings: { ...cur.settings, rsrpLegend: legend },
      carriers: (cur.carriers || []).map(({ rsrpLegend: _old, ...band }) => band), // eslint-disable-line no-unused-vars
    }));
  // the floors the prediction covers (null: all); unticking "All floors" starts
  // from the floor shown, or the first floor with rooms
  const runFloors = predictionFloorIds(plan);
  // the floors ticked, as the user left them (none ticked is allowed: Run then
  // says to tick one); null when "All floors" is ticked
  const savedFloors = plan.cellular?.settings?.predictionFloorIds;
  const tickedFloors = Array.isArray(savedFloors) && (runFloors || !savedFloors.length)
    ? plan.floors.map((f) => f.id).filter((id) => savedFloors.includes(id))
    : null;
  const noFloorTicked = Boolean(tickedFloors) && tickedFloors.length === 0;
  const firstFloor = plan.floors.some((f) => f.id === plan.selectedFloorId)
    ? plan.selectedFloorId
    : (plan.floors.find((f) => (plan.rooms || []).some((r) => r.floorId === f.id)) || plan.floors[0])?.id;
  // the run as a contract request, for the checks before it is submitted
  // (the run itself covers every floor; areas apply when results are read)
  const preview = React.useMemo(() => {
    if (!carrier || cellular.problems.length) return { request: null, notes: [] };
    const built = buildCellularRequest(plan, carrier.id);
    if (!built.request) return { request: null, notes: [] };
    return {
      request: cellularContractRequest(plan, built.request, { requestId: "preview", areas: buildAreas(plan, areaConfig(plan), null) }),
      notes: built.notes || [],
    };
  }, [plan, carrier, cellular.problems.length]);
  const { caps, report } = usePredictionPreflight(plan, preview.request, preview.notes);

  if (cellular.licensed === false)
    return (
      <div className="inspector-fields">
        <p className="hint">
          The cellular (IBS/DAS) module is not included in your license. Wi-Fi planning is not affected.
        </p>
      </div>
    );

  const allAntennas = cellularAntennas(plan);
  const btsBands = bandsFromBts(plan);
  // the bands "Run prediction" covers: with a BTS, those its radio units send
  const runBands = c.carriers.filter((x) => !btsBands.hasRadioUnits || btsBands.senders.has(x.id));
  const selected = selectedSource?.kind === "cellular" ? selectedSource : null;
  const approvedModels = approvedAntennaModels(c, models);
  const stats = cellular.hasResult ? cellular.statsFor(floorId) : null;
  const unit = cellular.metric === "sinr" ? "dB" : "dBm";
  const receiver = cellular.result?.receiver;

  const addCatalogue = (text, name) => {
    const { antennas, errors } = parseCatalogue(text);
    if (errors.length) {
      setCatalogueNote({ error: `${name} was not imported: ${errors.slice(0, 4).join("; ")}` });
      return;
    }
    setCellular((cur) => ({ ...cur, catalogue: { ...cur.catalogue, antennas: { ...cur.catalogue.antennas, ...antennas } } }));
    setCatalogueNote({ ok: `${Object.keys(antennas).length} antenna models imported from ${name}.` });
  };
  const importCatalogue = async (file) => addCatalogue(await file.text(), file.name);
  const defaultModel = defaultAntennaModel(plan);
  // port powers from the DAS network at the chosen band (antennas without a cable keep their typed power)
  const dasFeed = cellular.budget;
  const addBand = (preset) => {
    const x = { ...newCarrier(), ...presetCarrierFields(preset) };
    setCellular((cur) => ({ ...cur, carriers: [...cur.carriers, x] }));
    cellular.setCarrierId(x.id);
  };
  const patternRows = patternChoiceRows(plan);
  const choiceValues = Object.fromEntries(patternRows.map((r) => [r.id, r.choice || patternAnswers[r.id] || ""]));
  // Run buttons: ask first when an uploaded pattern has no choice yet
  const startRun = (kind) => {
    if (cellular.pendingPatterns?.length) {
      setPatternAnswers(Object.fromEntries(cellular.pendingPatterns.map((r) => [r.id, "uploaded"])));
      setAskPatterns(kind);
      return;
    }
    if (kind === "all") cellular.runAllPredictions();
    else cellular.runPrediction({ volume: kind === "volume" });
  };
  const openAntennaEdit = (model) => setAntennaEdit({
    id: model.id,
    values: {
      name: model.name || "", vendor: model.vendor || "", model: model.model || "",
      type: model.type || "other", polarization: model.polarization || "",
      maxPowerW: model.maxPowerW ?? "", connectorType: model.connectorType || "N",
      vswr: model.vswr ?? "", pimDbc: model.pimDbc ?? "", source: model.source || "",
      bands: structuredClone(model.bands || []),
    },
    error: "",
  });
  const saveAntennaEdit = (model, mode) => {
    const bands = antennaEdit.values.bands;
    const id = mode === "new" ? `custom-ant-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36)}` : model.id;
    const checked = validateAntenna({ ...model, ...antennaEdit.values, bands, id }, 0);
    if (checked.errors.length) { setAntennaEdit((old) => ({ ...old, error: checked.errors.slice(0, 5).join("; ") })); return; }
    const current = c.catalogue.antennas[model.id];
    const next = {
      ...checked.entry,
      ...(model.patternFiles?.length ? { patternFiles: model.patternFiles } : {}),
      ...(mode === "update" && current?.libraryId && { libraryId: current.libraryId, libraryRevision: current.libraryRevision }),
      imported: true,
      revision: mode === "update" ? Number(current?.revision || 0) + 1 : 1,
      updatedAt: new Date().toISOString(),
    };
    setCellular((cur) => ({ ...cur, prediction: undefined, catalogue: { ...cur.catalogue, antennas: { ...cur.catalogue.antennas, [id]: next } } }));
    setAntennaEdit(null);
  };
  // eslint-disable-next-line no-unused-vars
  const useAntennaForProject = ({ patternChoice: _choice, ...model }) => setCellular((cur) => ({
    ...cur, prediction: undefined,
    catalogue: { ...cur.catalogue, antennas: { ...cur.catalogue.antennas, [model.id]: {
      ...model, imported: true, revision: 1, updatedAt: new Date().toISOString(),
    } } },
  }));
  const saveAntennaToLibrary = async (model) => {
    const builtIn = Object.hasOwn(BUILT_IN_ANTENNAS, model.id);
    const libraryId = model.libraryId || (builtIn ? `custom-ant-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36)}` : model.id);
    const checked = validateAntenna({ ...model, ...antennaEdit.values, bands: antennaEdit.values.bands, id: libraryId }, 0);
    if (checked.errors.length) { setAntennaEdit((old) => ({ ...old, error: checked.errors.slice(0, 5).join("; ") })); return; }
    const candidatePlan = structuredClone(plan);
    candidatePlan.cellular = { ...(candidatePlan.cellular || {}), catalogue: { ...(candidatePlan.cellular?.catalogue || {}), antennas: { ...(candidatePlan.cellular?.catalogue?.antennas || {}), [model.id]: checked.entry } } };
    const compatibility = compatibleEquipmentPlan(candidatePlan);
    if (compatibility) { setAntennaEdit((old) => ({ ...old, error: `This revision cannot be applied to the current project: ${compatibility}` })); return; }
    try {
      const result = await api(`/equipment/${encodeURIComponent(libraryId)}`, { method: "PUT", body: JSON.stringify({ category: "antennas", expectedRevision: model.libraryRevision || 0, spec: checked.entry }) });
      setEquipmentLibrary((old) => [...old.filter((item) => item.id !== result.id), result]);
      setCellular((cur) => ({ ...cur, prediction: undefined, catalogue: { ...cur.catalogue, antennas: { ...cur.catalogue.antennas, [result.id]: {
        ...checked.entry,
        ...(model.patternFiles?.length && { patternFiles: model.patternFiles }),
        imported: true, libraryId: result.id, libraryRevision: result.revision,
      } } } }));
      setCatalogueNote({ ok: `${result.spec.name} saved to My Equipment Library, revision ${result.revision}.` });
    } catch (error) { setAntennaEdit((old) => old?.id === model.id ? { ...old, error: error.message } : old); }
  };
  const resetAntennaOverride = (id) => setCellular((cur) => {
    const { [id]: _removed, ...antennas } = cur.catalogue.antennas; // eslint-disable-line no-unused-vars
    return { ...cur, prediction: undefined, catalogue: { ...cur.catalogue, antennas } };
  });

  return (
    <div className="cellular-panel">
      {editor && (<>
      {/* Prediction and Optimise side by side: one at a time */}
      <div className="segmented cellular-view-tabs" role="tablist" aria-label="Prediction or optimise">
        {[["prediction", "Prediction"], ["optimise", "Optimise"]].map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} className={view === id ? "active" : ""} onClick={() => setView(id)}>
            {label}
          </button>
        ))}
      </div>
      {view === "prediction" && (<>
      {/* ---------- prediction ---------- */}
      <section className="inspector-section">
        {!c.carriers.length ? (
          <p className="hint">
            Give the BTS a radio unit with an operator, 4G/5G and a band in its settings to run a prediction.
          </p>
        ) : (
          <div className="inspector-fields">
            <Field
              label={c.carriers.length > 1 ? "Band shown on the map" : "Band"}
              value={cellular.carrierId || ""}
              options={c.carriers.map((x) => x.id)}
              optionLabels={Object.fromEntries(c.carriers.map((x) => [x.id, carrierLabel(x)]))}
              onChange={cellular.setCarrierId}
            />
          </div>
        )}
        {plan.floors.length > 1 && (
          <FloorPicker label="Floors to predict" floors={plan.floors} value={tickedFloors} startWith={firstFloor}
            onChange={(next) => patchSettings({ predictionFloorIds: next })} />
        )}
        {plan.floors.length > 1 && noFloorTicked && <small className="warn" data-no-floor>Tick at least one floor, or All floors, to run the prediction.</small>}
        {cellular.problems.length > 0 && (
          <ul className="warn-list">
            {cellular.problems.slice(0, 6).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <label className="check" title="After you move an antenna, change a cable, a wall or a floor, the prediction of every band already run is calculated again">
          <input type="checkbox" checked={cellular.autoPredict} onChange={(e) => cellular.setAutoPredict(e.target.checked)} />
          Update the prediction automatically
        </label>
        <label className="check">
          <input type="checkbox" checked={cellular.fresh} onChange={(e) => cellular.setFresh(e.target.checked)} />
          Run again even if a saved result exists
        </label>
        {runBands.length > 1 ? (
          <>
            <button
              className="primary"
              type="button"
              onClick={() => startRun("all")}
              disabled={cellular.busy || noFloorTicked}
              title={noFloorTicked ? "Tick at least one floor to predict" : "Predict every band, one after another; each keeps its own map"}
            >
              {cellular.busy ? `${cellular.run.phase}…` : `Run prediction (all ${runBands.length} bands)`}
            </button>
            {!cellular.busy && (
              <button
                type="button"
                className="link-button"
                onClick={() => startRun("one")}
                disabled={!carrier || noFloorTicked || cellular.problems.length > 0 || Boolean(report?.blocking)}
                title={report?.blocking ? "Fix the errors in the checks first" : undefined}
              >
                Only {carrier ? carrierLabel(carrier) : "this band"}
              </button>
            )}
          </>
        ) : (
          <button
            className="primary"
            type="button"
            onClick={() => startRun("one")}
            disabled={cellular.busy || !carrier || noFloorTicked || cellular.problems.length > 0 || Boolean(report?.blocking)}
            title={noFloorTicked ? "Tick at least one floor to predict" : report?.blocking ? "Fix the errors in the checks first" : undefined}
          >
            {cellular.busy ? `${cellular.run.phase}…` : "Run prediction"}
          </button>
        )}
        <button
          type="button"
          onClick={() => startRun("volume")}
          disabled={cellular.busy || !carrier || noFloorTicked || cellular.problems.length > 0 || Boolean(report?.blocking)}
          title="Predict full-height coverage for the selected carrier and floors"
        >
          Run 3D prediction
        </button>
        {askPatterns && cellular.pendingPatterns?.length > 0 && !cellular.busy && (
          <div className="pp-report" role="dialog" aria-label="Choose the antenna patterns for this run">
            <p><strong>Antenna pattern files are uploaded. Which pattern should this run use?</strong></p>
            <PatternChoiceList rows={cellular.pendingPatterns} values={patternAnswers}
              onChange={(id, v) => setPatternAnswers((old) => ({ ...old, [id]: v }))} />
            <div className="button-row">
              <button type="button" className="primary"
                disabled={cellular.pendingPatterns.some((r) => !patternAnswers[r.id])}
                onClick={() => {
                  cellular.choosePatternsAndRun(Object.fromEntries(cellular.pendingPatterns.map((r) => [r.id, patternAnswers[r.id]])), askPatterns);
                  setAskPatterns(null);
                }}>
                Run with these patterns
              </button>
              <button type="button" onClick={() => setAskPatterns(null)}>Cancel</button>
            </div>
          </div>
        )}
        {patternRows.length > 0 && !askPatterns && (
          <details open={cellular.busy || undefined}>
            <summary>Antenna patterns {cellular.busy ? "(locked while the prediction runs)" : ""}</summary>
            <PatternChoiceList rows={patternRows} values={choiceValues} disabled={cellular.busy}
              onChange={(id, v) => v && cellular.setPatternChoice(id, v)} />
            <p className="hint">Each run keeps the patterns it used; changing the choice makes the saved maps out of date.</p>
          </details>
        )}
        {!noFloorTicked && <RunBlockers plan={plan} report={report} mutate={mutate} busy={cellular.busy} onShow={onShowItem}
          onRun={carrier && !cellular.problems.length ? () => startRun(runBands.length > 1 ? "all" : "one") : null} />}
        {cellular.busy && <button type="button" onClick={cellular.cancelPrediction}>Cancel run</button>}
        {cellular.run?.error && <p className="error">{cellular.run.error}</p>}
        {cellular.note && <p className="warn">{cellular.note}</p>}
        {cellular.run?.notes?.map((n) => (
          <p className="hint" key={n}>
            {n}
          </p>
        ))}
        {cellular.hasResult && (
          <>
            <div className="button-row">
              <button type="button" onClick={() => cellular.setShow(!cellular.show)}>
                {cellular.show ? "Hide map" : "Show map"}
              </button>
              {cellular.hasSavedResult && <button type="button" title="Delete the saved prediction of every band on every floor (to clear some bands or one floor: floor Properties › Clear prediction)"
                onClick={async () => {
                  if (await askConfirm("Delete the saved prediction of every band on every floor? To clear only some bands or one floor, use the floor's Properties › Clear prediction.", { title: "Clear all bands", confirmLabel: "Clear all bands", danger: true })) cellular.deleteResults();
                }}>
                Clear all bands
              </button>}
            </div>
            {cellular.stale && !cellular.busy && (
              <p className="warn">
                {cellular.autoPredict && !cellular.run?.error
                  ? "The design changed: the prediction is being updated."
                  : "The plan or prediction inputs changed since this run. Run the prediction again."}
              </p>
            )}
            <p className="hint">
              {carrier ? carrierLabel(carrier) : ""} {cellular.comparisonView
                ? `· ${cellular.comparisonView === "manual" ? "Manual" : "Optimized"} comparison`
                : `· run ${timeLabel(cellular.finishedAt)}`}
              {cellular.result?.backend?.device ? ` · ${cellular.result.backend.device.toUpperCase()}` : ""}
            </p>
            {cellular.patternsUsed?.length > 0 && (
              <p className="hint" data-run-patterns>
                Antenna patterns in this run: {cellular.patternsUsed.map((x) => `${x.model} — ${x.source === "uploaded" ? x.text.replace(/^pattern file /, "uploaded ") : "datasheet (default)"}`).join("; ")}
              </p>
            )}
            {receiver && (receiver.antennaGainDbi !== 0 || receiver.bodyLossDb !== 0) && (
              <p className="hint">Handset gain {fmt(receiver.antennaGainDbi)} dBi · body loss {fmt(receiver.bodyLossDb)} dB</p>
            )}
            {stats ? (
              <table className="mini-table">
                <tbody>
                  <tr>
                    <th>This floor</th>
                    <td>{fmt(stats.areaM2.evaluated)} m² evaluated ({stats.cells} cells)</td>
                  </tr>
                  <tr>
                    <th>
                      At or above {cellular.threshold} {unit}
                    </th>
                    <td>{fmt(stats.coveredPct)} %</td>
                  </tr>
                  <tr>
                    <th>Median</th>
                    <td>
                      {fmt(stats.median)} {unit}
                    </td>
                  </tr>
                  <tr>
                    <th>Lowest / highest</th>
                    <td>
                      {fmt(stats.min)} / {fmt(stats.max)} {unit}
                    </td>
                  </tr>
                </tbody>
              </table>
            ) : (
              <p className="hint">No result for this floor (no rooms, or the floor was not in the run).</p>
            )}
            <details>
              <summary>How it is calculated</summary>
              <ul className="hint">
                {stats?.policy && <li>{stats.policy}</li>}
                {(cellular.result?.assumptions || []).map((a) => (
                  <li key={a}>{a}</li>
                ))}
                {Object.values(cellular.result?.patterns || {}).map((p) => (
                  <li key={`${p.model}${p.source}`}>
                    {p.model}: {p.source}
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}
      </section>

        {cellular.history.length > 0 && <details className="inspector-section prediction-history">
          <summary>Cellular prediction history ({cellular.history.length})</summary>
          <Field label="Keep snapshots" value={plan.rf?.predictionHistoryLimit ?? 20} options={["5", "10", "20", "50", "100"]}
            optionLabels={{ 5: "5", 10: "10", 20: "20", 50: "50", 100: "100" }}
            onChange={(value) => mutate((p) => ({ ...p, rf: { ...(p.rf || {}), predictionHistoryLimit: Number(value) } }))} />
          <ul className="history-list">
            {cellular.history.map((entry) => {
              const item = cellular.carriers.find((candidate) => candidate.id === entry.carrierId);
              return <li key={entry.id}>
                <span>{item ? carrierLabel(item) : entry.carrierId} · {timeLabel(entry.finishedAt)}{entry.modelVersion ? ` · model ${entry.modelVersion}` : ""}</span>
                <button type="button" onClick={() => cellular.loadHistorySnapshot(entry)}>Show</button>
                {cellular.hasSavedResult && entry.carrierId === cellular.carrierId && entry.jobId !== plan.savedResults?.cellular?.runs?.[entry.carrierId]?.jobId &&
                  <button type="button" onClick={() => cellular.compareHistorySnapshot(entry)} title="Show the saved current run minus this run on the map">Compare</button>}
                <button type="button" onClick={() => cellular.deleteHistorySnapshot(entry)}>Delete</button>
              </li>;
            })}
          </ul>
          {cellular.comparingHistory && (() => {
            const d = cellular.differenceFor(floorId);
            return <div className="history-difference" role="status">
              <strong>Current minus run of {timeLabel(cellular.comparingHistory.finishedAt)} ({cellular.metric === "sinr" ? "SINR" : "RSRP"}, dB)</strong>
              {d?.compatible ? <table className="mini-table"><tbody>
                <tr><th>Improved ≥ {d.significantDb} dB</th><td>{fmt(d.areaM2.improved)} m²</td></tr>
                <tr><th>Degraded ≥ {d.significantDb} dB</th><td>{fmt(d.areaM2.degraded)} m²</td></tr>
                <tr><th>Unchanged</th><td>{fmt(d.areaM2.unchanged)} m²</td></tr>
                <tr><th>Gained / lost signal</th><td>{fmt(d.areaM2.gained)} / {fmt(d.areaM2.lost)} m²</td></tr>
                <tr><th>Median change (P10 / P90)</th><td>{fmt(d.median)} dB ({fmt(d.p10)} / {fmt(d.p90)})</td></tr>
              </tbody></table> : <p className="hint">These runs cannot be compared cell by cell: {(d?.reasons || ["no data"]).join(", ")}.</p>}
              <button type="button" onClick={cellular.stopHistoryComparison}>Stop comparing</button>
            </div>;
          })()}
          <small className="hint">Snapshots retain the service map while their history entry exists. Deleting a snapshot also removes its saved project reference.</small>
        </details>}

      {/* the DAS network's real problems (not the default route height note) */}
      {(() => {
        const notices = designPlanNotices({ warnings: dasFeed?.warnings || [] });
        const problems = [...(dasFeed?.errors || []), ...(cellular.budgetError ? [cellular.budgetError] : []), ...notices.problems];
        return problems.length > 0 && (
          <section className="inspector-section">
            {problems.map((w) => <p key={w} className="warn">{w}</p>)}
          </section>
        );
      })()}
      </>)}

      {/* ---------- optimise: one menu, one optimisation at a time ---------- */}
      {view === "optimise" && (
      <section className="inspector-section" data-optimise>
        <div className="inspector-fields">
          <Field
            label="What to optimise"
            value={optimise}
            options={["eirp", "auto", "area", "sectors"]}
            optionLabels={{ eirp: "Fix EIRP (existing design)", auto: "Automatic DAS Design", area: "Design DAS for an area", sectors: "Sectors & combiner (capacity)" }}
            description={optimise === "eirp"
              ? "Raises the antennas below the minimum EIRP with the fewest equipment changes, for every band the BTS sends; nothing is lowered. Or keeps every antenna inside a min–max range. Locked parts and cables are kept."
              : optimise === "auto"
              ? "Places the antennas, splitters, couplers and cables of this floor for the coverage and minimum EIRP you type."
              : optimise === "sectors"
              ? "How many BTS sectors the building needs for its users, which floors each serves and which combiner output feeds them."
              : "Designs the DAS for a selected coverage area using the configured antennas, cables and passive equipment."}
            onChange={setOptimise}
          />
        </div>
        {optimise === "eirp" && <EirpOptimizer plan={plan} mutate={mutate} floorId={floorId} cellular={cellular} onFocusItem={onFocusItem} />}
        {optimise === "auto" && <AutoDasDesign plan={plan} mutate={mutate} floorId={floorId} cellular={cellular} onShowItem={onShowItem} />}
        {optimise === "area" && (usesPortAwareRf(plan)
          ? <p className="hint">Designing an area is not available yet for a BTS fed from radio unit ports. Use Fix EIRP to tune the existing design.</p>
          : <DasOptimizer plan={plan} floorId={floorId} cellular={cellular} setCellular={setCellular} />)}
        {optimise === "sectors" && <SectorPlan plan={plan} mutate={mutate} />}
        <DesignScenarios plan={plan} mutate={mutate} cellular={cellular} />
      </section>
      )}

      {selected && (
        <section className="inspector-section">
          <CellularAntennaInspector plan={plan} antenna={selected} mutate={mutate} cellular={cellular} />
        </section>
      )}
      </>)}
      {network && (<>

      {btsBands.hasRadioUnits ? (
      /* ---------- bands come from the BTS radio units (one place to enter them) ---------- */
      <section className="inspector-section" data-bands-from-bts>
        <h4>Bands</h4>
        <p className="hint">
          Set by the radio units in the BTS: operator, 4G/5G, band and power are entered there once. The
          prediction runs every band listed here; antenna power comes from the BTS through the DAS.
        </p>
        <ul className="band-summary">
          {c.carriers.filter((x) => btsBands.senders.has(x.id)).map((x) => {
            const from = btsBands.senders.get(x.id);
            return (
              <li key={x.id} className="band-summary-item">
                <div>
                  <strong>{carrierLabel(x)}</strong>
                  <small className="hint" style={{ display: "block" }}>
                    {generation(x.technology)} {x.band} · {x.freqMHz} MHz · {x.bandwidthMHz} MHz wide · sent by{" "}
                    {from.map(({ part, unit }) => `${part.name || "BTS"} › ${unit.name || "radio unit"}`).join(", ")}
                  </small>
                </div>
                {onOpenSource && (
                  <button type="button" onClick={() => onOpenSource(from[0].part)}>
                    Edit in {from[0].part.name || "BTS"}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {!c.carriers.some((x) => btsBands.senders.has(x.id)) && (
          <p className="warn">No radio unit sends a band yet: give each radio unit an operator, 4G/5G and a band.</p>
        )}
        {c.carriers.filter((x) => !btsBands.senders.has(x.id)).map((x) => (
          <div className="inline-row" key={x.id}>
            <small className="warn">{carrierLabel(x)}: no radio unit sends it, so it is not predicted from the BTS.</small>
            <button
              type="button"
              className="danger-text"
              onClick={() => setCellular((cur) => ({ ...cur, carriers: cur.carriers.filter((y) => y.id !== x.id) }))}
            >
              Remove
            </button>
          </div>
        ))}
      </section>
      ) : (
      /* ---------- bands typed here (no BTS yet), like Wi-Fi's 2.4 / 5 / 6 GHz ---------- */
      <section className="inspector-section">
        <h4>Bands</h4>
        <p className="hint">No BTS with radio units yet: bands entered here give a quick estimate. Once a BTS is placed, its radio units set the bands.</p>
        <div className="segmented" role="group" aria-label="Bands">
          {BAND_PRESETS.map((p) => {
            const x = c.carriers.find((y) => presetOf(y)?.mhz === p.mhz);
            return (
              <button
                key={p.mhz}
                type="button"
                className={x && x.id === carrier?.id ? "active" : ""}
                title={x ? carrierLabel(x) : `Add the ${p.mhz} MHz band`}
                onClick={() => (x ? cellular.setCarrierId(x.id) : addBand(p))}
              >
                {x ? p.mhz : `+ ${p.mhz}`}
              </button>
            );
          })}
          {c.carriers
            .filter((y) => !presetOf(y))
            .map((y) => (
              <button
                key={y.id}
                type="button"
                className={y.id === carrier?.id ? "active" : ""}
                onClick={() => cellular.setCarrierId(y.id)}
              >
                {y.freqMHz}
              </button>
            ))}
        </div>
        {!carrier ? (
          <p className="hint">Click each band the building needs, e.g. 700, 2300 and 3500 MHz.</p>
        ) : (
          (() => {
            const preset = presetOf(carrier);
            const info = BANDS[carrier.technology]?.[carrier.band];
            const problems = carrierProblems(carrier);
            return (
              <>
                {preset && (
                  <div className="segmented" role="group" aria-label="Technology">
                    {["LTE", "NR"].map((t) => (
                      <button
                        key={t}
                        type="button"
                        className={carrier.technology === t ? "active" : ""}
                        onClick={() => carrier.technology !== t && patchCarrier(carrier.id, presetCarrierFields(preset, t))}
                      >
                        {generation(t)} ({t})
                      </button>
                    ))}
                  </div>
                )}
                <div className="inspector-fields">
                  <Field
                    label="Operator"
                    value={carrier.operator || ""}
                    onChange={(v) => patchCarrier(carrier.id, { operator: v })}
                  />
                  <Field
                    label="Bandwidth (MHz)"
                    value={String(carrier.bandwidthMHz)}
                    options={bandwidthsFor(carrier.technology, carrier.scsKHz || 30).map(String)}
                    onChange={(v) => patchCarrier(carrier.id, { bandwidthMHz: Number(v) })}
                  />
                  <Field
                    label="Frequency (MHz)"
                    type="number"
                    value={carrier.freqMHz}
                    onChange={(v) => patchCarrier(carrier.id, { freqMHz: Number(v) })}
                  />
                  {carrier.technology === "NR" && (
                    <Field
                      label="Subcarrier spacing (kHz)"
                      value={String(carrier.scsKHz || 30)}
                      options={subcarrierSpacingsFor("NR").map(String)}
                      onChange={(v) => patchCarrier(carrier.id, { scsKHz: Number(v) })}
                    />
                  )}
                </div>
                {info && (
                  <small className="hint">
                    3GPP band {carrier.band} · {info.duplex} · downlink {info.dl[0]}-{info.dl[1]} MHz
                  </small>
                )}
                {c.sectors.length > 1 && (
                  <fieldset className="checks">
                    <legend>Sent by</legend>
                    {c.sectors.map((s) => {
                      const on = !Array.isArray(carrier.sectorIds) || carrier.sectorIds.includes(s.id);
                      return (
                        <label key={s.id} className="check">
                          <input
                            type="checkbox"
                            checked={on}
                            onChange={(e) => {
                              const now = Array.isArray(carrier.sectorIds) ? carrier.sectorIds : c.sectors.map((y) => y.id);
                              const next = e.target.checked ? [...now, s.id] : now.filter((id) => id !== s.id);
                              patchCarrier(carrier.id, { sectorIds: next.length === c.sectors.length ? null : next });
                            }}
                          />
                          {s.name}
                        </label>
                      );
                    })}
                  </fieldset>
                )}
                {problems.length > 0 && <p className="warn">{problems.join(" ")}</p>}
                <button
                  type="button"
                  className="danger-text"
                  onClick={() => setCellular((cur) => ({ ...cur, carriers: cur.carriers.filter((y) => y.id !== carrier.id) }))}
                >
                  Remove {preset ? `${preset.mhz} MHz` : "this"} band
                </button>
              </>
            );
          })()
        )}
      </section>
      )}

      {/* ---------- antenna for new antennas: ceiling or wall ---------- */}
      <section className="inspector-section">
        <h4>Antenna</h4>
        <div className="segmented" role="group" aria-label="Antenna type">
          {[
            ["omni", "Ceiling (omni)"],
            ["panel", "Wall (panel)"],
          ].map(([type, label]) => {
            const m = approvedModels.length
              ? approvedModels.find((x) => x.type === type)
              : Object.values(models).find((x) => Object.hasOwn(BUILT_IN_ANTENNAS, x.id) && x.type === type);
            if (!m) return null;
            return (
              <button
                key={type}
                type="button"
                className={defaultModel?.id === m.id ? "active" : ""}
                title={m.model || m.name}
                onClick={() => patchSettings({ defaultAntennaModelId: m.id })}
              >
                {label}
              </button>
            );
          })}
        </div>
        {defaultModel && (
          <p className="hint">
            <strong>{defaultModel.name}</strong>
            {defaultModel.vendor ? ` · ${defaultModel.vendor}` : ""}
            {defaultModel.model && !defaultModel.name.includes(defaultModel.model) ? ` ${defaultModel.model}` : ""}
            <br />
            {(() => {
              if (carrier) {
                const row = bandEntry(defaultModel, carrier.freqMHz);
                return row
                  ? `At ${carrierLabel(carrier)}: ${row.gainDbi} dBi, beam ${row.hBeamwidthDeg}° × ${row.vBeamwidthDeg}°`
                  : `Its datasheet has no row for ${carrier.freqMHz} MHz: choose another antenna or band.`;
              }
              return BAND_PRESETS.map((p) => {
                const row = bandEntry(defaultModel, presetCarrierFields(p).freqMHz);
                return row ? `${p.mhz}: ${row.gainDbi} dBi` : null;
              })
                .filter(Boolean)
                .join(" · ");
            })()}
          </p>
        )}
        <div className="inspector-fields">
          {!btsBands.hasRadioUnits && (
            <Field
              label="Port power (dBm)"
              type="number"
              value={c.settings.defaultAntennaPowerDbm}
              onChange={(v) => patchSettings({ defaultAntennaPowerDbm: Number(v) })}
            />
          )}
          <Field
            label="Height (m)"
            type="number"
            value={plan.rf?.newCellHeightM ?? 3}
            onChange={(v) => mutate((p) => ({ ...p, rf: { ...p.rf, newCellHeightM: Number(v) } }))}
          />
        </div>
        <p className="hint">
          For each new antenna you place; each one can be changed in the editor.
          {btsBands.hasRadioUnits && " Its power is calculated from the BTS through the cables and splitters."}
        </p>
        <div className="button-row">
          <button
            type="button"
            disabled={!allAntennas.length || !defaultModel}
            title={btsBands.hasRadioUnits ? "Give every placed antenna this type and height" : "Give every placed antenna this type, port power and height"}
            onClick={async () => {
              const power = Number(c.settings.defaultAntennaPowerDbm);
              const height = Number(plan.rf?.newCellHeightM ?? 3);
              const withPower = !btsBands.hasRadioUnits;
              if (
                !await askConfirm(
                  `Set all ${allAntennas.length} antennas to ${defaultModel.name}${withPower ? `, ${power} dBm port power` : ""} and ${height} m height? ` +
                    "Values typed on single antennas are replaced.",
                )
              )
                return;
              mutate((p) => ({
                ...p,
                sources: p.sources.map((s) =>
                  s.kind === "cellular"
                    ? {
                        ...s,
                        antennaModelId: defaultModel.id,
                        mount: defaultModel.type === "panel" ? "wall" : "ceiling",
                        ...(withPower && { inputPowerDbm: power }),
                        heightM: height,
                      }
                    : s,
                ),
              }));
            }}
          >
            Apply to existing antennas ({allAntennas.length})
          </button>
        </div>
      </section>

      {/* ---------- advanced ---------- */}
      <details className="inspector-section">
        <summary>Advanced: sectors, antenna datasheets, prediction settings</summary>
      {/* ---------- sectors ---------- */}
      <section className="inspector-section">
        <h4>Sectors</h4>
        {c.sectors.map((s) => (
          <div className="inline-row" key={s.id}>
            <Field
              label={`${allAntennas.filter((a) => (a.sectorId || c.sectors[0].id) === s.id).length} antennas`}
              value={s.name}
              onChange={(v) =>
                setCellular((cur) => ({ ...cur, sectors: cur.sectors.map((y) => (y.id === s.id ? { ...y, name: v } : y)) }))
              }
            />
            {c.sectors.length > 1 && (
              <button
                type="button"
                className="danger"
                title="Remove; its antennas move to the first remaining sector"
                onClick={() =>
                  mutate((p) => {
                    const cur = cellularOf(p);
                    const left = cur.sectors.filter((y) => y.id !== s.id);
                    return {
                      ...p,
                      cellular: {
                        ...cur,
                        sectors: left,
                        carriers: cur.carriers.map((x) =>
                          Array.isArray(x.sectorIds) ? { ...x, sectorIds: x.sectorIds.filter((id) => id !== s.id) } : x,
                        ),
                      },
                      sources: p.sources.map((a) =>
                        a.kind === "cellular" && a.sectorId === s.id ? { ...a, sectorId: left[0].id } : a,
                      ),
                    };
                  })
                }
              >
                ✕
              </button>
            )}
          </div>
        ))}
        <button type="button" onClick={() => setCellular((cur) => ({ ...cur, sectors: [...cur.sectors, newSector(cur.sectors)] }))}>
          Add sector
        </button>
      </section>

      {/* ---------- antenna models ---------- */}
      <section className="inspector-section">
        <h4>Antenna datasheets</h4>
        <p className="hint">
          One pattern per antenna, with a row per band; the prediction uses the row of the band's frequency. Upload the
          vendor's measured pattern (.msi, or a .zip of .msi files, one per frequency) to an antenna model: the
          prediction then asks whether to use the uploaded pattern or the datasheet (default).
        </p>
        <input
          ref={catalogueInput}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            if (e.target.files[0]) importCatalogue(e.target.files[0]);
            e.target.value = "";
          }}
        />
        <button type="button" onClick={() => catalogueInput.current?.click()}>
          Import another vendor's catalogue…
        </button>
        {catalogueNote?.error && <p className="error">{catalogueNote.error}</p>}
        {catalogueNote?.ok && <p className="hint">{catalogueNote.ok}</p>}
        <details className="antenna-import-from-project">
          <summary>Import antenna models from another project</summary>
          <AntennaImportFromProject plan={plan} mutate={mutate} locked={Boolean(cellular.busy)} />
        </details>
        <details className="equipment-library"><summary>My Equipment Library ({equipmentLibrary.length} items)</summary><EquipmentLibraryEditor items={equipmentLibrary} onSaved={(item) => setEquipmentLibrary((old) => [...old.filter((current) => current.id !== item.id), item])} onApply={applyGlobalEquipment} onError={(message) => setCatalogueNote({ error: message })} />{equipmentLibrary.filter((item) => item.category === "antennas").map((item) => <div className="button-row" key={item.id}><span>{item.spec.name} · antenna · Rev {item.revision}</span><button type="button" onClick={() => applyGlobalEquipment(item)}>Use in This Project</button></div>)}</details>
        {Object.values(models).map((m) => {
          const imported = Boolean(c.catalogue.antennas[m.id]);
          const builtIn = Object.hasOwn(BUILT_IN_ANTENNAS, m.id);
          return (
            <details key={m.id}>
              <summary>
                {m.name} {imported ? "(imported)" : builtIn ? "" : "(generic placeholder)"}
              </summary>
              <p className="hint">
                {m.type}
                {m.vendor ? ` · ${m.vendor}` : ""}
                {m.model ? ` ${m.model}` : ""} · {m.source}
              </p>
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>MHz</th>
                    <th>dBi</th>
                    <th>H°</th>
                    <th>V°</th>
                    <th>F/B</th>
                  </tr>
                </thead>
                <tbody>
                  {(m.bands || []).map((b) => (
                    <tr key={`${b.fromMHz}-${b.toMHz}`}>
                      <td>
                        {b.fromMHz}-{b.toMHz}
                      </td>
                      <td>{b.gainDbi}</td>
                      <td>{b.hBeamwidthDeg}</td>
                      <td>{b.vBeamwidthDeg}</td>
                      <td>{b.frontToBackDb ?? "–"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {antennaEdit?.id === m.id && (
                <div className="pp-edit-values" aria-label={`Edit ${m.name} antenna model`}>
                  <div className="pp-edit-fields">
                    {[["name", "Name"], ["vendor", "Manufacturer"], ["model", "Model"], ["type", "Type (omni, panel or other)"], ["polarization", "Polarization"], ["maxPowerW", "Maximum power (W)"], ["connectorType", "Connector"], ["vswr", "VSWR"], ["pimDbc", "PIM (dBc)"], ["source", "Values from"]].map(([key, label]) => (
                      <label key={key}>
                        <span>{label}</span>
                        <input type={["maxPowerW", "vswr", "pimDbc"].includes(key) ? "number" : "text"} step="any" value={antennaEdit.values[key]} onChange={(e) => setAntennaEdit((old) => ({ ...old, values: { ...old.values, [key]: e.target.value } }))} />
                      </label>
                    ))}
                  </div>
                  <div className="antenna-band-editor">
                    <div className="button-row"><strong>Frequency-specific RF values</strong><button type="button" onClick={() => setAntennaEdit((old) => ({ ...old, values: { ...old.values, bands: [...old.values.bands, { fromMHz: "", toMHz: "", gainDbi: "", hBeamwidthDeg: m.type === "omni" ? 360 : "", vBeamwidthDeg: "" }] } }))}><Plus size={14} /> Add Row</button><HelpPopover label="Help for antenna band data" text="Use the equipment datasheet values. Frequency intervals must be positive, non-overlapping ranges." /></div>
                    <div className="table-scroll"><table className="mini-table"><thead><tr>{["From MHz", "To MHz", "Gain dBi", "H beam °", "V beam °", "F/B dB", ""].map((title) => <th key={title}>{title}</th>)}</tr></thead><tbody>
                      {antennaEdit.values.bands.map((band, row) => <tr key={row}>{["fromMHz", "toMHz", "gainDbi", "hBeamwidthDeg", "vBeamwidthDeg", "frontToBackDb"].map((field) => <td key={field}><input aria-label={`${field}, band row ${row + 1}`} type="number" step="any" value={band[field] ?? ""} onChange={(event) => setAntennaEdit((old) => ({ ...old, values: { ...old.values, bands: old.values.bands.map((item, index) => index === row ? { ...item, [field]: event.target.value === "" ? "" : Number(event.target.value) } : item) } }))} /></td>)}<td><button type="button" aria-label={`Delete band row ${row + 1}`} onClick={() => setAntennaEdit((old) => ({ ...old, values: { ...old.values, bands: old.values.bands.filter((_, index) => index !== row) } }))}><Trash2 size={14} /></button></td></tr>)}
                    </tbody></table></div>
                  </div>
                  {antennaEdit.error && <p className="pp-report has-errors" role="alert">{antennaEdit.error}</p>}
                  <div className="pp-edit-actions">
                    <button type="button" onClick={() => saveAntennaEdit(m, "new")}>Save as New Model</button>
                    <button type="button" disabled={!imported} onClick={() => saveAntennaEdit(m, "update")}>Update Custom Model</button>
                    <button type="button" onClick={() => saveAntennaToLibrary(m)}>{m.libraryRevision ? "Save Revision and Apply Here" : "Save to My Equipment Library"}</button>
                    <button type="button" onClick={() => setAntennaEdit(null)}>Done</button>
                  </div>
                </div>
              )}
              <p className="hint">
                Pattern: {m.patternFiles?.length
                  ? `${m.patternFiles.length} uploaded file${m.patternFiles.length === 1 ? "" : "s"}${m.patternChoice === "default" ? " (not used: datasheet chosen)" : ""}`
                  : "datasheet (default)"}
                {" "}<button type="button" className="link-button" onClick={() => openAntennaSetup({ modelId: m.id, tab: "pattern" })}>Antenna pattern…</button>
              </p>
              <div className="button-row">
                <button type="button" onClick={() => openAntennaEdit(m)}><Pencil size={14} aria-hidden="true" /> Edit Values</button>
                {builtIn && !imported && <button type="button" onClick={() => useAntennaForProject(m)}>Use for This Project</button>}
                {builtIn && imported && <button type="button" onClick={() => resetAntennaOverride(m.id)}>Reset to Defaults</button>}

                {imported && !builtIn && (
                  <button
                    type="button"
                    className="danger"
                    disabled={allAntennas.some((a) => a.antennaModelId === m.id)}
                    title={allAntennas.some((a) => a.antennaModelId === m.id) ? "Antennas use this model" : "Remove from the project"}
                    onClick={() =>
                      setCellular((cur) => {
                        const { [m.id]: _gone, ...rest } = cur.catalogue.antennas; // eslint-disable-line no-unused-vars
                        return { ...cur, prediction: undefined, catalogue: { ...cur.catalogue, antennas: rest } };
                      })
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            </details>
          );
        })}
      </section>

      {/* ---------- workspace: quality, areas, receivers, metrics, checks ---------- */}
      {carrier && (
        <PredictionWorkspace
          plan={plan}
          mutate={mutate}
          technology={carrier.technology === "LTE" ? "lte" : "nr"}
          settings={c.settings}
          onSettings={patchSettings}
          caps={caps}
          report={report}
          floorId={floorId}
          setTool={setTool}
          receiverHeightKey="receiverHeightM"
        />
      )}

      {/* ---------- settings ---------- */}
      <details className="inspector-section">
        <summary>Prediction settings</summary>
        <div className="inspector-fields">
          {[
            ["resolutionM", "Grid step (m)"],
            ["receiverHeightM", "Handset height (m)"],
            ["maxDepth", "Ray depth"],
            ["samplesPerTx", "Rays per antenna"],
            ["ueNoiseFigureDb", "Handset noise figure (dB)"],
            ["rsrpTargetDbm", "RSRP target (dBm)"],
            ["sinrTargetDb", "SINR target (dB)"],
          ].map(([key, label]) => (
            <Field key={key} label={label} type="number" value={c.settings[key]} onChange={(v) => patchSettings({ [key]: Number(v) })} />
          ))}
          <Field
            label="RSRP shown (no new run needed)"
            value={c.settings.rsrpCombining || "sector-sum"}
            options={["strongest-antenna", "sector-sum"]}
            optionLabels={{
              "strongest-antenna": "Best path (strongest antenna, as iBwave)",
              "sector-sum": "Total (antennas of the cell added)",
            }}
            onChange={(v) => patchSettings({ rsrpCombining: v })}
          />
          <Field label="Handset antenna gain (dBi)" type="number" value={c.settings.ueAntennaGainDbi}
            onChange={(v) => patchSettings({ ueAntennaGainDbi: Number(v) })} />
          <Field label="Handset body loss (dB)" type="number" min={0} value={c.settings.ueBodyLossDb}
            onChange={(v) => patchSettings({ ueBodyLossDb: Number(v) })} />
          <div className="button-row">
            <button type="button" onClick={() => patchSettings(IBWAVE_RECEIVER_PRESET)}>iBwave receiver preset</button>
            <button type="button" onClick={() => patchSettings({ ueAntennaGainDbi: 0, ueBodyLossDb: 0 })}>Reset receiver</button>
          </div>
          <Field label="RSRP coverage margin (dB)" type="number" min={0} value={c.settings.rsrpMarginDb}
            onChange={(v) => patchSettings({ rsrpMarginDb: Math.max(0, Number(v)) })} />
          <Field label="Fast fading allowance (dB)" type="number" min={0} value={c.settings.fastFadingMarginDb}
            onChange={(v) => patchSettings({ fastFadingMarginDb: Math.max(0, Number(v)) })} />
          <small className="hint">Receiver gain and body loss apply to the next run across all floors. Both margins raise the coverage threshold only.</small>
          <div className="segmented" role="group" aria-label="RSRP colours">
            {[
              ["LTE report", { edges: RSRP_LEGEND.edges, colors: RSRP_LEGEND.colors }],
              ["NR report", { edges: NR_RSRP_LEGEND.edges, colors: NR_RSRP_LEGEND.colors }],
              ["Simple (5 bands)", { edges: SIMPLE_RSRP_EDGES, colors: null }],
            ].map(([label, legend]) => (
              <button
                key={label}
                type="button"
                className={rsrpLegend.edges.join() === legend.edges.join() && (rsrpLegend.colors || []).join() === (legend.colors || []).join() ? "active" : ""}
                onClick={() => setRsrpLegend(legend)}
              >
                {label}
              </button>
            ))}
          </div>
          <EdgesField
            label="RSRP colour edges, all bands (dBm)"
            edges={rsrpLegend.edges}
            onChange={(edges) => setRsrpLegend({ edges, colors: null })}
          />
          <small className="hint">One RSRP legend for every band and frequency, so the maps compare directly.</small>
          <EdgesField
            label="SINR colour edges (dB, low to high)"
            edges={c.settings.sinrEdgesDb}
            onChange={(edges) => patchSettings({ sinrEdgesDb: edges })}
          />
          <label className="check">
            <input type="checkbox" checked={c.settings.diffraction} onChange={(e) => patchSettings({ diffraction: e.target.checked })} />
            Diffraction (slower)
          </label>
        </div>
      </details>
      </details>
      </>)}
    </div>
  );
}
