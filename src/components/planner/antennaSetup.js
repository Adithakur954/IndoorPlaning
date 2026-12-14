// Opens the Antenna window (antenna models: datasheet and pattern tabs) on a
// model from places other than the Antenna tool: a selected antenna and the
// Network & RF datasheets. The planner page listens and shows the window
// (AntennaPickerDialog, mode "view").
const EVENT = "indoor-planner:antenna-setup";

/** { modelId?, tab?: "datasheet" | "pattern" } */
export function openAntennaSetup(detail = {}) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail }));
}

/** Calls `handler(detail)` on every request; returns the function that stops listening. */
export function onAntennaSetupRequest(handler) {
  if (typeof window === "undefined") return () => {};
  const listener = (e) => handler(e.detail || {});
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
