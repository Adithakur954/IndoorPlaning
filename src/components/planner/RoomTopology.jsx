import React from "react";
import Field from "../ui/Field.jsx";
import InfoPopover from "../ui/InfoPopover.jsx";
import {
  resolveWallConflict,
  roomMetrics,
  wallConflictsOf,
} from "../../utils/geometryTopology.js";
import { uid } from "../../models/plan.js";
import {
  formatArea,
  formatLength,
  useMeasurementUnit,
} from "../../utils/measurementUnits.jsx";

const MATERIALS = ["drywall", "wood", "glass", "brick", "concrete", "metal"];

// A room found from walls: its measurements and the walls around it, each with
// its own material (a wall shared with another room is one wall for both).
export default function RoomTopology({ room, plan, mutate, onSelectWall }) {
  const unit = useMeasurementUnit();
  const [conflictError, setConflictError] = React.useState("");
  if (!room?.wallBound) return null;
  const conflicts = wallConflictsOf(plan, room.floorId, room);
  const settle = (id, choice) => {
    const result = resolveWallConflict(plan, id, choice, uid);
    setConflictError(result.error || "");
    if (!result.error) mutate(() => result.plan);
  };
  const m = roomMetrics(plan, room);
  const names = new Map((plan.rooms || []).map((r) => [r.id, r.name || r.id]));
  const sharedWith = (wallId) =>
    (plan.rooms || [])
      .filter(
        (r) =>
          r.id !== room.id && r.wallBound && (r.wallIds || []).includes(wallId),
      )
      .map((r) => names.get(r.id));
  const setMaterial = (wallId, material) =>
    mutate((p) => ({
      ...p,
      interiorWalls: p.interiorWalls.map((w) =>
        w.id === wallId ? { ...w, material } : w,
      ),
    }));
  return (
    <div className="room-materials room-topology">
      <h4 className="flex items-center gap-1">Room from walls <InfoPopover title="Room from walls" description="This room outline follows its boundary walls. Move a wall or corner to reshape it, draw a wall across the room to split it, or delete a dividing wall to merge rooms." /></h4>
      <div className="mini-stat">
        Area {formatArea(m.area, unit, 2)} (net inside walls{" "}
        {formatArea(m.netArea, unit, 2)}) · perimeter{" "}
        {formatLength(m.perimeter, unit)} · volume{" "}
        {(m.volume * (unit === "ft" ? 35.3147 : 1)).toFixed(1)}{" "}
        {unit === "ft" ? "ft³" : "m³"}
      </div>
      <div className="mini-stat">
        Ceiling height {formatLength(m.ceilingHeight, unit)}
        {room.holes?.length
          ? ` · ${room.holes.length} opening(s) in the floor area (shaft / courtyard)`
          : ""}
      </div>
      {m.adjacentRoomIds.length > 0 && (
        <div className="mini-stat">
          Next to: {m.adjacentRoomIds.map((id) => names.get(id)).join(", ")}
        </div>
      )}
      {conflicts.map((c) => (
        <div className="review-note" key={c.id}>
          <small>
            Two walls were drawn on the same{" "}
            {formatLength(Math.hypot(c.x2 - c.x1, c.z2 - c.z1), unit)} stretch:{" "}
            {c.keptLabel} ({c.keptMaterial}, {formatLength(c.keptHeight, unit)}{" "}
            high) was kept; the other was {c.lostMaterial},{" "}
            {formatLength(c.lostHeight, unit)} high
            {c.lostThickness != null
              ? `, ${formatLength(c.lostThickness, unit)} thick`
              : ""}
            . Which is right?
          </small>
          <button type="button" onClick={() => settle(c.id, "kept")}>
            Keep {c.keptMaterial}
          </button>
          {c.keptType !== "boundary" && (
            <button type="button" onClick={() => settle(c.id, "lost")}>
              Use {c.lostMaterial}
            </button>
          )}
        </div>
      ))}
      {conflictError && <small className="hint">{conflictError}</small>}
      {m.walls.map((w, i) => {
        const shared = sharedWith(w.id);
        return (
          <React.Fragment key={w.id}>
            <Field
              label={`Wall ${i + 1} · ${formatLength(w.length, unit)} · ${formatLength(w.height, unit)} high · ${formatLength(w.thickness, unit)} thick${
                shared.length ? ` (shared with ${shared.join(", ")})` : ""
              }`}
              value={w.material}
              options={MATERIALS}
              onChange={(value) => setMaterial(w.id, value)}
            />
            {onSelectWall && (
              <button
                type="button"
                className="link-button"
                onClick={() => onSelectWall(w.id)}
              >
                Select wall {i + 1}
              </button>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
