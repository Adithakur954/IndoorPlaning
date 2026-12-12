import { test } from "node:test";
import assert from "node:assert/strict";
import { linkRadioUnitCarriers, carrierFromUnit } from "../src/infra/cellular/radioUnitCarrierLink.js";
import { allocateRadioUnitPower } from "../src/infra/cellular/carrierMapping.js";

// RU1 as saved in a real project: Airtel NR n77, 43 dBm total, one port, a documented-only
// assignment made by default and the explicit policy with no power typed.
const ru = (over = {}) => ({
  id: "u1", name: "RU1", operator: "Airtel", technology: "NR", band: "n77", freqMHz: "",
  power: { value: 43, unit: "dBm", basis: "total" },
  ports: [{ id: "u1-p1", name: "P1" }],
  carrierAssignments: [{ id: "u1-a2", carrierId: null, portIds: ["u1-p1"], enabled: true, sectorId: "sector-1" }],
  powerAllocation: { shares: {}, policy: "explicit" },
  ...over,
});
const plan = (units, carriers = []) => ({
  sources: [{ id: "bts", kind: "das", dasType: "source", radioUnits: units }],
  cellular: { carriers, sectors: [], cables: [] },
});
let n = 0;
const newId = () => `c${++n}`;

test("a radio unit with operator, technology and band gets its carrier made and linked, at its rated power", () => {
  n = 0;
  const out = linkRadioUnitCarriers(plan([ru()]), { newId });
  const [carrier] = out.cellular.carriers;
  assert.equal(carrier.id, "c1");
  assert.deepEqual([carrier.name, carrier.operator, carrier.technology, carrier.band, carrier.source], ["Airtel n77", "Airtel", "NR", "n77", "radio-unit"]);
  assert.ok(carrier.freqMHz > 3300 && carrier.freqMHz < 4200);
  assert.ok(carrier.bandwidthMHz > 0);
  const unit = out.sources[0].radioUnits[0];
  assert.equal(unit.carrierAssignments[0].carrierId, "c1");
  assert.equal(unit.carrierAssignments[0].sectorId, "sector-1"); // what was there is kept
  assert.equal(unit.powerAllocation.policy, "equal");
  const power = allocateRadioUnitPower(unit);
  assert.equal(power.pairs[0].status, "ok");
  assert.equal(Math.round(power.pairs[0].allocatedDbm), 43);
  // linking again changes nothing
  assert.equal(linkRadioUnitCarriers(out, { newId }), out);
});

test("radio units of the same operator and band share one carrier; an existing carrier is reused", () => {
  n = 0;
  const two = linkRadioUnitCarriers(plan([ru(), ru({ id: "u2", name: "RU2", ports: [{ id: "u2-p1", name: "P1" }], carrierAssignments: [] })]), { newId });
  assert.equal(two.cellular.carriers.length, 1);
  assert.deepEqual(two.sources[0].radioUnits.map((u) => u.carrierAssignments[0].carrierId), ["c1", "c1"]);
  assert.deepEqual(two.sources[0].radioUnits[1].carrierAssignments[0].portIds, ["u2-p1"]);
  const mine = { id: "net", name: "Airtel 3.5", operator: "AIRTEL", technology: "NR", band: "n77", freqMHz: 3550, bandwidthMHz: 100 };
  const reused = linkRadioUnitCarriers(plan([ru()], [mine]), { newId });
  assert.deepEqual(reused.cellular.carriers, [mine]);
  assert.equal(reused.sources[0].radioUnits[0].carrierAssignments[0].carrierId, "net");
});

test("what the user chose is kept", () => {
  n = 0;
  // Documented only chosen in the drop-down
  const documented = plan([ru({ carrierAssignments: [{ id: "u1-a1", carrierId: null, documentedOnly: true, portIds: ["u1-p1"] }] })]);
  assert.equal(linkRadioUnitCarriers(documented, { newId }), documented);
  // a typed explicit power stays explicit
  const typed = linkRadioUnitCarriers(plan([ru({ powerAllocation: { policy: "explicit", shares: { "u1-a2@u1-p1": 40 } } })]), { newId });
  assert.equal(typed.sources[0].radioUnits[0].powerAllocation.policy, "explicit");
  // two channels of the same band and no frequency on the unit: the user chooses
  const a = { id: "a", operator: "Airtel", technology: "NR", band: "n77", freqMHz: 3500 };
  const b = { id: "b", operator: "Airtel", technology: "NR", band: "n77", freqMHz: 3600 };
  const both = plan([ru()], [a, b]);
  assert.equal(linkRadioUnitCarriers(both, { newId }), both);
  // ... unless its frequency says which
  assert.equal(linkRadioUnitCarriers(plan([ru({ freqMHz: 3600 })], [a, b]), { newId }).sources[0].radioUnits[0].carrierAssignments[0].carrierId, "b");
  // not enough stated: nothing happens
  const bare = plan([ru({ operator: "" })]);
  assert.equal(linkRadioUnitCarriers(bare, { newId }), bare);
});

