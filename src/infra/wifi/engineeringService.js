// Typed boundary for the Rust Wi-Fi engineering endpoints. UI modules should
// consume these operations rather than call service URLs directly.
const SERVICE_ERROR = "The Rust engineering service is unavailable. Start the simulation service and try again.";

async function post(path, payload, signal) {
  let response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error(SERVICE_ERROR);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || `Engineering request failed (${response.status})`);
  return body;
}

/** Rust PoE/link electrical calculation matching ethernet.js request values. */
export const evaluateWifiEthernet = (input, options = {}) => post("/api/wifi/ethernet", input, options.signal);

/** Rust permanent-link/channel length calculation matching route3d.js inputs. */
export const calculateWifiLinkLength = (input, options = {}) => post("/api/wifi/link-length", input, options.signal);

/** Rust 3D polyline metrics. Points use building x/y/z metres. */
export const calculateWifiRouteMetrics = (points, options = {}) =>
  post("/api/wifi/route-metrics", { points }, options.signal);

/** Rust grid router. Grid arrays follow the core routing.js flattened layout. */
export const routeWifiGrid = (input, options = {}) => post("/api/wifi/grid-route", input, options.signal);

