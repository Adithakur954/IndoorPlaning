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
  if (!response.ok) {
    const error = new Error(body?.error || `Engineering request failed (${response.status})`);
    error.status = response.status; // 409: a routing grid id the service no longer has
    throw error;
  }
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
/** Route many endpoint pairs over one shared floor grid. */
export const routeWifiGridBatch = (input, options = {}) => post("/api/wifi/grid-route-batch", input, options.signal);
/** Apply deterministic shared-trunk discounts in design order over a floor grid. */
export const routeWifiGridShared = (input, options = {}) => post("/api/wifi/grid-route-shared", input, options.signal);

/** Build the routing mask and edge policies from metric floor geometry in Rust. */
export const buildWifiFloorGrid = (input, options = {}) => post("/api/wifi/floor-grid", input, options.signal);

/** Pack AP loads onto compatible PoE switch ports in Rust. */
export const packWifiSwitchLoads = (input, options = {}) => post("/api/wifi/switch-pack", input, options.signal);

/** Validate rack capacity, power, cooling and switch uplink ratios in Rust. */
export const checkWifiRack = (input, options = {}) => post("/api/wifi/rack-check", input, options.signal);
/** Assign APs to racks with the cabling engine's regret ordering and capacities. */
export const assignWifiRacks = (input, options = {}) => post("/api/wifi/rack-assign", input, options.signal);
/** Rank nearby Wi-Fi connection candidates using the Rust design ordering. */
export const rankWifiConnections = (input, options = {}) => post("/api/wifi/connection-rank", input, options.signal);
/** Select the auto-mode PoE switch model and pack the APs assigned to a rack. */
export const chooseWifiSwitch = (input, options = {}) => post("/api/wifi/choose-switch", input, options.signal);
/** Select the lowest-cost MDF/IDF fibre route in Rust. */
export const selectWifiUplinks = (input, options = {}) => post("/api/wifi/select-uplinks", input, options.signal);

