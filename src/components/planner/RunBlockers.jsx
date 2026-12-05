import React from "react";
import { applyGeometryFixes } from "../../utils/buildingValidation.js";

// Under a Run prediction button that the checks turned off: what stops the run,
// and for a fault that can be undone safely (a room or wall drawn twice, a wall
// of no length, a door or window left without its room or wall) a button that
// removes it. "Fix all" removes every one of them in one undo step.
export default function RunBlockers({ report, mutate }) {
  if (!report?.blocking) return null;
  const errors = (report.findings || []).filter((f) => f.severity === "error");
  if (!errors.length) return null;
  const fixes = errors.filter((f) => f.fix).map((f) => f.fix);
  const apply = (list) => mutate((p) => applyGeometryFixes(p, list));
  return (
    <div className="run-blockers" role="alert" data-run-blockers>
      <strong>
        Run prediction is off: {errors.length} problem{errors.length === 1 ? "" : "s"} to fix first
      </strong>
      <ul>
        {errors.slice(0, 12).map((f, i) => (
          <li key={`${f.code}-${i}`}>
            <span>{f.message}</span>
            {f.fix && mutate && (
              <button type="button" data-run-fix onClick={() => apply([f.fix])} title="Remove it from the drawing (Undo brings it back)">
                {f.fix.label}
              </button>
            )}
          </li>
        ))}
      </ul>
      {errors.length > 12 && <small>… and {errors.length - 12} more in the checks below.</small>}
      {fixes.length > 1 && mutate && (
        <button type="button" className="primary" data-run-fix-all onClick={() => apply(fixes)}>
          Fix all {fixes.length}
        </button>
      )}
      {errors.length > fixes.length && (
        <small>
          {fixes.length ? "The others" : "These"} need a change on the floor plan: open the floor and correct the item named.
        </small>
      )}
    </div>
  );
}
