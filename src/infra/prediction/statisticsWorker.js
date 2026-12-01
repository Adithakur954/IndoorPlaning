// Web Worker: prediction statistics off the page's thread (large floors).
import { predictionStatistics } from "./statistics.js";

self.onmessage = (e) => {
  const { id, samples, options } = e.data;
  try {
    self.postMessage({ id, result: predictionStatistics(samples, options) });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};
