// Loader for the cellular RF engine (Rust, compiled to WebAssembly; source in
// rfcore/, built with `npm run rf:build`). The same crate runs natively in the
// Rust service (POST /api/cellular/rf).
//
// The module loads once, asynchronously (`rfReady`); after that every call is
// synchronous. Requests and results are JSON:
//   rfSignalFlowRust(contract, carrierIds?)  the rf-signal-flow result
//   rfAntennaFeedsRust(contract, carrierId, defaultSectors?)  { feeds, error? }
//   rfEirpOptimizeRust(request)  the Fix EIRP search (rfcore/src/eirp.rs)
//   rfPatternParseRust(files)  measured antenna patterns (.msi) read and
//     resampled for the prediction (rfcore/src/pattern.rs)
// Long searches run in a Web Worker: rfWorkerClient.js.

const WASM_URL = new URL("./rf_core.wasm", import.meta.url);

let instance = null;
let loadError = null;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function wasmBytes() {
  if (WASM_URL.protocol === "file:") {
    // Node (tests, scripts): read the file; the name is built at run time so
    // browser bundlers leave it alone.
    const fs = "node:fs/promises";
    const { readFile } = await import(/* @vite-ignore */ fs);
    return readFile(WASM_URL);
  }
  const res = await fetch(WASM_URL);
  if (!res.ok) throw new Error(`RF engine: HTTP ${res.status} loading ${WASM_URL}`);
  return res.arrayBuffer();
}

let progressHandler = null;
const imports = {
  env: {
    rf_progress: (done) => {
      try {
        progressHandler?.(done);
      } catch {
        // a failing listener must not stop the engine
      }
    },
  },
};

/** Called with the number of designs evaluated while a search runs; null to stop. */
export const setRfProgress = (fn) => {
  progressHandler = fn;
};

async function load() {
  try {
    const { instance: inst } = await WebAssembly.instantiate(await wasmBytes(), imports);
    instance = inst;
  } catch (err) {
    loadError = err;
    throw err;
  }
}

/** Resolves when the engine can be called. */
export let rfReady = load();
rfReady.catch(() => {}); // reported by call()

export const isRfReady = () => instance !== null;

/** One JSON request to the engine. Throws the engine's error text. */
export function rfCall(request) {
  if (!instance) throw new Error(loadError ? `The RF engine did not load: ${loadError.message}` : "The RF engine is still loading.");
  const ex = instance.exports;
  const input = encoder.encode(JSON.stringify(request));
  const ptr = ex.rf_alloc(input.length);
  new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  let len;
  try {
    len = ex.rf_call(ptr, input.length);
  } catch (err) {
    // a trap leaves the instance unusable: load a fresh one for the next call
    instance = null;
    rfReady = load();
    rfReady.catch(() => {});
    throw new Error(`The RF engine stopped: ${err.message}`);
  }
  ex.rf_free(ptr, input.length);
  const result = JSON.parse(decoder.decode(new Uint8Array(ex.memory.buffer, ex.rf_result_ptr(), len)));
  if (result && typeof result === "object" && !Array.isArray(result) && typeof result.error === "string" && !("feeds" in result))
    throw new Error(`RF engine: ${result.error}`);
  return result;
}

export const rfSignalFlowRust = (contract, carrierIds = null) => rfCall({ op: "signalFlow", contract, ...(carrierIds && { carrierIds }) });
export const rfAntennaFeedsRust = (contract, carrierId, defaultSectors = {}) => rfCall({ op: "antennaFeeds", contract, carrierId, defaultSectors });
export const rfEirpOptimizeRust = (request) => rfCall({ ...request, op: "eirpOptimize" });
export const rfPatternParseRust = (files) => rfCall({ op: "patternParse", files });
export const rfEngineMeta = () => rfCall({ op: "meta" });
