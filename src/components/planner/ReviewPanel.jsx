import React from "react";
import { validateBuilding } from "../../utils/buildingValidation.js";

const pct = (c) => (c == null ? "" : `${Math.round(c * 100)}%`);

// Items read from a drawing that the detector was unsure about, least certain
// first. Confirming one clears its mark.
export function reviewItems(plan, floorId) {
  const on = (x) => x.floorId === floorId && x.needsReview;
  return [
    ...plan.rooms.filter(on).map((x) => ({
      type: "room",
      id: x.id,
      title: x.name,
      confidence: x.confidence,
      notes: x.reviewNotes || [],
    })),
    ...plan.doors.filter(on).map((x) => ({
      type: "door",
      id: x.id,
      title: x.detectedKind === "opening" ? "Opening (door or window?)" : "Door",
      confidence: x.confidence,
      notes: x.reviewNotes || [],
    })),
    ...plan.windows.filter(on).map((x) => ({
      type: "window",
      id: x.id,
      title: "Window",
      confidence: x.confidence,
      notes: x.reviewNotes || [],
    })),
    ...plan.interiorWalls.filter(on).map((x) => ({
      type: "wall",
      id: x.id,
      title: x.name || "Wall",
      confidence: x.confidence,
      notes: [],
    })),
  ].sort((a, b) => (a.confidence ?? 0) - (b.confidence ?? 0));
}

export default function ReviewPanel({ plan, floorId, onSelect, onConfirm, onFix }) {
  const items = reviewItems(plan, floorId);
  const checks = validateBuilding(plan, floorId);
  const problems = [...checks.errors, ...checks.warnings];
  if (!items.length && !problems.length) return null;
  return (
    <>
      {problems.length > 0 && (
        <section className="review-panel">
          <strong>Geometry checks ({problems.length})</strong>
          {checks.errors.map((e, i) => (
            <small key={`${e}-${i}`} className="warn">
              ✖ {e}
              {onFix && checks.errorFixes[i] && (
                <button type="button" className="review-fix" data-geometry-fix onClick={() => onFix([checks.errorFixes[i]])}
                  title="Remove it from the drawing (Undo brings it back)">
                  {checks.errorFixes[i].label}
                </button>
              )}
            </small>
          ))}
          {onFix && checks.errorFixes.filter(Boolean).length > 1 && (
            <button type="button" data-geometry-fix-all onClick={() => onFix(checks.errorFixes.filter(Boolean))}>
              Fix all {checks.errorFixes.filter(Boolean).length}
            </button>
          )}
          {checks.warnings.map((w) => (
            <small key={w}>⚠ {w}</small>
          ))}
        </section>
      )}
      {items.length > 0 && (
    <section className="review-panel">
      <strong>To review ({items.length})</strong>
      <small>
        Read from the drawing with low confidence. Fix or confirm each one; the
        least certain come first.
      </small>
      {items.map((item) => (
        <div key={`${item.type}-${item.id}`} className="review-item">
          <button type="button" onClick={() => onSelect({ type: item.type, id: item.id })}>
            {item.title} <em>{pct(item.confidence)}</em>
          </button>
          <button type="button" title="This is correct" onClick={() => onConfirm(item)}>
            ✓
          </button>
          {item.notes.map((n) => (
            <small key={n}>{n}</small>
          ))}
        </div>
      ))}
      <button
        type="button"
        onClick={() => items.forEach(onConfirm)}
        title="Mark everything listed here as checked"
      >
        Confirm all
      </button>
    </section>
      )}
    </>
  );
}
