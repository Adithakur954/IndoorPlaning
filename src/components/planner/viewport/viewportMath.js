import { ZOOM_MAX, ZOOM_MIN, WHEEL_ZOOM_SENSITIVITY } from "./viewportConstants.js";

export const clampZoom = (zoom) => {
  const value = Number(zoom);
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Number.isFinite(value) ? value : 1));
};

export function normalizeWheelDelta(deltaY, deltaMode = 0, pageHeight = 800) {
  if (!Number.isFinite(deltaY)) return 0;
  if (deltaMode === 1) return deltaY * 16; // DOM_DELTA_LINE
  if (deltaMode === 2) return deltaY * Math.max(1, pageHeight); // DOM_DELTA_PAGE
  return deltaY; // DOM_DELTA_PIXEL
}

export function zoomFromWheel(zoom, normalizedDelta, sensitivity = WHEEL_ZOOM_SENSITIVITY) {
  return clampZoom(clampZoom(zoom) * Math.exp(-normalizedDelta * sensitivity));
}

export function viewportBox(bounds, zoom, pan = { x: 0, z: 0 }) {
  const safeZoom = clampZoom(zoom);
  const width = bounds.width / safeZoom;
  const height = bounds.height / safeZoom;
  return {
    x: bounds.minX + (bounds.width - width) / 2 + pan.x,
    y: bounds.minZ + (bounds.height - height) / 2 + pan.z,
    width,
    height,
  };
}

export const viewBoxString = (box) => `${box.x} ${box.y} ${box.width} ${box.height}`;

export function clampPan(bounds, zoom, pan) {
  const safeZoom = clampZoom(zoom);
  const limitX = Math.abs(bounds.width - bounds.width / safeZoom) / 2 + bounds.width * 0.03;
  const limitZ = Math.abs(bounds.height - bounds.height / safeZoom) / 2 + bounds.height * 0.03;
  let [loX, hiX, loZ, hiZ] = [-limitX, limitX, -limitZ, limitZ];
  // bounds.extent: more of the floor (e.g. the rest of an imported drawing
  // sheet) that panning may reach although the 100 % view frames only `bounds`
  const ext = bounds.extent;
  if (ext) {
    const cx = bounds.minX + bounds.width / 2,
      cz = bounds.minZ + bounds.height / 2,
      vw = bounds.width / safeZoom,
      vh = bounds.height / safeZoom;
    loX = Math.min(loX, ext.minX + vw / 2 - cx);
    hiX = Math.max(hiX, ext.maxX - vw / 2 - cx);
    loZ = Math.min(loZ, ext.minZ + vh / 2 - cz);
    hiZ = Math.max(hiZ, ext.maxZ - vh / 2 - cz);
  }
  return {
    x: Math.max(loX, Math.min(hiX, Number(pan?.x) || 0)),
    z: Math.max(loZ, Math.min(hiZ, Number(pan?.z) || 0)),
  };
}

// Preserve the same world point at a normalized viewport position while zoom changes.
export function zoomAroundFraction(bounds, zoom, nextZoom, pan, fraction = { x: 0.5, y: 0.5 }) {
  const from = viewportBox(bounds, zoom, pan);
  const toAtOrigin = viewportBox(bounds, nextZoom, { x: 0, z: 0 });
  const fx = Number.isFinite(fraction.x) ? fraction.x : 0.5;
  const fy = Number.isFinite(fraction.y) ? fraction.y : 0.5;
  const worldX = from.x + from.width * fx;
  const worldZ = from.y + from.height * fy;
  return clampPan(bounds, nextZoom, {
    x: worldX - toAtOrigin.x - toAtOrigin.width * fx,
    z: worldZ - toAtOrigin.y - toAtOrigin.height * fy,
  });
}

export function fractionsAtWorldPoint(box, worldX, worldZ) {
  return {
    x: (worldX - box.x) / box.width,
    y: (worldZ - box.y) / box.height,
  };
}
