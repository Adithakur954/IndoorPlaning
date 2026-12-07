import { inside } from "../../utils/geometry.js";

export function wifiPredictionProbe(cells, areas, metric) {
  const origin = cells[0];
  if (!origin || !(origin.step > 0)) return () => undefined;
  const key = (x, z) => [Math.round((x - origin.x) / origin.step), Math.round((z - origin.z) / origin.step)].join(",");
  const grid = new Map(cells.map((cell) => [key(cell.x, cell.z), cell]));
  const readings = new WeakMap();
  const eligible = areas.filter((area) => area.receiverGrid !== "excluded");
  const excluded = areas.filter((area) => area.receiverGrid === "excluded");
  return (x, z) => {
    if (!eligible.some((area) => inside(x, z, area)) || excluded.some((area) => inside(x, z, area))) return undefined;
    const cell = grid.get(key(x, z));
    if (!cell) return null;
    if (!readings.has(cell)) {
      const reading = metric === "snr" ? cell.snr : cell.rawDbm ?? cell.dbm;
      const text = !cell.noSignal && Number.isFinite(reading)
        ? "Predicted " + metric.toUpperCase() + " " + reading.toFixed(1) +
          (metric === "snr" ? " dB" : " dBm") + (cell.sourceName ? " ? " + cell.sourceName : "")
        : "No prediction";
      readings.set(cell, { x: cell.x, z: cell.z, text });
    }
    return readings.get(cell);
  };
}
