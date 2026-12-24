// Editor › floor: remove the DAS design (antennas, splitters, couplers and
// their cables) of this floor or of every floor, keeping the BTS, combiners,
// risers and locked parts. The network is saved first as a scenario.
import React, { useState } from "react";
import { clearDasDesign } from "../../infra/cellular/scenarios.js";

export default function ClearDasDesign({ plan, floorId, mutate }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState(null);
  const antennas = (ids) => plan.sources.filter((s) => s.kind === "cellular" && ids.includes(s.floorId)).length;
  const floorName = plan.floors.find((f) => f.id === floorId)?.name || "this floor";
  const all = plan.floors.map((f) => f.id);
  const run = (ids) => {
    let out = null;
    mutate((p) => {
      out = clearDasDesign(p, ids);
      return out.plan;
    });
    setAsking(false);
    setNote(out?.removed.length
      ? `Removed ${out.removed.length} item${out.removed.length === 1 ? "" : "s"} and their cables.${out.scenario ? ` The design before is saved as “${out.scenario.name}” (Optimise › Design scenarios › Make live brings it back).` : ""}`
      : "Nothing to remove: no antennas, splitters or couplers of the DAS here.");
  };
  if (!asking)
    return (
      <>
        <button type="button" className="delete-button" onClick={() => { setAsking(true); setNote(null); }} data-clear-das>
          Remove DAS design…
        </button>
        {note && <p className="hint" data-clear-das-note>{note}</p>}
      </>
    );
  return (
    <div className="inspector-section" data-clear-das-ask>
      <p>
        Removes the antennas, splitters, couplers and their cables. Keeps the BTS, combiners, risers, locked parts and anything that also feeds
        another floor. The design is saved first as a scenario, so it can be brought back.
      </p>
      <div className="button-row">
        <button type="button" className="delete-button" disabled={!antennas([floorId])} onClick={() => run([floorId])}>
          {floorName} ({antennas([floorId])} antennas)
        </button>
        {plan.floors.length > 1 && (
          <button type="button" className="delete-button" disabled={!antennas(all)} onClick={() => run(all)}>
            All floors ({antennas(all)} antennas)
          </button>
        )}
        <button type="button" onClick={() => setAsking(false)}>Cancel</button>
      </div>
    </div>
  );
}
