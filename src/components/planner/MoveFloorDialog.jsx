// Move what is on one floor to another floor (a drawing imported onto the wrong level),
// or swap two floors' contents. Floor names and elevations stay; only the contents move.
import React, { useEffect, useState } from "react";
import { MOVE_PARTS, floorContents, floorsInOrder, moveKind } from "../../utils/moveFloorContents.js";

const describe = (c, parts) =>
  [
    parts.building && c.building ? `${c.building} building object${c.building === 1 ? "" : "s"}` : null,
    parts.picture && c.picture ? "the floor picture" : null,
    parts.equipment && c.equipment ? `${c.equipment} equipment item${c.equipment === 1 ? "" : "s"}` : null,
  ].filter(Boolean);

export default function MoveFloorDialog({ plan, currentFloorId, onMove, onClose }) {
  const floors = floorsInOrder(plan.floors);
  const [from, setFrom] = useState(currentFloorId || floors[0]?.id);
  // the first empty floor is the likely target, else the next floor up
  const [to, setTo] = useState(() => {
    const others = floors.filter((f) => f.id !== (currentFloorId || floors[0]?.id));
    const empty = others.find((f) => Object.values(floorContents(plan, f.id)).every((n) => !n));
    return (empty || others[0])?.id || "";
  });
  const [parts, setParts] = useState({ building: true, picture: true, equipment: true });
  useEffect(() => {
    const key = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  useEffect(() => {
    if (to === from) setTo(floors.find((f) => f.id !== from)?.id || "");
  }, [from]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (id) => plan.floors.find((f) => f.id === id)?.name || "";
  const source = floorContents(plan, from);
  const target = to ? floorContents(plan, to) : null;
  const chosen = Object.values(parts).some(Boolean);
  const moving = describe(source, parts);
  const coming = target ? describe(target, parts) : [];
  const kind = to && chosen ? moveKind(plan, from, to, parts) : "move";
  const nothing = chosen && !moving.length && !coming.length;
  const ready = to && to !== from && chosen && !nothing;

  const submit = (e) => {
    e.preventDefault();
    if (ready) onMove({ from, to, parts });
  };

  return (
    <div className="das-import-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="add-floor-dialog" role="dialog" aria-modal="true" aria-label="Move floor contents" onSubmit={submit} data-move-floor={kind}>
        <header>
          <strong>Move floor contents</strong>
          <button type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="add-floor-body">
          <p className="hint">
            Puts what is drawn on one floor onto another, for example a drawing imported onto the wrong level. The
            floors keep their names and elevations. Whatever the other floor already has is swapped back, so nothing
            is deleted.
          </p>
          <div className="add-floor-row">
            <label className="add-floor-field">
              From
              <select value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Move from floor">
                {floors.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="add-floor-field">
              To
              <select value={to} onChange={(e) => setTo(e.target.value)} aria-label="Move to floor">
                {floors
                  .filter((f) => f.id !== from)
                  .map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                      {Object.values(floorContents(plan, f.id)).every((n) => !n) ? " (empty)" : ""}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <div className="add-floor-copy">
            {MOVE_PARTS.map(([id, label]) => (
              <label key={id} className="add-floor-check">
                <input type="checkbox" checked={parts[id]} onChange={(e) => setParts((p) => ({ ...p, [id]: e.target.checked }))} />
                <span>{label}</span>
                <small>{id === "picture" ? (source.picture ? "yes" : "none") : source[id]}</small>
              </label>
            ))}
          </div>
          {ready && (
            <p className="notice" role="status" data-move-summary>
              {moving.length ? `Moves ${moving.join(", ")} from ${nameOf(from)} to ${nameOf(to)}.` : ""}
              {kind === "swap" ? ` ${nameOf(to)} already has ${coming.join(", ")}; that moves to ${nameOf(from)}.` : ""}
              {" "}One Undo puts everything back.
            </p>
          )}
          {nothing && <p className="hint">Neither floor has anything of the chosen kind.</p>}
        </div>
        <footer>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!ready} data-move-submit>
            {kind === "swap" ? `Swap with ${nameOf(to)}` : `Move to ${nameOf(to)}`}
          </button>
        </footer>
      </form>
    </div>
  );
}
