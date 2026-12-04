// Design Plan presentation controls: what is drawn (floor, equipment type,
// BTS, operator / carrier, the selected part's branch) and the floor a dragged
// part will land on. Presentation only: hidden or filtered parts stay in the
// project, on their floors and in every calculation.
import React from "react";
import { Badge, Button, Checkbox, Select } from "../ui/Controls.jsx";

const TYPES = [
  ["all", "All equipment"],
  ["source", "BTS"],
  ["riser", "Shafts"],
  ["coupler", "Couplers"],
  ["splitter", "Splitters"],
  ["combiner", "Combiners"],
  ["antenna", "Antennas"],
];

export function DesignPlanFilters({ plan, filter, onFilter, signalOptions, hiddenCount, onShowHidden, onShowAll, filtered, canBranch }) {
  const set = (fields) => onFilter({ ...filter, ...fields });
  const floors = [...(plan.floors || [])].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
  const btss = (plan.sources || []).filter((s) => s.kind === "das" && s.dasType === "source");
  const active = filter.floorId !== "all" || filter.type !== "all" || filter.btsId !== "all" || filter.signal !== "all" || filter.branch;
  return (
    <div className="flex flex-none flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-border-soft bg-panel px-3 py-1.5" role="group" aria-label="Design plan visibility">
      <span className="text-ui-sm font-semibold text-text-secondary">Show</span>
      <span className="w-36 shrink-0">
        <Select aria-label="Floor" value={filter.floorId} onChange={(e) => set({ floorId: e.target.value })}>
          <option value="all">All floors</option>
          {floors.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </Select>
      </span>
      <span className="w-36 shrink-0">
        <Select aria-label="Equipment type" value={filter.type} onChange={(e) => set({ type: e.target.value })}>
          {TYPES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </span>
      {btss.length > 1 && (
        <span className="w-40 shrink-0">
          <Select aria-label="BTS" value={filter.btsId} onChange={(e) => set({ btsId: e.target.value })}>
            <option value="all">Every BTS</option>
            {btss.map((b) => (
              <option key={b.id} value={b.id}>
                Fed by {b.name || "BTS"}
              </option>
            ))}
          </Select>
        </span>
      )}
      <span className="w-52 shrink-0">
        <Select aria-label="Operator or carrier" value={filter.signal} onChange={(e) => set({ signal: e.target.value })}>
          <option value="all">Every operator and carrier</option>
          {[...new Set(signalOptions.map((o) => o.group))].filter((g) => g === "Operator" || g === "Carrier").map((g) => (
            <optgroup key={g} label={g}>
              {signalOptions.filter((o) => o.group === g).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </span>
      <label className={`flex items-center gap-1 text-ui-sm ${canBranch || filter.branch ? "text-text" : "text-muted"}`} title="Only the selected part's branch: the path to its source and everything it feeds">
        <Checkbox checked={filter.branch} disabled={!canBranch && !filter.branch} onChange={(e) => set({ branch: e.target.checked })} />
        Selected branch only
      </label>
      {active && (
        <Button size="sm" variant="ghost" onClick={() => onFilter({ floorId: "all", type: "all", btsId: "all", signal: "all", branch: false })}>
          Clear filters
        </Button>
      )}
      {filtered && <Badge variant="neutral">Filtered view: hidden parts are still calculated</Badge>}
      <span className="flex-1" />
      {hiddenCount > 0 && (
        <>
          <Button size="sm" variant="ghost" onClick={onShowHidden} title="Choose hidden parts and cables to show again">
            Hidden ({hiddenCount})
          </Button>
          <Button size="sm" onClick={onShowAll}>
            Show all
          </Button>
        </>
      )}
    </div>
  );
}

/** The floor a dragged part will be dropped on (moving it there when it is another floor). */
export function DropIndicator({ name, from, to }) {
  if (!to) return null;
  const moving = from && to.id !== from.id;
  return (
    <div
      className={`pointer-events-none flex flex-none items-center gap-1.5 border-b px-3 py-1 text-ui-sm font-semibold ${
        moving ? "border-warning bg-warning-soft text-warning-strong" : "border-border-soft bg-success-soft text-success"
      }`}
      role="status"
      aria-live="polite"
    >
      {moving ? `Drop to move ${name} from ${from.name} to ${to.name} (installation floor changes; cables kept)` : `${name}: schematic position on ${to.name} only`}
    </div>
  );
}
