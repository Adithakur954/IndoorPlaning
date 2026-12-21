import { pointsOf } from "../../utils/geometry.js";
import { rangesColorFn } from "../../utils/heatmapImage.js";
import { inSpans, spansAt } from "../prediction/statistics.js";

const MASK_TEXELS_PER_CELL = 16;
const MAX_MASK_SIDE = 2048;

export function coverageVolumeGeometry(volume, area, footprint, rooms) {
  const { xCentersM, zCentersM, layers, cellSizeM, heightM } = volume;
  const nx = xCentersM.length, nz = zCentersM.length, ny = layers.length;
  if (!nx || !ny || !nz || !(cellSizeM > 0) || !(heightM > 0)) return null;
  const reverseX = xCentersM[0] > xCentersM.at(-1);
  const reverseZ = zCentersM[0] > zCentersM.at(-1);
  const minX = (reverseX ? xCentersM.at(-1) : xCentersM[0]) - cellSizeM / 2;
  const minZ = (reverseZ ? zCentersM.at(-1) : zCentersM[0]) - cellSizeM / 2;
  const width = nx * cellSizeM, depth = nz * cellSizeM;

  // Clip against the building and the selected prediction areas on a grid
  // finer than the RF samples, so resolved cells do not spill across walls.
  const maskWidth = Math.min(MAX_MASK_SIDE, nx * MASK_TEXELS_PER_CELL);
  const maskDepth = Math.min(MAX_MASK_SIDE, nz * MASK_TEXELS_PER_CELL);
  const heights = new Uint8Array(maskWidth * maskDepth);
  const stepX = width / maskWidth, stepZ = depth / maskDepth;
  const ceilings = rooms.filter((room) => room.height > 0 && room.height < heightM).map((room) => ({
    level: Math.max(1, Math.floor(255 * room.height / heightM)),
    polygon: { outer: pointsOf(room), holes: room.holes },
  }));
  let visible = false;
  for (let z = 0; z < maskDepth; z++) {
    const atZ = minZ + (z + 0.5) * stepZ;
    const building = spansAt(footprint.include, atZ);
    const included = spansAt(area.include, atZ);
    if (!building.length || !included.length) continue;
    const excluded = spansAt(area.exclude || [], atZ);
    const row = z * maskWidth;
    for (let x = 0; x < maskWidth; x++) {
      const atX = minX + (x + 0.5) * stepX;
      if (inSpans(building, atX) && inSpans(included, atX) && !inSpans(excluded, atX)) {
        heights[row + x] = 255;
        visible = true;
      }
    }
    for (const { level, polygon } of ceilings) {
      for (const [left, right] of spansAt([polygon], atZ)) {
        const start = Math.max(0, Math.ceil((left - minX) / stepX - 0.5));
        const end = Math.min(maskWidth, Math.ceil((right - minX) / stepX - 0.5));
        for (let x = start; x < end; x++) heights[row + x] = Math.min(heights[row + x], level);
      }
    }
  }
  if (!visible) return null;
  return {
    nx, ny, nz, reverseX, reverseZ, heights, maskWidth, maskDepth,
    center: [minX + width / 2, heightM / 2, minZ + depth / 2],
    size: [width, heightM, depth],
  };
}

// Worker axes may run in either direction. Pack x,y,z texels in increasing
// plan coordinates while reading the samples in the worker's row order.
export function coverageVolumeTexture(volume, geometry, metric, rsrpView, ranges) {
  const { nx, ny, nz, reverseX, reverseZ } = geometry;
  const metricKey = metric === "sinr" ? "bestSinrDb" : rsrpView === "strongest-antenna" ? "strongestAntennaRsrpDbm" : "sectorSumRsrpDbm";
  const colorAt = rangesColorFn(ranges);
  const noSignal = colorAt(metric === "sinr" ? -20 : -150);
  const data = new Uint8Array(nx * ny * nz * 4);
  for (let y = 0; y < ny; y++) {
    const values = volume.layers[y][metricKey];
    if (values?.length !== nx * nz) continue;
    for (let z = 0; z < nz; z++) {
      const sourceRow = (reverseZ ? nz - 1 - z : z) * nx;
      for (let x = 0; x < nx; x++) {
        const value = values[sourceRow + (reverseX ? nx - 1 - x : x)];
        const offset = ((z * ny + y) * nx + x) * 4;
        data.set(Number.isFinite(value) ? colorAt(value) : noSignal, offset);
        data[offset + 3] = 255;
      }
    }
  }
  return data;
}
