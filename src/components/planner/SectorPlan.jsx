// Optimise › Sectors & combiner (capacity): how many BTS sectors the building
// needs for its busy-hour users, which floors each sector serves, and which
// combiner output feeds which floors. Advice only: the plan is not changed.
// Logic: infra/cellular/sectorPlan.js (request) + rfcore/src/sectors.rs.
import React, { useState } from "react";
import Field from "../ui/Field.jsx";
import { designRequirements } from "../../infra/cellular/autoDesign.js";
import { CAPACITY_DEFAULTS, ROOM_KINDS, capacitySettings, drawnSectors, sectorPlan } from "../../infra/cellular/sectorPlan.js";

const one = (v) => (Number.isFinite(v) ? v.toFixed(1) : "–");

export default function SectorPlan({ plan, mutate }) {
  const [form, setForm] = useState(() => ({ ...capacitySettings(plan), minEirpDbm: designRequirements(plan).minEirpDbm }));
  const [result, setResult] = useState(null);
  const set = (k) => (v) => setForm((f) => ({ ...f, [k]: v }));
  const setKind = (k) => (v) => setForm((f) => ({ ...f, kinds: { ...f.kinds, [k]: v } }));

  const run = () => {
    const { minEirpDbm, ...settings } = form;
    setResult(sectorPlan(plan, { minEirpDbm: Number(minEirpDbm), settings }));
    // keep the figures typed for the next time
    mutate((p) => ({ ...p, cellular: { ...p.cellular, settings: { ...(p.cellular?.settings || {}), capacity: settings } } }));
  };
  const reset = () => setForm((f) => ({ ...CAPACITY_DEFAULTS, roomKinds: f.roomKinds, minEirpDbm: f.minEirpDbm }));
  const drawn = result && !result.problem ? drawnSectors(plan) : {};

  return (
    <div data-sector-plan>
      <p className="hint">
        Splits the building into BTS sectors by its busy-hour users, then says which combiner and which combiner output feeds which floors.
        The users come from the room areas; the figures below are planning defaults: type the operator’s figures when you have them.
        Nothing in the plan is changed.
      </p>
      <div className="inspector-fields">
        <Field label="Users one sector serves (busy hour)" type="number" min={1} value={form.sectorUsers} onChange={set("sectorUsers")} />
        <Field label="People using the network at the busy hour (%)" type="number" min={0} max={100} value={form.busyHourPct} onChange={set("busyHourPct")} />
        <Field label="Minimum EIRP (dBm)" type="number" value={form.minEirpDbm} onChange={set("minEirpDbm")} />
      </div>
      <details>
        <summary>Area per person and floors with no DAS yet</summary>
        <div className="inspector-fields">
          {Object.entries(ROOM_KINDS).map(([k, v]) => (
            <Field key={k} label={`${v.label} (m² per person)`} type="number" min={0} value={form.kinds[k]} onChange={setKind(k)} />
          ))}
          <Field label="Area one antenna covers (m², floors with no DAS)" type="number" min={1} value={form.m2PerAntenna} onChange={set("m2PerAntenna")} />
          <Field label="Cable and part loss on the floor (dB, floors with no DAS)" type="number" min={0} value={form.distributionDb} onChange={set("distributionDb")} />
          <Field label="Coupler loss above its value on the riser (dB)" type="number" min={0} value={form.couplerExcessDb} onChange={set("couplerExcessDb")} />
        </div>
        <p className="hint">A room’s kind is read from its name (office, meeting, hall, toilet, store, parking…). 0 m² per person: nobody is counted there.</p>
      </details>
      <div className="button-row">
        <button type="button" className="primary" onClick={run}>Plan sectors</button>
        <button type="button" onClick={reset}>Default figures</button>
      </div>

      {result?.problem && <p className="warn">{result.problem}</p>}
      {result && !result.problem && (
        <div data-sector-result>
          <p>
            <strong>{result.sectors.length} sector{result.sectors.length === 1 ? "" : "s"}</strong> for about {Math.round(result.floors.reduce((n, f) => n + f.users, 0))} busy-hour users
            ({result.sectorUsers} users a sector){Number.isFinite(result.outputDbm) ? `; BTS output ${one(result.outputDbm)} dBm on its weakest band` : ""}.
          </p>
          {result.warnings.map((w) => <p key={w} className="warn">{w}</p>)}
          <table className="mini-table">
            <thead><tr><th>Sector</th><th>Floors</th><th>Users</th><th>Load</th><th>Combiner</th></tr></thead>
            <tbody>
              {result.sectors.map((s) => (
                <tr key={s.index}>
                  <td>S{s.index}</td>
                  <td>{s.floorNames.join(", ")}</td>
                  <td>{Math.round(s.users)}</td>
                  <td>{one(s.loadPct)} %</td>
                  <td>{s.combiner ? `${s.combiner.name} (${one(s.combiner.lossDb)} dB)` : "none fits"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {result.sectors.map((s) => (
            <div key={s.index}>
              <h4>Sector S{s.index}: combiner outputs</h4>
              <ul>
                {s.zones.map((z) => (
                  <li key={z.output}>
                    Output {z.output} → {z.floorNames.join(", ")}{" "}
                    <span className={z.marginDb != null && z.marginDb < 0 ? "warn" : "hint"}>
                      ({z.marginDb == null ? "power not known" : z.marginDb >= 0 ? `${one(z.marginDb)} dB to spare` : `${one(-z.marginDb)} dB short`})
                    </span>
                  </li>
                ))}
              </ul>
              {s.splitAfter != null && <p className="warn">The combiner outputs are not enough: split after output {s.splitAfter} or add a line amplifier.</p>}
            </div>
          ))}
          <h4>Floors</h4>
          <table className="mini-table">
            <thead><tr><th>Floor</th><th>Area</th><th>People</th><th>Users</th><th>Needs at feed</th><th>Sectors drawn now</th></tr></thead>
            <tbody>
              {result.floors.map((f) => (
                <tr key={f.id}>
                  <td>{f.name}</td>
                  <td>{f.areaM2} m²</td>
                  <td>{f.people}</td>
                  <td>{one(f.users)}</td>
                  <td>{one(f.requiredDbm)} dBm{f.basis === "estimate" ? " (estimate: no DAS yet)" : ""}</td>
                  <td>{(drawn[f.id] || []).join(", ") || "–"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">
            Each sector is one cell of the BTS (its own radio unit output). Floors on one combiner output share it through riser couplers;
            “Needs at feed” is the power the floor’s feed needs on its weakest band for the minimum EIRP. Connect the outputs as shown, then run Fix EIRP.
          </p>
        </div>
      )}
    </div>
  );
}
