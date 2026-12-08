import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, link, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, rootDir } from "../config/paths.js";
import { FloorplanWorkerPool } from "./floorplanWorkerPool.js";

// Floor-plan image -> building geometry. The work is done by the local Python
// package in worker/floorplan (OpenCV, Shapely, RapidOCR): free, offline, and
// run in a background process so the API stays responsive.

export const floorplanDir = path.join(dataDir, "floorplan");
const workerDir = process.env.WORKER_DIR || path.join(rootDir, "worker");
const ALLOWED = new Set([".png", ".jpg", ".jpeg", ".pdf"]);
const MAX_BYTES = 60 * 1024 * 1024;
const JOB_TIMEOUT_MS = 10 * 60 * 1000;
const KEEP_DAYS = 7;
// Reconstructions run side by side up to this many Python processes (each can
// use 1-2 GB on a large drawing); further jobs wait in a bounded queue.
export const MAX_RUNNING = Math.min(4, Math.max(1, Number(process.env.FLOORPLAN_WORKERS) || 2));
export const QUEUE_LIMIT = 40;
const THUMB_LIMIT = 200; // pages with a thumbnail; later pages can still be chosen by number
export const FILES = new Set([
  "preview.png",
  "overlay.png",
  "walls_mask.png",
  "deskewed.png",
  "model_overlay.png",
  "result.json",
]);

// The learned model's device (GPU or CPU) is chosen ONCE and saved here; every
// worker run reads it and opens the model directly on that device.
export const deviceFile = process.env.FLOORPLAN_DEVICE_FILE || path.join(dataDir, "floorplan-device.json");
const DEVICE_CHOICES = new Set(["detect", "gpu", "cpu"]);

export function pythonPath() {
  if (process.env.WORKER_PYTHON) return process.env.WORKER_PYTHON;
  const win = path.join(workerDir, ".venv", "Scripts", "python.exe");
  const nix = path.join(workerDir, ".venv", "bin", "python");
  return existsSync(win) ? win : existsSync(nix) ? nix : "python";
}
let workerPool;
const modelWorkers=()=>workerPool??=new FloorplanWorkerPool({python:pythonPath(),cwd:workerDir,
  env:{...process.env,PYTHONIOENCODING:"utf-8",FLOORPLAN_DEVICE_FILE:deviceFile},limit:MAX_RUNNING});

const isId = (id) => /^[0-9a-f]{24}$/.test(String(id));
const THUMB = /^thumb-(\d{1,4})\.png$/;
export const jobDir = (id) => path.join(floorplanDir, id);

