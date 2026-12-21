import React, { useEffect, useRef, useState } from "react";
import { applyGeometryFixes, repairFloors } from "../../utils/buildingValidation.js";
import { repairRecord, undoRepair } from "../../utils/geometryRepair.js";
import { syncWallBoundRooms } from "../../utils/geometryTopology.js";

// Under a Run prediction button that the checks turned off: what stops the run and
// how to clear it. "Fix all and run" repairs every fault that can be repaired and
// starts the prediction; each fault also has its own buttons, and Show selects it on
// the plan. What was done stays listed with an Undo that takes back only the repair.
export default function RunBlockers({ plan = null, report, mutate, busy = false, onShow = null, onRun = null }) {
  const [fixed, setFixed] = useState(null); // { done: [text], record }
  const runWhenClear = useRef(false);
  const blocking = Boolean(report?.blocking);
  // the checks follow the plan one render later: run once they agree
  useEffect(() => {
    if (!runWhenClear.current || !report || blocking || busy) return;
    runWhenClear.current = false;
    onRun?.();
  }, [report, blocking, busy, onRun]);

  const errors = blocking ? (report.findings || []).filter((f) => f.severity === "error") : [];
  const fixable = errors.filter((f) => f.fix);
  const keep = (next, done) => {
    const record = plan ? repairRecord(plan, next) : [];
    if (record.length) setFixed((old) => ({ done: [...(old?.done || []), ...done], record: [...record, ...(old?.record || [])] }));
  };
  const applyOne = (fix) => {
    if (plan) keep(syncWallBoundRooms(applyGeometryFixes(plan, [fix]), plan), [fix.done || fix.label]);
    mutate((p) => applyGeometryFixes(p, [fix]));
  };
  const canRun = Boolean(onRun) && fixable.length === errors.length;
  const fixAll = () => {
    const floorIds = [...new Set(fixable.map((f) => f.ref?.floorId).filter(Boolean))];
    const result = repairFloors(plan, floorIds, syncWallBoundRooms);
    keep(result.plan, result.done);
    runWhenClear.current = canRun && result.left === 0;
    mutate((p) => (p === plan ? result.plan : repairFloors(p, floorIds, syncWallBoundRooms).plan));
  };
  const undo = () => {
    runWhenClear.current = false;
    mutate((p) => undoRepair(p, fixed.record));
    setFixed(null);
  };

  return (
    <>
      {errors.length > 0 && !busy && (
        <div className="run-blockers" role="alert" data-run-blockers>
          <strong>
            Run prediction is off: {errors.length} problem{errors.length === 1 ? "" : "s"} to fix first
          </strong>
          {fixable.length > 0 && mutate && plan && (
            <button type="button" className="primary" data-run-fix-all onClick={fixAll}>
              Fix {fixable.length > 1 ? `all ${fixable.length}` : "it"}{canRun ? " and run" : ""}
            </button>
          )}
          <ul>
            {errors.slice(0, 12).map((f, i) => (
              <li key={`${f.code}-${i}`}>
                <span>{f.message}</span>
                {f.fix && mutate && (
                  <span className="run-fix-buttons">
                    {onShow && f.fix.item && (
                      <button type="button" data-run-show onClick={() => onShow(f.ref?.floorId, f.fix.item)} title="Select it on the plan">Show</button>
                    )}
                    <button type="button" data-run-fix onClick={() => applyOne(f.fix)} title="Undo brings it back">{f.fix.label}</button>
                    {f.fix.alt && (
                      <button type="button" data-run-fix-alt onClick={() => applyOne(f.fix.alt)} title="Undo brings it back">{f.fix.alt.label}</button>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {errors.length > 12 && <small>… and {errors.length - 12} more in the checks below.</small>}
          {errors.length > fixable.length && (
            <small>{fixable.length ? "The others need" : "This needs"} a change from you: correct the item named.</small>
          )}
        </div>
      )}
      {fixed && (
        <div className="run-fixed" role="status" data-run-fixed>
          <strong>Fixed automatically</strong>
          <ul>{[...new Set(fixed.done)].map((text) => {
            const times = fixed.done.filter((x) => x === text).length;
            return <li key={text}>{text}{times > 1 ? ` (${times})` : ""}</li>;
          })}</ul>
          <button type="button" data-run-undo disabled={busy} onClick={undo}>Undo the fix</button>
        </div>
      )}
    </>
  );
}