test("a changed band moves the unit to the right carrier and the unused one goes", () => {
  n = 0;
  const first = linkRadioUnitCarriers(plan([ru()]), { newId });
  const changed = { ...first, sources: [{ ...first.sources[0], radioUnits: [{ ...first.sources[0].radioUnits[0], band: "n78" }] }] };
  const out = linkRadioUnitCarriers(changed, { newId });
  assert.deepEqual(out.cellular.carriers.map((c) => [c.id, c.band]), [["c2", "n78"]]);
  assert.equal(out.sources[0].radioUnits[0].carrierAssignments[0].carrierId, "c2");
  // a frequency edited in Network & RF keeps the link
  const edited = { ...out, cellular: { ...out.cellular, carriers: [{ ...out.cellular.carriers[0], freqMHz: 3450 }] } };
  assert.equal(linkRadioUnitCarriers(edited, { newId }), edited);
  // a carrier the user made in Network & RF is never removed
  const userMade = { ...out, cellular: { ...out.cellular, carriers: [...out.cellular.carriers, { id: "x", operator: "Jio", technology: "LTE", band: "B3" }] } };
  assert.equal(linkRadioUnitCarriers(userMade, { newId }).cellular.carriers.length, 2);
});

test("a carrier made from a unit takes its stated frequency and bandwidth", () => {
  const c = carrierFromUnit({ id: "u", operator: "Jio", technology: "LTE", band: "B40", freqMHz: 2350, bandwidthMHz: 20 }, "k");
  assert.deepEqual([c.id, c.name, c.freqMHz, c.bandwidthMHz, c.technology], ["k", "Jio B40", 2350, 20, "LTE"]);
});

test("a copied unit whose band changed does not pass the old band's frequency and bandwidth to its new carrier", () => {
  // RU1 (NR n78, 3500 MHz, 70 MHz) copied, then set to LTE B8 before its frequency was edited
  const carrier = carrierFromUnit(ru({ operator: "bsnl", technology: "LTE", band: "B8", freqMHz: 3500, bandwidthMHz: 70 }), "c9");
  assert.ok(carrier.freqMHz >= 925 && carrier.freqMHz <= 960);
  assert.ok(carrier.bandwidthMHz <= 35);
  // values that fit the band are kept
  const kept = carrierFromUnit(ru({ operator: "bsnl", technology: "LTE", band: "B8", freqMHz: 942.5, bandwidthMHz: 10 }), "c10");
  assert.deepEqual([kept.freqMHz, kept.bandwidthMHz], [942.5, 10]);
});

test("copy a 5G unit and make it 4G B8: frequencies follow the band, the carrier follows the unit, its port is used", async () => {
  const { patchRadioUnit, duplicateRadioUnit, radioUnitsOf } = await import("../src/infra/cellular/radioUnits.js");
  const { assignmentIssues, assignmentsOf } = await import("../src/infra/cellular/carrierMapping.js");
  n = 0;
  const five = ru({ operator: "bsnl", technology: "NR", band: "n78", freqMHz: 3500, ulFreqMHz: 3500, bandwidthMHz: 70, carrierAssignments: [], powerAllocation: undefined });
  let p = linkRadioUnitCarriers(plan([five]), { newId });
  const bts = () => p.sources[0];
  const setBts = (part) => { p = { ...p, sources: [part] }; p = linkRadioUnitCarriers(p, { newId }); };
  setBts(duplicateRadioUnit(bts(), "u1", "u2"));
  setBts(patchRadioUnit(bts(), "u2", { technology: "LTE" })); // n78 has no 4G twin by that name: pick the band
  setBts(patchRadioUnit(bts(), "u2", { band: "B8" }));
  let copy = radioUnitsOf(bts())[1];
  assert.deepEqual([copy.freqMHz, copy.ulFreqMHz, copy.duplex], [942.5, 897.5, "FDD"]);
  setBts(patchRadioUnit(bts(), "u2", { bandwidthMHz: 10 }));
  copy = radioUnitsOf(bts())[1];
  const b8 = p.cellular.carriers.find((c) => c.band === "B8");
  assert.deepEqual([b8.freqMHz, b8.bandwidthMHz], [942.5, 10]);
  const [a] = assignmentsOf(copy).filter((x) => x.carrierId);
  assert.equal(a.carrierId, b8.id);
  assert.deepEqual(a.portIds, copy.ports.map((x) => x.id));
  const ranges = new Map(copy.ports.map((x) => [x.id, { name: x.name, fromMHz: 925, toMHz: 960 }]));
  for (const x of assignmentsOf(copy))
    assert.deepEqual(assignmentIssues(p, copy, x, { carriers: p.cellular.carriers, portRanges: ranges }).filter((i) => i.level === "error"), []);
  // the 5G unit and its carrier are untouched
  const n78 = p.cellular.carriers.find((c) => c.band === "n78");
  assert.deepEqual([n78.freqMHz, n78.bandwidthMHz], [3500, 70]);
  // a new downlink moves the uplink and the carrier with it
  setBts(patchRadioUnit(bts(), "u2", { freqMHz: 950 }));
  assert.equal(radioUnitsOf(bts())[1].ulFreqMHz, 905);
  assert.equal(p.cellular.carriers.find((c) => c.band === "B8").freqMHz, 950);
});
