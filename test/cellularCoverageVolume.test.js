import assert from "node:assert/strict";
import test from "node:test";
import { coverageVolumeGeometry, coverageVolumeTexture } from "../src/infra/cellular/coverageVolume.js";

const ring = (x, z, width, depth) => [{ x, z }, { x: x + width, z }, { x: x + width, z: z + depth }, { x, z: z + depth }];
const ranges = [
  { min: -Infinity, max: 0, color: "#0033ff" },
  { min: 0, max: Infinity, color: "#ff3300" },
];
const voxel = ({ nx, ny }, data, x, y, z) => {
  const index = ((z * ny + y) * nx + x) * 4;
  return Array.from(data.slice(index, index + 4));
};
const heightAt = ({ center, size, heights, maskWidth, maskDepth }, x, z) => {
  const column = Math.floor((x - center[0] + size[0] / 2) / size[0] * maskWidth);
  const row = Math.floor((z - center[2] + size[2] / 2) / size[2] * maskDepth);
  return heights[row * maskWidth + column];
};

test("volume colors use the chosen KPI and clip rooms at their own ceilings", () => {
  const volume = {
    xCentersM: [0.5, 1.5], zCentersM: [0.5, 1.5], heightM: 3, cellSizeM: 1,
    layers: [-5, 5].map((level) => ({
      sectorSumRsrpDbm: [level, level, level, level],
      strongestAntennaRsrpDbm: [-5, -5, -5, -5],
      bestSinrDb: [5, 5, 5, 5],
    })),
  };
  const area = { include: [{ outer: ring(0, 0, 2, 2) }], exclude: [{ outer: ring(0, 1, 1, 1) }] };
  const rooms = [{ shape: "rectangle", x: 0, z: 0, width: 1, depth: 1, height: 2 }];
  const geometry = coverageVolumeGeometry(volume, area, area, rooms);
  assert.deepEqual(geometry.center, [1, 1.5, 1]);
  assert.deepEqual(geometry.size, [2, 3, 2]);
  assert.equal(heightAt(geometry, 0.5, 0.5), 170);
  assert.equal(heightAt(geometry, 0.5, 1.5), 0);
  assert.equal(heightAt(geometry, 1.5, 1.5), 255);

  const total = coverageVolumeTexture(volume, geometry, "rsrp", "sector-sum", ranges);
  const bestPath = coverageVolumeTexture(volume, geometry, "rsrp", "strongest-antenna", ranges);
  const sinr = coverageVolumeTexture(volume, geometry, "sinr", "sector-sum", ranges);
  assert.deepEqual(voxel(geometry, total, 0, 0, 0), [0, 51, 255, 255]);
  assert.deepEqual(voxel(geometry, total, 1, 1, 1), [255, 51, 0, 255]);
  assert.deepEqual(voxel(geometry, bestPath, 1, 1, 1), [0, 51, 255, 255]);
  assert.deepEqual(voxel(geometry, sinr, 1, 0, 0), [255, 51, 0, 255]);
});

test("descending solver rows stay aligned to the actual floor and clip subcell edges", () => {
  const volume = {
    xCentersM: [10.5, 11.5], zCentersM: [22.5, 21.5, 20.5], heightM: 3, cellSizeM: 1,
    layers: [{ bestSinrDb: [-5, -5, -5, -5, 5, -5] }],
  };
  const area = { include: [{ outer: ring(9, 19, 4, 5) }] };
  const footprint = { include: [{ outer: ring(10.25, 20, 1.75, 1.75), holes: [ring(11, 20.5, 0.5, 0.5)] }] };
  const geometry = coverageVolumeGeometry(volume, area, footprint, []);
  assert.deepEqual(geometry.center, [11, 1.5, 21.5]);
  const signal = coverageVolumeTexture(volume, geometry, "sinr", "sector-sum", ranges);
  assert.deepEqual(voxel(geometry, signal, 0, 0, 0), [255, 51, 0, 255]);
  assert.deepEqual(voxel(geometry, signal, 0, 0, 2), [0, 51, 255, 255]);
  assert.equal(heightAt(geometry, 10.2, 20.5), 0);
  assert.equal(heightAt(geometry, 10.3, 20.5), 255);
  assert.equal(heightAt(geometry, 10.5, 22.5), 0);
  assert.equal(heightAt(geometry, 11.25, 20.75), 0);
});
