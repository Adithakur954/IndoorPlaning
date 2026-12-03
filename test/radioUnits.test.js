import assert from "node:assert/strict";
import test from "node:test";
import {
  addRadioUnit,
  bandChoices,
  btsIssues,
  btsNodeLines,
  cleanOptionValue,
  convertPower,
  dbmToWatts,
  duplicateEquipmentIds,
  duplicateRadioUnit,
  frequencyChoices,
  moveRadioUnit,
  newRadioUnit,
  normalizeRadioUnit,
  operatorChoices,
  optionChoices,
  patchBts,
  patchRadioUnit,
  radioUnitIssues,
  radioUnitLabel,
  radioUnitPower,
  radioUnitProblems,
  radioUnitsOf,
  removeRadioUnit,
  setPortCount,
  setRadioUnitEnabled,
  technologyChoices,
  wattsToDbm,
} from "../src/infra/cellular/radioUnits.js";
import { changeDasType, dasPowers, newDasPart } from "../src/infra/cellular/das.js";
import { applyDasDesign, dasBudgetInput, dasDesignInput, rfNetworkSources } from "../src/infra/cellular/designInput.js";
import { cellularStamp, cellularStampMatches } from "../src/utils/savedResults.js";
import { dasPlan } from "./fixtures/predictionPlans.js";

const bts = { id: "s", kind: "das", dasType: "source", name: "BTS1", floorId: "G", powerDbm: {} };
const issueText = (unit, ctx) => radioUnitIssues(unit, ctx).map((i) => `${i.level}:${i.field}`);
const complete = (fields = {}) => ({ id: "u", name: "RU1", operator: "JIO", technology: "NR", band: "n78", freqMHz: 3500, ...fields });

// ---------- BTS and radio unit records

test("several BTS can be placed and each keeps its own configuration and radio units", () => {
  let plan = { floors: [{ id: "G" }], rooms: [], sources: [], cellular: { carriers: [], cables: [] } };
  const a = newDasPart(plan, "source", "G", { x: 0, z: 0 }, "bts-a");
  plan = { ...plan, sources: [a] };
  const b = newDasPart(plan, "source", "G", { x: 5, z: 0 }, "bts-b");
  assert.notEqual(a.name, b.name);
  let first = patchBts(addRadioUnit(addRadioUnit(a, "a1"), "a2"), { equipmentId: "BTS-A", manufacturer: "Acme" });
  let second = patchBts(addRadioUnit(b, "b1"), { equipmentId: "BTS-B" });
  first = patchRadioUnit(first, "a1", { operator: "Op A" });
  second = patchRadioUnit(second, "b1", { operator: "Op B" });
  assert.deepEqual(radioUnitsOf(first).map((u) => u.id), ["a1", "a2"]);
  assert.deepEqual(radioUnitsOf(first).map((u) => u.name), ["RU1", "RU2"]);
  assert.equal(radioUnitsOf(second)[0].operator, "Op B");
  assert.equal(radioUnitsOf(first)[0].operator, "Op A");
  assert.equal(first.bts.manufacturer, "Acme");
  assert.equal(second.bts.manufacturer, undefined);
  assert.equal(first.operator, undefined, "no operator is given to a BTS");
});

test("a new unit has no operator and is a draft until the required fields are filled", () => {
  const u = newRadioUnit(bts, "u1");
  assert.equal(u.operator, "");
  assert.deepEqual(radioUnitProblems(u), ["choose the operator", "choose the band", "choose the frequency"]);
  assert.deepEqual(radioUnitProblems(complete()), []);
});

test("units are edited, switched off, deleted and reordered by their stable id", () => {
  let part = ["u1", "u2", "u3"].reduce((p, id) => addRadioUnit(p, id), bts);
  part = patchRadioUnit(part, "u2", { name: "Main", operator: "JIO" });
  part = moveRadioUnit(part, "u3", -2);
  assert.deepEqual(radioUnitsOf(part).map((u) => u.id), ["u3", "u1", "u2"]);
  assert.equal(moveRadioUnit(part, "u3", -1), part, "the first unit cannot move up");
  part = setRadioUnitEnabled(part, "u1", false);
  assert.equal(radioUnitsOf(part)[1].enabled, false);
  part = removeRadioUnit(part, "u3");
  assert.deepEqual(radioUnitsOf(part).map((u) => [u.id, u.name]), [["u1", "RU1"], ["u2", "Main"]]);
  // a new unit takes a name not in use
  assert.equal(radioUnitsOf(addRadioUnit(part, "u4")).at(-1).name, "RU3");
});

