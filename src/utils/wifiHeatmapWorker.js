import { interpolateHeatmap, rangesColorFn } from "./heatmapImage.js";

self.onmessage = ({ data: { cells, ranges, pxPerM } }) => {
  const image = interpolateHeatmap(cells, rangesColorFn(ranges), pxPerM, 2048, true);
  self.postMessage(image, image ? [image.data.buffer] : []);
};
