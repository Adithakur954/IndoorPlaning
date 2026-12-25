// Properties › floor › Clear DAS / Clear prediction: pick this floor or the
// whole building, then confirm once more before anything is removed.
import React, { useState } from "react";
import { Button, Dialog } from "../ui/Controls.jsx";

const TEXT = {
  das: {
    title: "Clear DAS",
    what: "the DAS design (antennas, splitters, couplers and their cables)",
    keeps: "The BTS, combiners, risers, locked parts and anything that also feeds another floor stay. The design is saved first as a scenario (Optimise › Design scenarios › Make live brings it back).",
    action: "Clear DAS",
  },
  prediction: {
    title: "Clear prediction",
    what: "the saved prediction maps",
    keeps: "The design is not changed. A cleared prediction does not come back until the prediction is run again.",
    action: "Clear prediction",
  },
};

export default function ClearFloorDialog({ kind, floor, floorCount, counts = {}, onClear, onClose }) {
  const text = TEXT[kind];
  const [scope, setScope] = useState("floor");
  const [confirming, setConfirming] = useState(false);
  const target = scope === "building" ? "the whole building" : floor?.name || "this floor";
  const count = counts[scope];
  const nothing = count === 0;
  const options = [
    ["floor", floor?.name || "This floor", counts.floor],
    ...(floorCount > 1 ? [["building", `Whole building (${floorCount} floors)`, counts.building]] : []),
  ];
  return (
    <Dialog open title={text.title} onClose={onClose} className="max-w-md!"
      footer={confirming ? <>
        <Button onClick={() => setConfirming(false)} className="mr-auto">Back</Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="danger" data-clear-confirm={kind} onClick={() => onClear(scope)}>Yes, {text.action.toLowerCase()}</Button>
      </> : <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="danger" disabled={nothing} data-clear-next={kind} onClick={() => setConfirming(true)}>{text.action}…</Button>
      </>}
    >
      {confirming ? (
        <div className="grid gap-2 text-ui-sm" data-clear-ask={kind}>
          <p><strong>Are you sure?</strong> This removes {text.what} of <strong>{target}</strong>.</p>
          <p className="hint">{text.keeps}</p>
        </div>
      ) : (
        <div className="grid gap-2 text-ui-sm">
          <p>Remove {text.what} from:</p>
          {options.map(([id, label, n]) => (
            <label key={id} className="flex items-center gap-2">
              <input type="radio" name={`clear-${kind}`} checked={scope === id} onChange={() => setScope(id)} />
              <span>{label}{Number.isFinite(n) ? ` — ${n === 0 ? "nothing to clear" : kind === "das" ? `${n} antenna${n === 1 ? "" : "s"}` : `${n} floor map${n === 1 ? "" : "s"}`}` : ""}</span>
            </label>
          ))}
          <p className="hint">{text.keeps}</p>
        </div>
      )}
    </Dialog>
  );
}
