import { boundaryAreas } from "../../utils/geometry.js";
import { cellStats, cellularCells } from "./mapCells.js";

export function dasPredictionComparison(plan, floorId, manualMap, optimizedMap, { metric, threshold }) {
  const rooms = plan.rooms.filter((room) => room.floorId === floorId);
  const areas = [...rooms, ...boundaryAreas(plan, floorId)];
  const excluded = rooms.filter((room) => room.receiverGrid === "excluded");
  const cells = (map) => cellularCells(map, areas, excluded, { metric, threshold });
  const manual = cells(manualMap), optimized = cells(optimizedMap);
  const byPosition = new Map(optimized.map((cell) => [`${cell.x}|${cell.z}`, cell]));
  const pairs = manual.map((cell) => [cell, byPosition.get(`${cell.x}|${cell.z}`)]).filter(([, other]) => other);
  const signalPairs = pairs.filter(([a, b]) => a.hasPrediction || b.hasPrediction);
  const close = signalPairs.filter(([a, b]) => a.hasPrediction && b.hasPrediction && Math.abs(a.dbm - b.dbm) <= 1);
  const sameCoverage = pairs.filter(([a, b]) => a.covered === b.covered);
  return {
    manual: cellStats(manual),
    optimized: cellStats(optimized),
    comparableCells: signalPairs.length,
    agreementPct: signalPairs.length ? 100 * close.length / signalPairs.length : null,
    coverageAgreementPct: pairs.length ? 100 * sameCoverage.length / pairs.length : null,
  };
}