function run(args, { timeoutMs, onChild }) {
  return new Promise((resolve) => {
    const child = spawn(pythonPath(), ["-m", "floorplan", ...args], {
      cwd: workerDir,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", FLOORPLAN_DEVICE_FILE: deviceFile },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    onChild?.(child);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${error.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const lastJson = (text) => {
  for (const line of String(text).trim().split(/\r?\n/).reverse()) {
    try {
      return JSON.parse(line);
    } catch {
      /* not JSON */
    }
  }
  return null;
};

const badRequest = (message, status = 400) => Object.assign(new Error(message), { status });

async function readUpload(id) {
  if (!isId(id) || !existsSync(path.join(jobDir(id), "upload.json"))) throw badRequest("Unknown upload.", 404);
  return JSON.parse(await readFile(path.join(jobDir(id), "upload.json"), "utf8"));
}

const inputOf = (id, upload) => path.join(jobDir(id), `input${upload.ext}`);

/** 0-based page index checked against the document: never replaced by another page. */
export function checkPage(page, pages) {
  const n = page === null || page === "" || typeof page === "boolean" ? NaN : Number(page);
  if (!Number.isInteger(n) || n < 0 || n >= pages)
    throw badRequest(`Page ${Number.isInteger(n) ? n + 1 : page} does not exist: the document has ${pages} page${pages === 1 ? "" : "s"}.`, 422);
  return n;
}

const checkRotate = (rotate) => {
  const r = Number(rotate || 0);
  if (![0, 90, 180, 270].includes(r)) throw badRequest("Rotation must be 0, 90, 180 or 270 degrees.");
  return r;
};

async function renderPreview(dir, input, page, rotate) {
  const result = await run(
    ["preview", input, path.join(dir, "preview.png"), "--page", String(page), "--rotate", String(rotate)],
    { timeoutMs: 60_000 },
  );
  const info = lastJson(result.stdout);
  if (result.code !== 0 || info?.status !== "done")
    throw badRequest(info?.error || "The file could not be read as a floor plan image.", 422);
  return info;
}

// ---- device -----------------------------------------------------------------------------------------------------
let deviceChoice = null; // the one detection (or the saved file) for this service's lifetime

const readDevice = async () => {
  try {
    const saved = JSON.parse(await readFile(deviceFile, "utf8"));
    return ["gpu", "cpu"].includes(saved.device) ? saved : null;
  } catch {
    return null;
  }
};

/** The saved device; when none is saved yet (first start), it is detected once and saved. */
export function ensureDevice() {
  deviceChoice ??= (async () => {
    const saved = await readDevice();
    if (saved) return saved;
    const result = await run(["device", "detect", "--file", deviceFile], { timeoutMs: 120_000 });
    return lastJson(result.stdout)?.status === "done" ? await readDevice() : null;
  })().catch(() => null);
  return deviceChoice;
}

/** What the model runs on: the saved choice, or null when it could not be chosen (the model then uses the CPU). */
export async function getDevice() {
  return { ...(await readDevice()), file: deviceFile };
}

/** Choose again: "detect" (GPU when a real run works on it, else CPU), "gpu" or "cpu". Saved for every later run. */
export async function setDevice(choice) {
  if (!DEVICE_CHOICES.has(choice)) throw badRequest('Choose "detect", "gpu" or "cpu".');
  const result = await run(["device", choice, "--file", deviceFile], { timeoutMs: 120_000 });
  const info = lastJson(result.stdout);
  if (info?.status !== "done") throw badRequest(info?.error || "The device could not be checked.", 500);
  deviceChoice = Promise.resolve(await readDevice());
  workerPool?.retire();workerPool=null;
  if (choice === "gpu" && info.device !== "gpu")
    throw badRequest(`The GPU cannot run the model here (${info.gpuError || "no GPU build of onnxruntime"}); the CPU is used.`, 422);
  return getDevice();
}

export async function createUpload({ name, dataBase64 }) {
  const ext = path.extname(String(name || "")).toLowerCase();
  if (!ALLOWED.has(ext)) throw badRequest("Use a PNG, JPG or PDF floor plan.");
  const buffer = Buffer.from(String(dataBase64 || ""), "base64");
  if (!buffer.length || buffer.length > MAX_BYTES) throw badRequest("The file is empty or larger than 60 MB.");
  const id = crypto.randomBytes(12).toString("hex");
  const dir = jobDir(id);
  await mkdir(path.join(dir, "out"), { recursive: true });
  const input = path.join(dir, `input${ext}`);
  await writeFile(input, buffer);
  let info;
  let thumbnails = [];
  try {
    info = await renderPreview(dir, input, 0, 0);
    // every page of a drawing set gets a small picture to choose the floor plans from
    if (info.pages > 1) {
      const thumbs = await run(["thumbs", input, path.join(dir, "thumbs"), "--max-side", "220", "--limit", String(THUMB_LIMIT)], {
        timeoutMs: 120_000,
      });
      thumbnails = lastJson(thumbs.stdout)?.thumbnails || [];
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  const upload = { name, ext, ...info, page: 0, rotate: 0, thumbnails };
  await writeFile(path.join(dir, "upload.json"), JSON.stringify(upload));
  return { id, ...upload };
}

/**
 * One page (and quarter turn) of an upload as a drawing of its own: a new id
 * with its own preview, reconstruction and files, so the pages of one PDF are
 * read side by side without sharing an output folder. The input is a hard link
 * (or a copy) so removing either upload never removes the other's file.
 */
export async function createPageUpload(sourceId, { page = 0, rotate = 0 } = {}) {
  const source = await readUpload(sourceId);
  const p = checkPage(page, source.pages || 1);
  const r = checkRotate(rotate);
  const id = crypto.randomBytes(12).toString("hex");
  const dir = jobDir(id);
  await mkdir(path.join(dir, "out"), { recursive: true });
  const input = path.join(dir, `input${source.ext}`);
  try {
    await link(inputOf(sourceId, source), input).catch(() => copyFile(inputOf(sourceId, source), input));
    const info = await renderPreview(dir, input, p, r);
    const upload = { name: source.name, ext: source.ext, ...info, page: p, rotate: r, sourceId, thumbnails: [] };
    await writeFile(path.join(dir, "upload.json"), JSON.stringify(upload));
    return { id, ...upload };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

const state = new Map(); // id -> { status, error, startedAt, finishedAt }
const queue = [];
const children = new Map(); // id -> running Python process

export const runningCount = () => [...state.values()].filter((e) => e.status === "running").length;

function pump() {
  while (queue.length && runningCount() < MAX_RUNNING) {
    const id = queue.shift();
    const entry = state.get(id);
    if (!entry || entry.status !== "queued") continue;
    entry.status = "running";
    entry.startedAt = Date.now();
    execute(id, entry);
  }
}

async function execute(id, entry) {
  const dir = jobDir(id);
  try {
    const upload = JSON.parse(await readFile(path.join(dir, "upload.json"), "utf8"));
    const job = JSON.parse(await readFile(path.join(dir, "job.json"), "utf8"));
    await rm(path.join(dir, "out"), { recursive: true, force: true });
    const spec = {
      image: path.join(dir, `input${upload.ext}`),
      out_dir: path.join(dir, "out"),
      scale: job.scale || null,
      options: job.options || {},
    };
    await writeFile(path.join(dir, "spec.json"), JSON.stringify(spec));
    await ensureDevice(); // the first job after installing waits for the one detection; later ones find the file
    if (entry.status === "cancelled") return;
    const result = await modelWorkers().run(path.join(dir, "spec.json"), {
      timeoutMs: JOB_TIMEOUT_MS,
      onChild: (child) => children.set(id, child),
    });
    if (entry.status === "cancelled") return;
    const info = lastJson(result.stdout);
    if (result.code === 0 && info?.status === "done") entry.status = "done";
    else {
      entry.status = "failed";
      entry.error = info?.error || result.stderr.split("\n").filter(Boolean).pop() || "reconstruction failed";
    }
  } catch (error) {
    if (entry.status !== "cancelled") {
      entry.status = "failed";
      entry.error = error.message;
    }
  } finally {
    children.delete(id);
    entry.finishedAt = Date.now();
    pump();
  }
}

export async function startJob(id, { scale, options } = {}) {
  const upload = await readUpload(id);
  const status = state.get(id)?.status;
  if (status === "running" || status === "queued")
    throw badRequest("This plan is already being processed.", 409);
  if (queue.length >= QUEUE_LIMIT) throw badRequest("Too many reconstructions queued; try again shortly.", 429);
  // the page and the quarter turn are the upload's: a different page is an error, never swapped silently
  const opts = { ...(options || {}) };
  // All application reconstruction uses the trained segmentation model.
  // Classical algorithms remain worker evaluation tools, not product fallbacks.
  opts.engine = "model";
  if (opts.page != null && Number(opts.page) !== (upload.page || 0)) {
    checkPage(opts.page, upload.pages || 1);
    throw badRequest(`This upload is page ${(upload.page || 0) + 1}; open page ${Number(opts.page) + 1} as its own drawing first.`, 422);
  }
  opts.page = upload.page || 0;
  opts.rotate = upload.rotate || 0;
  await writeFile(path.join(jobDir(id), "job.json"), JSON.stringify({ scale, options: opts }));
  state.set(id, { status: "queued" });
  queue.push(id);
  pump();
  return { id, status: state.get(id).status };
}

/** Stops a queued or running reconstruction of this upload only; other jobs and their files are untouched. */
export async function cancelJob(id) {
  if (!isId(id)) throw badRequest("Unknown job.", 404);
  const entry = state.get(id);
  if (!entry || !["queued", "running"].includes(entry.status)) return { id, status: entry?.status || "uploaded", cancelled: false };
  const at = queue.indexOf(id);
  if (at >= 0) queue.splice(at, 1);
  entry.status = "cancelled";
  entry.finishedAt = Date.now();
  children.get(id)?.kill();
  children.delete(id);
  pump();
  return { id, status: "cancelled", cancelled: true };
}

export async function jobStatus(id) {
  if (!isId(id) || !existsSync(jobDir(id)))
    throw Object.assign(new Error("Unknown job."), { status: 404 });
  const entry = state.get(id);
  const resultFile = path.join(jobDir(id), "out", "result.json");
  if (!entry || entry.status === "done") {
    if (existsSync(resultFile))
      return {
        id,
        status: "done",
        result: JSON.parse(await readFile(resultFile, "utf8")),
      };
    if (!entry) return { id, status: "uploaded" };
  }
  if (entry.status === "failed")
    return { id, status: "failed", error: entry.error };
  if (entry.status === "cancelled") return { id, status: "cancelled" };
  return {
    id,
    status: entry.status,
    queued: queue.indexOf(id) + 1 || undefined,
  };
}

export function jobFile(id, name) {
  if (!isId(id)) return null;
  const thumb = THUMB.exec(String(name));
  if (thumb) {
    const file = path.join(jobDir(id), "thumbs", name);
    return existsSync(file) ? file : null;
  }
  if (!FILES.has(name)) return null;
  const file =
    name === "preview.png"
      ? path.join(jobDir(id), name)
      : path.join(jobDir(id), "out", name);
  return existsSync(file) ? file : null;
}

export async function removeJob(id) {
  if (!isId(id)) return false;
  await cancelJob(id).catch(() => {});
  state.delete(id);
  await rm(jobDir(id), { recursive: true, force: true });
  return true;
}

// Old uploads and results are removed so the data folder stays small.
export async function cleanOldJobs() {
  if (!existsSync(floorplanDir)) return 0;
  let removed = 0;
  for (const name of await readdir(floorplanDir)) {
    const dir = path.join(floorplanDir, name);
    if (["queued", "running"].includes(state.get(name)?.status)) continue; // never under a job at work
    try {
      const age = Date.now() - (await stat(dir)).mtimeMs;
      if (age > KEEP_DAYS * 24 * 3600 * 1000) {
        await rm(dir, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      /* ignore */
    }
  }
  return removed;
}
