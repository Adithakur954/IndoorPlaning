// Runs long RF engine searches (Fix EIRP) off the page's main thread.
import { rfCall, rfReady, setRfProgress } from "./rfEngine.js";

self.onmessage = async (event) => {
  const { id, request } = event.data;
  try {
    await rfReady;
    setRfProgress((done) => self.postMessage({ id, progress: done }));
    const started = performance.now();
    const result = rfCall(request);
    self.postMessage({ id, result, ms: Math.round(performance.now() - started) });
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err) });
  } finally {
    setRfProgress(null);
  }
};