test("a duplicate gets its own id, port ids and name, sits after the original, and leaves the equipment ID empty", () => {
  let part = { ...bts, radioUnits: [complete({ id: "u1", equipmentId: "RU-001", mimo: "4x4 MIMO" })] };
  part = setPortCount(part, "u1", 4);
  part = duplicateRadioUnit(part, "u1", "u2");
  part = duplicateRadioUnit(part, "u1", "u3");
  const [one, copy3, copy2] = radioUnitsOf(part);
  assert.deepEqual(radioUnitsOf(part).map((u) => u.id), ["u1", "u3", "u2"]);
  assert.equal(copy2.name, "RU1 copy");
  assert.equal(copy3.name, "RU1 copy 2");
  assert.equal(copy2.equipmentId, "");
  assert.equal(copy2.mimo, "4x4 MIMO");
  assert.deepEqual(copy2.ports.map((p) => p.id), ["u2-p1", "u2-p2", "u2-p3", "u2-p4"]);
  assert.ok(one.ports.every((p) => !copy2.ports.some((q) => q.id === p.id)));
  // editing the copy leaves the original alone
  part = patchRadioUnit(part, "u2", { band: "n77" });
  assert.equal(radioUnitsOf(part)[0].band, "n78");
});

test("RF ports keep their ids when the count changes; a bad count is refused", () => {
  let part = { ...bts, radioUnits: [complete({ id: "u1" })] };
  assert.deepEqual(normalizeRadioUnit(radioUnitsOf(part)[0]).ports, [{ id: "u1-p1", name: "P1" }]);
  part = setPortCount(part, "u1", 3);
  part = setPortCount(part, "u1", 2);
  part = setPortCount(part, "u1", 3);
  assert.deepEqual(radioUnitsOf(part)[0].ports.map((p) => p.id), ["u1-p1", "u1-p2", "u1-p4"]);
  for (const bad of [0, -1, 1.5, "x", 65]) assert.throws(() => setPortCount(part, "u1", bad), /whole number/);
});

test("an older unit (name, operator, technology, band, frequency) loads with its values unchanged", () => {
  const old = { id: "u1", name: "RU1", operator: "JIO", technology: "NR", band: "n78", freqMHz: 3500 };
  const unit = normalizeRadioUnit(old);
  for (const [key, value] of Object.entries(old)) assert.equal(unit[key], value);
  assert.equal(unit.enabled, true);
  assert.deepEqual(unit.power, { value: "", unit: "dBm", basis: "total" });
  assert.equal(radioUnitLabel(unit), "RU1 · JIO · 5G NR n78 · 3500 MHz");
});

test("changing a part to another kind drops its BTS record; changing back to a BTS keeps the units", () => {
  const part = { ...bts, radioUnits: [newRadioUnit(bts, "u1")] };
  const plan = { floors: [{ id: "G" }], sources: [part], cellular: { cables: [] } };
  assert.equal(changeDasType(plan, "s", "riser").plan.sources[0].radioUnits, undefined);
});

// ---------- power

test("watts and dBm convert exactly and the power basis is never changed", () => {
  assert.equal(wattsToDbm(1), 30);
  assert.equal(wattsToDbm(20).toFixed(4), "43.0103");
  assert.ok(Math.abs(dbmToWatts(43) - 19.9526) < 1e-4);
  assert.ok(Math.abs(dbmToWatts(wattsToDbm(40)) - 40) < 1e-9);
  const perPort = { value: 40, unit: "W", basis: "port" };
  assert.deepEqual(convertPower(perPort, "dBm"), { value: 46.02, unit: "dBm", basis: "port" });
  assert.deepEqual(convertPower({ value: 46.02, unit: "dBm", basis: "carrier" }, "W"), { value: 39.9945, unit: "W", basis: "carrier" });
  assert.deepEqual(convertPower({ value: "", unit: "dBm", basis: "total" }, "W"), { value: "", unit: "W", basis: "total" });
  const p = radioUnitPower(complete({ power: { value: 20, unit: "W", basis: "total" } }));
  assert.ok(Math.abs(p.dbm - 43.0103) < 1e-4);
  assert.equal(p.basis, "total");
});

