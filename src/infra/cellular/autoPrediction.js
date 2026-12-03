// Automatic cellular prediction update: which carrier to run again after an
// edit. Only carriers that already have a saved run, whose design is complete
// and whose saved run no longer matches the design; the carrier shown first.
// tried: Map carrierId -> design stamp already tried (one attempt per state).
import { cellularStamp, cellularStampMatches } from "../../utils/savedResults.js";
import { dasDesignInput } from "./designInput.js";
import { cellularOf } from "./model.js";
import { cellularRunProblems } from "./physicalPorts.js";

export function nextAutoPrediction(plan, shownId, tried = new Map()) {
  const runs = plan.savedResults?.cellular?.runs || {};
  const known = new Set(cellularOf(plan).carriers.map((x) => x.id));
  const ids = [...new Set([shownId, ...Object.keys(runs)])].filter((id) => id && known.has(id) && runs[id]?.jobId);
  for (const id of ids) {
    if (cellularRunProblems(plan, id).length) continue;
    const stamp = cellularStamp(plan, dasDesignInput(plan, id, null));
    if (cellularStampMatches(runs[id].stamp, stamp) || tried.get(id) === stamp) continue;
    return { carrierId: id, stamp };
  }
  return null;
}
