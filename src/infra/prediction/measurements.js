// Field measurements for predicted-versus-measured analysis and calibration
// requests. Measurements live in the project's logs (plan.logs, the existing
// import and on-plan display); this module reads CSV tables into that form,
// turns logs into contract measurements (calibration.schema.json), splits
// calibration from validation points, and compares them with predictions.
// No correction is fitted here: calibration is requested from the RF worker.

import { INDOOR_LOG_KPIS } from "../../utils/indoorLogKpis.js";
import { getFloorLogs } from "../../utils/logOverlay.js";
import { CONTRACT_VERSION } from "./adapters.js";
import { hash53 } from "./jobs.js";

/** A small RFC 4180 CSV reader (quotes, escaped quotes, commas / semicolons / tabs). */
export function parseCsv(text) {
  const first = text.split(/\r?\n/, 1)[0] || "";
  const sep = [";", "\t", ","].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  const [header, ...data] = rows;
  return { header: (header || []).map((h) => h.trim()), rows: data };
}

/** Read the first worksheet of an Excel workbook using the CSV table shape. */
export async function parseMeasurementWorkbook(buffer) {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) throw Error("The workbook has no worksheets.");
  const headerRow = sheet.getRow(1);
  const header = [];
  for (let i = 1; i <= headerRow.cellCount; i++) header.push(String(headerRow.getCell(i).text || "").trim());
  const rows = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    rows.push(header.map((_, i) => String(row.getCell(i + 1).text || "").trim()));
  }
  return { header, rows };
}