// ---------- validation

test("numbers, bands, duplex, bandwidth, power, ports and sectors are checked; drafts stay saved", () => {
  const sectors = [{ id: "s1", name: "Sector 1" }];
  assert.deepEqual(issueText(complete({ duplex: "TDD", bandwidthMHz: 100, sectorId: "s1", power: { value: 20, unit: "W", basis: "port" } }), { sectors }), []);
  assert.deepEqual(issueText(complete({ freqMHz: -5 })), ["error:freqMHz"]);
  assert.deepEqual(issueText(complete({ bandwidthMHz: 0 })), ["error:bandwidthMHz"]);
  assert.deepEqual(issueText(complete({ freqMHz: 2100 })), ["warning:freqMHz"]);
  assert.deepEqual(issueText(complete({ duplex: "FDD" })), ["error:duplex"]);
  assert.deepEqual(issueText(complete({ duplex: "XDD" })), ["error:duplex"]);
  assert.deepEqual(issueText(complete({ bandwidthMHz: 700 })), ["error:bandwidthMHz", "warning:bandwidthMHz"]);
  assert.deepEqual(issueText(complete({ bandwidthMHz: 33 })), ["warning:bandwidthMHz"]);
  assert.deepEqual(issueText(complete({ ulFreqMHz: 3400 })), ["warning:ulFreqMHz"]);
  assert.deepEqual(issueText(complete({ technology: "LTE", band: "B3", freqMHz: 1842.5, ulFreqMHz: 1842.5 })), ["warning:ulFreqMHz"]);
  assert.deepEqual(issueText(complete({ band: "n258" })), ["warning:band"]);
  assert.deepEqual(issueText(complete({ technology: "GSM", band: "900", freqMHz: 947 })), ["warning:technology"]);
  assert.deepEqual(issueText(complete({ power: { value: 0, unit: "W", basis: "total" } })), ["error:power"]);
  assert.deepEqual(issueText(complete({ power: { value: 95, unit: "dBm", basis: "total" } })), ["error:power"]);
  assert.deepEqual(issueText(complete({ power: { value: 43, unit: "dBm", basis: "" } })), ["error:power"]);
  assert.deepEqual(issueText(complete({ sectorId: "gone" }), { sectors }), ["error:sectorId"]);
  assert.deepEqual(issueText(complete({ ports: [] })).length, 0, "an empty port list is given one port when loaded");
  // a draft is not an error: missing fields only
  assert.deepEqual(issueText({ id: "d", name: "", technology: "" }).every((x) => x.startsWith("missing:")), true);
});

test("equipment IDs must be unique across every BTS and radio unit of the project", () => {
  const a = { ...bts, id: "a", bts: { equipmentId: "EQ-1" }, radioUnits: [complete({ id: "u1", equipmentId: "eq-2" })] };
  const b = { ...bts, id: "b", bts: { equipmentId: "EQ-2 " }, radioUnits: [complete({ id: "u2", equipmentId: "EQ-3" })] };
  const plan = { sources: [a, b, { id: "ant", kind: "cellular", equipmentId: "EQ-1" }] };
  const duplicateIds = duplicateEquipmentIds(plan);
  assert.deepEqual([...duplicateIds], ["eq-2"]);
  assert.deepEqual(issueText(a.radioUnits[0], { duplicateIds }), ["error:equipmentId"]);
  assert.deepEqual(issueText(b.radioUnits[0], { duplicateIds }), []);
  assert.deepEqual(btsIssues(b, { duplicateIds }).map((i) => i.field), ["equipmentId"]);
  assert.deepEqual(btsIssues({ bts: { dimensions: { widthMm: -1, heightMm: 600 } } }).map((i) => i.field), ["widthMm"]);
});

// ---------- drop-down choices

