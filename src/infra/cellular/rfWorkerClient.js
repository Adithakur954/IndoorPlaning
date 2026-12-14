// Long RF engine requests from the planner (the Fix EIRP search) run in a Web
// Worker so the page stays responsive. A new run replaces one still going.
// Where workers are not available (Node: tests, scripts) it runs in place.
import { rfCall, rfReady, setRfProgress } from "./rfEngine.js";

let slot = null; // { worker, pending }
let nextId = 1;

function stop() {
  slot?.worker?.terminate();
  slot = null;
}

/**
 * @param {object} request an RF engine request ({ op, ... })
 * @param {(evaluated: number) => void} [onProgress]
 * @returns {Promise<object>} the result; rejects with an AbortError when replaced
 */
export function runRfJob(request, onProgress) {
  if (typeof Worker === "undefined") {
    return rfReady.then(() => {
      setRfProgress(onProgress || null);
      try {
        return rfCall(request);
      } finally {
        setRfProgress(null);
      }
    });
  }
  if (slot?.pending) {
    // the engine cannot be interrupted mid-run: drop that worker
    slot.pending.reject(new DOMException("Replaced by a newer run", "AbortError"));
    stop();
  }
  slot ??= { worker: new Worker(new URL("./rfWorker.js", import.meta.url), { type: "module" }), pending: null };
  const current = slot;
  const id = nextId++;
  return new Promise((resolve, reject) => {
    current.pending = { id, reject };
    current.worker.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.progress != null) {
        onProgress?.(data.progress);
        return;
      }
      current.pending = null;
      if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    current.worker.onerror = (e) => {
      current.pending = null;
      stop();
      reject(new Error(e.message || "The RF engine worker failed."));
    };
    current.worker.postMessage({ id, request });
  });
}

/** Stops a run that is still going. */
export function cancelRfJob() {
  if (!slot?.pending) return;
  slot.pending.reject(new DOMException("Cancelled", "AbortError"));
  stop();
}
