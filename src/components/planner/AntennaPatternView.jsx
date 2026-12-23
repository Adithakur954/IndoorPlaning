// An antenna model's radiation pattern as the prediction will use it: the
// horizontal and vertical cuts (0-360°) at a chosen frequency, where each
// project band takes its pattern from (uploaded .msi file or datasheet), and
// the uploaded files. The values come from patternUpload.js (read by the RF
// engine in Rust); nothing is calculated here.
import React, { useRef, useState } from "react";
import {
  PATTERN_FILE_TYPES, displayCuts, patternChoiceOf, patternUse, uploadPatternFile, withActivePattern, withAntennaEntry, withPatternChoices, withoutPattern,
} from "../../infra/cellular/patternUpload.js";
import { saveAntennaToLibrary } from "../../infra/cellular/antennaLibrary.js";
import { api } from "../../services/api.js";
import { antennaModels, cellularOf } from "../../infra/cellular/model.js";
import Field from "../ui/Field.jsx";

const RANGE_DB = 40; // the plot's centre is 40 dB below the peak
const RINGS = [0, 10, 20, 30];
const SIZE = 150;
const R = 58;

function PatternPolar({ title, values, labels }) {
  const c = SIZE / 2;
  const at = (deg, att) => {
    const r = R * Math.max(0, 1 - att / RANGE_DB);
    const a = (deg * Math.PI) / 180;
    // 0° at the top, angles growing clockwise
    return [c + r * Math.sin(a), c - r * Math.cos(a)];
  };
  const path = values.map((v, i) => at(i, v)).map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ") + "Z";
  return (
    <figure className="pattern-polar" style={{ margin: 0, textAlign: "center" }}>
      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${title} pattern`}>
        {RINGS.map((d) => (
          <circle key={d} cx={c} cy={c} r={R * (1 - d / RANGE_DB)} fill="none" stroke="currentColor" strokeOpacity={0.18} />
        ))}
        {[0, 90].map((d) => (
          <line key={d} x1={at(d, 0)[0]} y1={at(d, 0)[1]} x2={at(d + 180, 0)[0]} y2={at(d + 180, 0)[1]} stroke="currentColor" strokeOpacity={0.18} />
        ))}
        {labels.map(([deg, text]) => {
          const r = R + 9, a = (deg * Math.PI) / 180;
          return (
            <text key={deg} x={c + r * Math.sin(a)} y={c - r * Math.cos(a) + 3} fontSize="8" textAnchor="middle" fill="currentColor" fillOpacity={0.7}>
              {text}
            </text>
          );
        })}
        <path d={path} fill="#2a7de1" fillOpacity={0.15} stroke="#2a7de1" strokeWidth={1.4} />
      </svg>
      <figcaption className="hint">{title}</figcaption>
    </figure>
  );
}

const fmt = (v) => (Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "–");

export function AntennaPatternView({ model, bandFreqs = [], onRemoveFile, onUseFile, disabled }) {
  const files = model.patternFiles || [];
  const freqs = [...new Set([...bandFreqs.map(Number), ...files.map((f) => f.freqMHz)])].filter((f) => f > 0).sort((a, b) => a - b);
  const [freq, setFreq] = useState(files[0]?.freqMHz ?? freqs[0] ?? null);
  const shown = freqs.includes(freq) ? freq : freqs[0];
  const cuts = shown ? displayCuts(model, shown) : null;
  const use = patternUse(model, bandFreqs.map(Number));
  return (
    <div className="antenna-pattern-view">
      {model.patternChoice === "default" && files.length > 0 && (
        <p className="hint">Uploaded files are kept but not used: this project runs the datasheet values for this model.</p>
      )}
      {use.length > 0 && (
        <table className="mini-table" aria-label={`${model.name} pattern per band`}>
          <thead><tr><th>Band MHz</th><th>Pattern used</th></tr></thead>
          <tbody>
            {use.map((u) => (
              <tr key={u.freqMHz}>
                <td>{u.freqMHz}</td>
                <td className={u.source === "none" ? "warn" : undefined}>
                  {u.source === "uploaded" ? `Uploaded ${u.file} (${u.fileBand || `${u.fileMHz} MHz`})` : u.source === "datasheet" ? "Datasheet (default)" : "Nothing at this frequency"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {freqs.length > 0 && (
        <label className="check">
          <span>Show the pattern at</span>{" "}
          <select value={shown ?? ""} onChange={(e) => setFreq(Number(e.target.value))} aria-label={`${model.name} pattern frequency`}>
            {freqs.map((f) => <option key={f} value={f}>{f} MHz</option>)}
          </select>
        </label>
      )}
      {cuts ? (
        <>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <PatternPolar title="Horizontal (seen from above, clockwise)" values={cuts.horizontal}
              labels={[[0, "0°"], [90, "90°"], [180, "180°"], [270, "270°"]]} />
            <PatternPolar title="Vertical (0° horizon, 90° down)" values={cuts.vertical}
              labels={[[0, "0°"], [90, "90°"], [180, "180°"], [270, "270°"]]} />
          </div>
          <p className="hint">
            {cuts.source === "uploaded" ? "Uploaded file" : "Datasheet (default)"}: {cuts.label}; gain {fmt(cuts.gainDbi)} dBi.
            {cuts.summary && ` Horizontal ${cuts.summary.omni ? "omni" : `${fmt(cuts.summary.hBeamwidthDeg)}°`}, vertical ${fmt(cuts.summary.vBeamwidthDeg)}°` +
              `${cuts.summary.peakBelowHorizonDeg > 0 ? `, strongest ${fmt(cuts.summary.peakBelowHorizonDeg)}° below the horizon (${fmt(cuts.summary.horizonLossDb)} dB weaker at the horizon)` : ""}` +
              `${cuts.summary.omni ? "" : `, front-to-back ${fmt(cuts.summary.frontToBackDb)} dB`}.`}
            {" "}Rings: 0, −10, −20, −30 dB from the peak.
          </p>
        </>
      ) : shown ? (
        <p className="hint">No pattern at {shown} MHz: neither an uploaded file nor a datasheet row covers it.</p>
      ) : null}
      {files.length > 0 && (
        <ul className="pattern-files">
          {files.map((f) => (
            <li key={f.file}>
              {f.file} · {f.fromMHz && f.toMHz ? `${f.fromMHz}-${f.toMHz} MHz` : `${f.freqMHz} MHz`} · {fmt(f.gainDbi)} dBi
              {!f.cuts && " (stored before the RF engine read patterns: upload it again)"}
              {f.inactive && " · kept, not used"}
              {f.inactive && onUseFile && (
                <button type="button" className="link-button" disabled={disabled} onClick={() => onUseFile(f.file)} aria-label={`Use ${f.file}`}>
                  Use this one
                </button>
              )}
              {onRemoveFile && (
                <button type="button" className="link-button" disabled={disabled} onClick={() => onRemoveFile(f.file)} aria-label={`Remove ${f.file}`}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Uploaded or Default for each antenna model with pattern files. Locked
// (disabled) while a prediction runs; each run saves the patterns it used.
export function PatternChoiceList({ rows, values, onChange, disabled }) {
  return (
    <div className="inspector-fields" role="group" aria-label="Antenna patterns for the prediction">
      {rows.map((r) => (
        <label key={r.id}>
          <span>
            {r.name} ({r.antennas} antenna{r.antennas === 1 ? "" : "s"}; files {r.files.map((f) => (f.fromMHz && f.toMHz ? `${f.fromMHz}-${f.toMHz}` : `${f.freqMHz}`) + " MHz").join(", ")})
          </span>
          <select value={values[r.id] || ""} disabled={disabled} onChange={(e) => onChange(r.id, e.target.value)} aria-label={`Pattern for ${r.name}`}>
            {!values[r.id] && <option value="">Choose…</option>}
            <option value="uploaded">Uploaded pattern file</option>
            <option value="default">Default (datasheet)</option>
          </select>
        </label>
      ))}
    </div>
  );
}

// The antenna pattern of one antenna model, where the user works with it: the
// upload button (.msi or .zip), the choice for the prediction (Uploaded or
// Default) and the view above. Used on a selected antenna and in the antenna
// datasheets; the files and the choice belong to the model, so every antenna
// of the model gets them.
export function AntennaPatternPanel({ plan, mutate, modelId, locked = false }) {
  const input = useRef(null);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const model = antennaModels(plan)[modelId];
  if (!model) return null;
  const files = model.patternFiles || [];
  const choice = patternChoiceOf(plan, modelId);
  const bandFreqs = cellularOf(plan).carriers.map((x) => Number(x.freqMHz));
  // every change of the model's files is saved to the app-wide library too,
  // so the files are there in every project (each project keeps its copy)
  const toLibrary = async (entry, removed = []) => {
    try {
      await saveAntennaToLibrary(api, { ...entry, id: modelId }, { removed });
      return " Saved to your antenna library: it is available in every project.";
    } catch (e) {
      return ` Not saved to your antenna library (${e.message}); it stays in this project.`;
    }
  };
  const change = async (fn, removed = []) => {
    const entry = fn(antennaModels(plan)[modelId]);
    mutate((p) => withAntennaEntry(p, modelId, fn(antennaModels(p)[modelId])));
    const saved = await toLibrary(entry, removed);
    if (/^ Not saved/.test(saved)) setNote({ error: saved.trim() });
  };
  const upload = async (file) => {
    setBusy(true);
    try {
      const { entry, message } = await uploadPatternFile(model, file);
      mutate((p) => withAntennaEntry(p, modelId, entry));
      setNote({ ok: `${message} The next prediction asks whether to use them or the datasheet.${await toLibrary(entry)}` });
    } catch (e) {
      setNote({ error: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="antenna-pattern-panel">
      <input ref={input} type="file" accept={PATTERN_FILE_TYPES} hidden
        onChange={(e) => { if (e.target.files[0]) upload(e.target.files[0]); e.target.value = ""; }} />
      <div className="button-row">
        <button type="button" disabled={busy || locked} onClick={() => input.current?.click()}>
          {busy ? "Reading pattern…" : files.length ? "Upload another pattern (.msi or .zip)…" : "Upload pattern (.msi or .zip)…"}
        </button>
      </div>
      {note?.error && <p className="error">{note.error}</p>}
      {note?.ok && <p className="hint">{note.ok}</p>}
      {files.length > 0 && (locked ? (
        <p className="hint">
          Pattern for the prediction: {choice === "default" ? "Default (datasheet)" : choice === "uploaded" ? "Uploaded pattern file" : "not chosen yet"} (locked while the prediction runs).
        </p>
      ) : (
        <Field label="Pattern for the prediction" value={choice || ""}
          options={choice ? ["uploaded", "default"] : ["", "uploaded", "default"]}
          optionLabels={{ "": "Ask when I run the prediction", uploaded: "Uploaded pattern file", default: "Default (datasheet)" }}
          onChange={(v) => v && mutate((p) => withPatternChoices(p, { [modelId]: v }))} />
      ))}
      <AntennaPatternView model={model} bandFreqs={bandFreqs} disabled={locked}
        onRemoveFile={(fileName) => change((m) => withoutPattern(m, fileName), [fileName])}
        onUseFile={(fileName) => change((m) => withActivePattern(m, fileName))} />
    </div>
  );
}
