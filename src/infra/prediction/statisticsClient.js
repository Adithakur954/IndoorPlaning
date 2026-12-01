// Statistics in a Web Worker when the floor is large (the same function as
// inline: statistics.js); inline where workers are unavailable (tests, SSR).
import { predictionStatistics } from "./statistics.js";

export const WORKER_THRESHOLD_CELLS = 50_000;
let worker = null;
let nextId = 0;
const pending = new Map();

function getWorker() {
  if (worker || typeof Worker === "undefined") return worker;
  worker = new Worker(new URL("./statisticsWorker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.error) p.reject(new Error(e.data.error));
    else p.resolve(e.data.result);
  };
  return worker;
}

/** predictionStatistics, in a worker for large sample sets. */
export function statisticsAsync(samples, options) {
  const w = samples.length >= WORKER_THRESHOLD_CELLS ? getWorker() : null;
  if (!w) return Promise.resolve(predictionStatistics(samples, options));
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, samples, options });
  });
}
