import assert from "node:assert/strict";
import test from "node:test";
import {
  bandChoices,
  frequencyChoices,
  newRadioUnit,
  operatorChoices,
  patchRadioUnit,
  radioUnitLabel,
  radioUnitProblems,
  technologyChoices,
} from "../src/infra/cellular/radioUnits.js";
import { changeDasType } from "../src/infra/cellular/das.js";

const bts = { id: "s", kind: "das", dasType: "source", name: "BTS1", floorId: "G", powerDbm: {} };

test("a new unit has only name, operator, technology, band and frequency, with no operator chosen", () => {
  const u = newRadioUnit(bts, "u1");
  assert.deepEqual(Object.keys(u).sort(), ["band", "freqMHz", "id", "name", "operator", "technology"]);
  assert.equal(u.name, "RU1");
  assert.equal(u.operator, "");
  assert.ok(radioUnitProblems(u).includes("choose the operator"));
});

test("drop-downs list the built-in choices, then the added ones, and keep the unit's own value", () => {
  assert.deepEqual(operatorChoices({ operator: ["BSNL"] }), ["Airtel", "VI", "JIO", "BSNL"]);
  assert.deepEqual(operatorChoices({}, "Old Op"), ["Airtel", "VI", "JIO", "Old Op"]);
  assert.deepEqual(technologyChoices({ technology: ["5G NSA"] }), ["GSM", "UMTS", "LTE", "NR", "5G NSA"]);
  assert.ok(bandChoices("LTE").includes("B3"));
  assert.deepEqual(bandChoices("GSM", { band: ["900"] }), ["900"]);
  const f = frequencyChoices({ frequency: ["2350", "850"] });
  assert.deepEqual(f.slice(0, 3), ["700", "850", "900"]);
  assert.ok(f.includes("2350"));
});

test("a complete unit has no problems and a short label", () => {
  const part = { ...bts, radioUnits: [newRadioUnit(bts, "u1")] };
  const done = patchRadioUnit(part, "u1", { operator: "JIO", technology: "NR", band: "n78", freqMHz: 3500 });
  assert.deepEqual(radioUnitProblems(done.radioUnits[0]), []);
  assert.equal(radioUnitLabel(done.radioUnits[0]), "RU1 · JIO · 5G NR n78 · 3500 MHz");
});

test("radio units stay on a source and leave with the source kind", () => {
  const part = { ...bts, radioUnits: [newRadioUnit(bts, "u1")] };
  const plan = { floors: [{ id: "G" }], sources: [part], cellular: { cables: [] } };
  assert.equal(changeDasType(plan, "s", "riser").plan.sources[0].radioUnits, undefined);
});
