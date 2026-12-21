import React from "react";
import { Checkbox, Input, Select } from "../../ui/Controls.jsx";
import Field from "../../ui/Field.jsx";
import {
  emptyImportFloors,
  importDestinationText,
  setImportDestination,
} from "../../../utils/floorImportFlow.js";
import { drawingSize, replacementImpact } from "../../../utils/batchImport.js";

export default function DestinationStage({
  plan,
  rows,
  patch,
  settings,
  setRotation,
  stopReading,
  issues,
  floorsByRow,
}) {
  const floors = [...(plan.floors || [])].sort(
    (a, b) => (Number(a.elevation) || 0) - (Number(b.elevation) || 0),
  );
  const empty = emptyImportFloors(plan);
  return (
    <section className="grid gap-3" aria-label="Drawing destinations">
      <p className="m-0 text-ui-sm">
        Choose where each drawing belongs. Adding a floor keeps existing floors
        and planning in place.
      </p>
      {rows.map((row) => {
        const placement = row.placement || "above";
        const reference =
          row.relativeTo || row.targetFloorId || floors.at(-1)?.id || "";
        const level = floorsByRow.get(row.key);
        const impact =
          placement === "replace"
            ? replacementImpact(plan, row.targetFloorId)
            : null;
        const change = (value) =>
          patch(row.key, (cur) =>
            setImportDestination(
              cur,
              value,
              value === "first"
                ? empty[0]?.id
                : value === "below"
                  ? floors[0]?.id
                  : reference,
              plan,
            ),
          );
        return (
          <article
            key={row.key}
            className="grid gap-2 rounded-card border border-border-soft p-3"
            data-destination={row.key}
          >
            <strong>
              {row.fileName}
              {row.pageCount > 1 ? ` · page ${row.page + 1}` : ""}
            </strong>
            <div className="flex flex-wrap items-end gap-3">
              <label className="grid gap-1">
                Destination
                <Select
                  value={placement}
                  aria-label={`Destination of ${row.name}`}
                  onChange={(e) => change(e.target.value)}
                >
                  {(!floors.length || empty.length > 0) && (
                    <option value="first">
                      {empty.length === floors.length
                        ? "Create first floor / use empty floor"
                        : "Use an empty floor"}
                    </option>
                  )}
                  {floors.length > 0 && (
                    <>
                      <option value="above">Add above an existing floor</option>
                      <option value="below">Add below an existing floor</option>
                      <option value="replace">
                        Replace an existing floor's plan
                      </option>
                    </>
                  )}
                </Select>
              </label>
              {floors.length > 0 && (
                <label className="grid gap-1">
                  {placement === "replace"
                    ? "Floor to replace"
                    : "Reference floor"}
                  <Select
                    value={reference}
                    aria-label={`Reference floor of ${row.name}`}
                    onChange={(e) =>
                      patch(row.key, (cur) =>
                        setImportDestination(
                          cur,
                          placement,
                          e.target.value,
                          plan,
                        ),
                      )
                    }
                  >
                    {(placement === "first" ? empty : floors).map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {!["replace", "first"].includes(placement) ||
              !row.targetFloorId ? (
                <label className="grid gap-1">
                  New floor name
                  <Input
                    value={row.name}
                    onChange={(e) => patch(row.key, { name: e.target.value })}
                    aria-label={`Floor name of ${row.fileName}`}
                  />
                </label>
              ) : null}
            </div>
            <p className="m-0 text-ui-sm text-success" data-destination-summary>
              {importDestinationText(row, plan)}
              {level ? ` · elevation ${level.elevationM.toFixed(2)} m` : ""}
            </p>
            {impact && (
              <div className="grid gap-1 rounded-control bg-warning-soft p-2 text-ui-sm">
                <span>
                  {row.importMode === "image"
                    ? "Only the background picture is replaced. Existing geometry, equipment and cables stay."
                    : `Replaces ${impact.removes.rooms} rooms, ${impact.removes.interiorWalls} walls, doors, windows, furniture and the background on this floor. Existing equipment and cables stay; check their positions against the new drawing.`}
                </span>
                <label className="flex gap-2 items-center">
                  <Checkbox
                    checked={row.confirmReplace}
                    onChange={(e) =>
                      patch(row.key, { confirmReplace: e.target.checked })
                    }
                  />
                  I confirm replacement of this floor's plan.
                </label>
              </div>
            )}
            <details>
              <summary className="cursor-pointer text-ui-sm">
                Optional settings: heights, rotation and background
              </summary>
              <div className="flex flex-wrap gap-3 p-2">
                <Field
                  label="Floor-to-floor (m)"
                  type="number"
                  min={0.1}
                  value={row.floorToFloorM ?? settings.floorSpacingM}
                  onChange={(value) =>
                    patch(row.key, { floorToFloorM: Number(value) })
                  }
                />
                <Field
                  label="Clear height (m)"
                  type="number"
                  min={0.1}
                  value={row.clearHeightM ?? settings.clearHeightM}
                  onChange={(value) =>
                    patch(row.key, { clearHeightM: Number(value) })
                  }
                />
                <label>
                  Rotation
                  <Select
                    value={row.rotate}
                    aria-label={`Rotation of ${row.name}`}
                    onChange={(e) => setRotation(row, Number(e.target.value))}
                  >
                    {[0, 90, 180, 270].map((n) => (
                      <option key={n} value={n}>
                        {n}°
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="flex gap-2 items-center">
                  <Checkbox
                    checked={row.importMode === "image"}
                    onChange={(e) => {
                      const image = e.target.checked;
                      stopReading?.(row.key);
                      patch(row.key, (cur) => ({
                        importMode: image ? "image" : "advanced",
                        draft: null,
                        image: null,
                        detected: null,
                        status: drawingSize(cur) ? "calibrated" : "calibration-required",
                        review: "pending",
                        queued: false,
                      }));
                    }}
                  />
                  Background only for manual tracing
                </label>
              </div>
            </details>
          </article>
        );
      })}
      {issues
        .filter(
          (i) =>
            i.level === "error" && !/scale|calibrate|engineering/.test(i.text),
        )
        .map((i) => (
          <p key={i.text} className="m-0 text-error-strong" role="alert">
            {i.text}
          </p>
        ))}
    </section>
  );
}