test("drop-downs list built-in choices, then added ones, then the unit's own value, without duplicates", () => {
  assert.deepEqual(operatorChoices({ operator: ["BSNL", "jio"] }), ["Airtel", "VI", "JIO", "BSNL"]);
  assert.deepEqual(operatorChoices({}, "Old Op"), ["Airtel", "VI", "JIO", "Old Op"]);
  assert.deepEqual(technologyChoices({ technology: ["5G NSA"] }), ["GSM", "UMTS", "LTE", "NR", "5G NSA"]);
  assert.ok(bandChoices("LTE").includes("B3"));
  assert.deepEqual(bandChoices("GSM", { band: ["900"] }), ["900"]);
  const f = frequencyChoices({ frequency: ["2350", "850"] });
  assert.deepEqual(f.slice(0, 3), ["700", "850", "900"]);
  assert.ok(f.includes("2350"));
  // a known band offers its downlink centre, not the band name
  assert.deepEqual(optionChoices("frequency", {}, "", { technology: "LTE", band: "B8" }).map((c) => c.value), ["942.5"]);
  const makers = optionChoices("manufacturer", { manufacturer: ["Acme"] }, "Removed Co");
  assert.deepEqual(makers, [{ value: "Acme", custom: true }, { value: "Removed Co", custom: false, inUse: true }]);
  assert.deepEqual(optionChoices("bandwidth", { bandwidth: ["7"] }).map((c) => c.value).slice(0, 5), ["1.4", "3", "5", "7", "10"]);
});

test("typed option values are cleaned and invalid ones refused", () => {
  assert.equal(cleanOptionValue("operator", "  BSNL "), "BSNL");
  assert.equal(cleanOptionValue("frequency", "2350.0"), "2350");
  assert.equal(cleanOptionValue("bandwidth", "20"), "20");
  assert.throws(() => cleanOptionValue("frequency", "abc"), /MHz/);
  assert.throws(() => cleanOptionValue("bandwidth", "0"), /bandwidth/);
  assert.throws(() => cleanOptionValue("operator", " "), /1 to 80/);
  assert.throws(() => cleanOptionValue("vendor", "x"), /Unknown/);
});

// ---------- design plan box

test("the BTS box on the design plan lists at most five lines, the rest as '+N more'", () => {
  let part = bts;
  for (let i = 1; i <= 8; i++) part = addRadioUnit(part, `u${i}`);
  part = setRadioUnitEnabled(part, "u2", false);
  const lines = btsNodeLines(part);
  assert.equal(lines.length, 5);
  assert.equal(lines[1].enabled, false);
  assert.equal(lines[4].text, "+4 more");
  assert.equal(btsNodeLines(bts).length, 0);
});

// ---------- the RF calculation is not changed by radio units

test("radio units and BTS details never reach the RF worker, the link budget or the prediction stamp", () => {
  const plan = dasPlan();
  const before = dasPowers(plan, plan.cellular.carriers[0]);
  const stamp = cellularStamp(plan, dasDesignInput(plan, "b2300", null));
  const budget = JSON.stringify(dasBudgetInput(plan, plan.cellular.carriers[0]));
  let src = plan.sources.find((s) => s.id === "src");
  src = patchBts(addRadioUnit(src, "ru-1"), { equipmentId: "BTS-1", manufacturer: "Acme" });
  src = patchRadioUnit(src, "ru-1", { power: { value: 80, unit: "W", basis: "total" }, operator: "Op" });
  const edited = { ...plan, sources: plan.sources.map((s) => (s.id === "src" ? src : s)) };
  assert.deepEqual(dasPowers(edited, edited.cellular.carriers[0]), before);
  assert.equal(JSON.stringify(dasBudgetInput(edited, edited.cellular.carriers[0])), budget);
  assert.equal(cellularStamp(edited, dasDesignInput(edited, "b2300", null)), stamp);
  assert.ok(rfNetworkSources(edited).every((s) => !("radioUnits" in s) && !("bts" in s)));
  // an older stamp that still carried radio units matches too
  const legacy = cellularStamp(edited, { ...dasDesignInput(edited, "b2300", null), network: { ...dasDesignInput(edited, "b2300", null).network, sources: edited.sources } });
  assert.ok(cellularStampMatches(legacy, stamp));
});

test("applying an optimized design keeps each BTS's record and radio units", () => {
  const plan = dasPlan();
  const src = patchBts(addRadioUnit(plan.sources.find((s) => s.id === "src"), "ru-1"), { equipmentId: "BTS-1" });
  const withUnits = { ...plan, sources: plan.sources.map((s) => (s.id === "src" ? src : s)) };
  // the worker answers with its own copy of the parts, without these fields
  const design = { sources: rfNetworkSources(withUnits), cables: withUnits.cellular.cables };
  const applied = applyDasDesign(withUnits, design).sources.find((s) => s.id === "src");
  assert.deepEqual(applied.radioUnits, src.radioUnits);
  assert.deepEqual(applied.bts, src.bts);
});