/** CSV/TXT and .xlsx import entry point for measurement logs. */
export async function parseMeasurementFile(file) {
  if (/\.xlsx?$/i.test(file?.name || "")) {
    if (/\.xls$/i.test(file.name)) throw Error("Legacy .xls files are not supported; save the workbook as .xlsx.");
    return parseMeasurementWorkbook(await file.arrayBuffer());
  }
  return parseCsv(await file.text());
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const FIELDS = {
  x: ["x", "xm", "planx", "posx"],
  z: ["z", "zm", "y", "ym", "planz", "plany", "posy"],
  floor: ["floor", "floorid", "level", "floorname"],
  height: ["height", "heightm", "receiverheight", "rxheight"],
  technology: ["technology", "tech", "rat", "network"],
  operator: ["operator", "plmn", "mno"],
  carrierId: ["carrierid", "carrier", "bandid"],
  frequency: ["frequency", "frequencymhz", "freq", "freqmhz", "dlfrequency"],
  cellId: ["pci", "cellid", "cell", "ci", "ecgi", "nci"],
  time: ["time", "timestamp", "datetime", "date"],
  device: ["device", "model", "handset", "scanner"],
};

/**
 * Rows of a measurement table (CSV header + rows) as project logs on a floor.
 * Columns are recognised by name (x/z in plan metres, floor, height, KPI
 * columns of the log importer). Returns { logs, errors, columns }.
 */
export function logsFromTable({ header, rows }, { floorId, floors = [], idPrefix = "m" }) {
  const index = {};
  const h = header.map(norm);
  for (const [field, names] of Object.entries(FIELDS)) {
    const i = h.findIndex((c) => names.includes(c));
    if (i >= 0) index[field] = i;
  }
  const kpi = {};
  for (const k of INDOOR_LOG_KPIS) {
    const names = [k.key, ...(k.columns || [])].map(norm);
    const i = h.findIndex((c) => names.includes(c));
    if (i >= 0) kpi[k.key] = i;
  }
  const errors = [];
  if (index.x === undefined || index.z === undefined) errors.push({ row: 0, message: "The table needs x and z (or y) columns in plan metres." });
  if (!Object.keys(kpi).length) errors.push({ row: 0, message: "No measurement column (RSRP, RSRQ, SINR, RSSI, SNR ...) was recognised." });
  if (errors.length) return { logs: [], errors, columns: { ...index, kpi } };
  const floorOf = (v) => {
    if (v === undefined || v === "") return floorId;
    const f = floors.find((x) => x.id === v || norm(x.name) === norm(v));
    return f?.id || null;
  };
  const logs = [];
  rows.forEach((r, n) => {
    const num = (i) => (i === undefined || r[i] === undefined || r[i].trim() === "" ? null : Number(r[i].replace(",", ".")));
    const x = num(index.x),
      z = num(index.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return errors.push({ row: n + 2, message: "x / z is not a number." });
    const fid = floorOf(index.floor !== undefined ? r[index.floor]?.trim() : undefined);
    if (!fid) return errors.push({ row: n + 2, message: `Unknown floor "${r[index.floor]}".` });
    const log = { id: `${idPrefix}${n + 1}`, floorId: fid, x, z, source: "measurement-import" };
    const h = num(index.height);
    if (Number.isFinite(h)) log.heightM = h;
    for (const f of ["technology", "operator", "carrierId", "cellId", "time", "device"]) if (index[f] !== undefined && r[index[f]]?.trim()) log[f] = r[index[f]].trim();
    const fr = num(index.frequency);
    if (Number.isFinite(fr)) log.frequencyMHz = fr;
    let any = false;
    for (const [key, i] of Object.entries(kpi)) {
      const v = num(i);
      if (Number.isFinite(v)) {
        log[key] = v;
        any = true;
      }
    }
    if (!any) return errors.push({ row: n + 2, message: "No measured value in this row." });
    logs.push(log);
  });
  return { logs, errors, columns: { ...index, kpi } };
}

/** A deterministic calibration / validation split (by point id): `fraction` go to calibration. */
export const purposeOf = (id, fraction = 0.5, seed = 1) =>
  parseInt(hash53(String(id), seed).slice(-6), 16) / 0xffffff < fraction ? "calibration" : "validation";

const TECH = (t) => {
  const s = String(t || "").toLowerCase();
  return s.includes("wi") || s.includes("802") ? "wifi" : s.includes("nr") || s.includes("5g") ? "nr" : s.includes("lte") || s.includes("4g") ? "lte" : null;
};

/** The project's logs on floors as contract measurements (each with a purpose). */
export function measurementsFromLogs(plan, { floorIds = null, fraction = 0.5, seed = 1 } = {}) {
  const floors = (plan.floors || []).filter((f) => !floorIds || floorIds.includes(f.id));
  const out = [];
  for (const f of floors)
    for (const log of getFloorLogs(plan, f.id)) {
      const n = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);
      out.push({
        id: String(log.id ?? `${f.id}-${out.length}`),
        floorId: f.id,
        x: Number(log.x),
        z: Number(log.z),
        receiverHeightM: n(log.heightM),
        purpose: log.purpose === "calibration" || log.purpose === "validation" ? log.purpose : purposeOf(log.id ?? out.length, fraction, seed),
        technology: TECH(log.technology),
        operator: log.operator ?? null,
        carrierId: log.carrierId ?? null,
        frequencyMHz: n(log.frequencyMHz),
        cellId: log.cellId ?? log.pci ?? null,
        rsrpDbm: n(log.rsrp),
        rsrqDb: n(log.rsrq),
        rssiDbm: n(log.rssi),
        sinrDb: n(log.sinr),
        snrDb: n(log.snr),
        timestamp: log.time ?? null,
        device: log.device ?? null,
      });
    }
  return out;
}

const MEASURED_FIELD = { rsrp: "rsrpDbm", rsrq: "rsrqDb", rssi: "rssiDbm", sinr: "sinrDb", snr: "snrDb" };

/**
 * Predicted minus measured at measurement points. predictedAt(floorId, x, z)
 * returns the simulated sample of the cell holding the point: a number, null
 * (no signal) or undefined (no prediction there). Points without both values
 * are counted, not compared.
 */
export function predictedVsMeasured(measurements, predictedAt, metric) {
  const field = MEASURED_FIELD[metric];
  const pairs = [];
  const counts = { measurements: 0, compared: 0, noMeasurement: 0, noPrediction: 0, noSignal: 0 };
  for (const m of measurements) {
    counts.measurements++;
    const measured = m[field];
    if (measured === null || measured === undefined) {
      counts.noMeasurement++;
      continue;
    }
    const predicted = predictedAt(m.floorId, m.x, m.z);
    if (predicted === undefined) {
      counts.noPrediction++;
      continue;
    }
    if (predicted === null) {
      counts.noSignal++;
      continue;
    }
    counts.compared++;
    pairs.push({ id: m.id, floorId: m.floorId, x: m.x, z: m.z, purpose: m.purpose, predicted, measured, error: predicted - measured });
  }
  const summarise = (list) => {
    if (!list.length) return null;
    const e = list.map((p) => p.error);
    const n = e.length;
    const mean = e.reduce((a, b) => a + b, 0) / n;
    const sorted = e.map(Math.abs).sort((a, b) => a - b);
    return {
      n,
      meanError: mean,
      mae: sorted.reduce((a, b) => a + b, 0) / n,
      rmse: Math.sqrt(e.reduce((a, b) => a + b * b, 0) / n),
      std: Math.sqrt(e.reduce((a, b) => a + (b - mean) ** 2, 0) / n),
      p90AbsError: sorted[Math.min(n - 1, Math.ceil(0.9 * n) - 1)],
    };
  };
  const edges = [-30, -20, -10, -5, 0, 5, 10, 20, 30];
  const histogram = edges.slice(0, -1).map((from, i) => ({ from, to: edges[i + 1], count: pairs.filter((p) => p.error >= from && p.error < edges[i + 1]).length }));
  return {
    metric,
    definition: "error = predicted - measured (dB); positive = the prediction is optimistic",
    counts,
    all: summarise(pairs),
    calibration: summarise(pairs.filter((p) => p.purpose === "calibration")),
    validation: summarise(pairs.filter((p) => p.purpose === "validation")),
    histogram,
    pairs,
  };
}

/** A calibration request for the RF worker (calibration.schema.json). */
export function calibrationRequest(measurements, { profileId = null, corrections = ["materialLoss"], file = null } = {}) {
  return {
    contractVersion: CONTRACT_VERSION,
    profileId,
    ...(file ? { source: { file, importedAt: new Date().toISOString() } } : {}),
    measurements,
    requestedCorrections: corrections,
  };
}
