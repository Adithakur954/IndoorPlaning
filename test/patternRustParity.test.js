// Uploaded antenna patterns (.msi): the RF engine in Rust (rfcore/src/pattern.rs)
// reads and resamples them exactly as the planner's JavaScript reference
// (antennaPattern.js parseMsi + msiPattern) did, and the project keeps the
// files, the user's choice (uploaded or datasheet) and what each run used.

import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { msiPattern, parseMsi, patternFor } from "../src/infra/cellular/antennaPattern.js";
import { rfPatternParseRust, rfReady } from "../src/infra/cellular/rfEngine.js";
import {
  displayCuts, parsePatternFiles, patternChoiceRows, patternUse, pendingPatternChoices, readPatternUpload,
  runPatterns, withPatternChoices, withPatterns, withoutPattern,
} from "../src/infra/cellular/patternUpload.js";
import { antennaModels } from "../src/infra/cellular/model.js";
import { dasBudgetInput, dasDesignInput } from "../src/infra/cellular/designInput.js";
import { rng } from "./helpers/rfCompare.js";
import { eirpPlan } from "./helpers/eirpPlans.js";

await rfReady;

// a pattern file with random cuts (numbers for the test, not a real product)
function randomMsi(r, { freq = 3500, n = 360, step = 1, crlf = false, gainUnit = "dBi", extra = "" } = {}) {
  const cut = () => Array.from({ length: n }, (_, i) => `${(i * step) % 360} ${Math.round(r() * 3000) / 100}`);
  const lines = [`NAME Random ${freq}`, `FREQUENCY ${freq}`, `GAIN ${Math.round(r() * 900) / 100} ${gainUnit}`, extra,
    `HORIZONTAL ${n}`, ...cut(), `VERTICAL ${n}`, ...cut(), ""];
  return lines.join(crlf ? "\r\n" : "\n");
}

test("Rust reads and resamples .msi files exactly like the JavaScript reference", () => {
  const r = rng(7);
  const cases = [];
  for (let i = 0; i < 60; i++)
    cases.push({
      name: `p${i}.msi`,
      text: randomMsi(r, {
        freq: [700, 900, 1800, 2100, 2350, 3500][i % 6],
        n: [360, 72, 37, 8][i % 4],
        step: [1, 5, 10, 45][i % 4],
        crlf: i % 3 === 0,
        gainUnit: i % 5 === 0 ? "dBd" : "dBi",
        extra: i % 7 === 0 ? "TILT ELECTRICAL\nCOMMENT made for the test" : "",
      }),
    });
  const { patterns, rejected } = rfPatternParseRust(cases);
  assert.equal(rejected.length, 0);
  assert.equal(patterns.length, cases.length);
  for (const [i, c] of cases.entries()) {
    const ref = parseMsi(c.text, c.name);
    const got = patterns[i];
    assert.equal(got.file, ref.file);
    assert.equal(got.name, ref.name);
    assert.equal(got.freqMHz, ref.freqMHz);
    assert.equal(got.gainDbi, ref.gainDbi);
    assert.deepEqual(got.horizontal, ref.horizontal);
    assert.deepEqual(got.vertical, ref.vertical);
    assert.deepEqual(got.cuts, msiPattern(ref), c.name);
  }
});

test("Rust refuses the same files, with the same reasons", () => {
  const bad = [
    { name: "a.msi", text: "NAME X\nGAIN 3\n" },
    { name: "b.msi", text: "FREQUENCY 900\nHORIZONTAL 4\n0 0\n90 1\n180 2\n270 1\n" },
    { name: "c.msi", text: "FREQUENCY 900\nGAIN 3\nHORIZONTAL 2\n0 0\n180 3\nVERTICAL 2\n0 0\n90 3\n" },
  ];
  const { patterns, rejected } = rfPatternParseRust(bad);
  assert.equal(patterns.length, 0);
  assert.deepEqual(rejected.map((x) => x.error), bad.map((b) => {
    try { parseMsi(b.text, b.name); return "read"; } catch (e) { return e.message; }
  }));
});

// a ceiling omni: strongest 45° below the horizon, 10 dB weaker at the horizon
const ceilingOmni = (freq) => {
  const v = Array.from({ length: 360 }, (_, a) => {
    const below = a <= 180 ? a : a - 360; // degrees below the horizon in front
    return `${a} ${Math.min(30, Math.round(10 * ((below - 45) / 45) ** 2 * 100) / 100)}`;
  });
  return `NAME Ceiling omni\nFREQUENCY ${freq}\nGAIN 3 dBi\nHORIZONTAL 360\n${Array.from({ length: 360 }, (_, a) => `${a} 0`).join("\n")}\nVERTICAL 360\n${v.join("\n")}\n`;
};

test("summary: an omni's beam below the horizon is found", () => {
  const { patterns } = rfPatternParseRust([{ name: "omni.msi", text: ceilingOmni(3500) }]);
  const s = patterns[0].summary;
  assert.equal(s.omni, true);
  assert.equal(s.peakBelowHorizonDeg, 45);
  assert.equal(s.horizonLossDb, 10);
  assert.deepEqual(patterns[0].warnings, []);
});

test("a .zip of .msi files is read; other files are skipped", async () => {
  const zip = new JSZip();
  zip.file("omni/3500.msi", ceilingOmni(3500));
  zip.file("omni/1800.MSI", ceilingOmni(1800));
  zip.file("readme.pdf", "not a pattern");
  zip.file("__MACOSX/omni/._3500.msi", "junk");
  const buf = await zip.generateAsync({ type: "uint8array" });
  const file = { name: "patterns.zip", arrayBuffer: async () => buf, text: async () => "" };
  const files = await readPatternUpload(file);
  assert.deepEqual(files.map((f) => f.name).sort(), ["1800.MSI", "3500.msi"]);
  const { patterns } = await parsePatternFiles(files);
  assert.deepEqual(patterns.map((p) => p.freqMHz).sort((a, b) => a - b), [1800, 3500]);
});

test("the project keeps the files, asks for a choice, and Default turns them off", async () => {
  const plan = eirpPlan();
  const modelId = plan.sources.find((s) => s.kind === "cellular").antennaModelId;
  const model = antennaModels(plan)[modelId];
  const { patterns } = await parsePatternFiles([{ name: "1800.msi", text: ceilingOmni(1800) }]);
  const { entry } = withPatterns(model, patterns, "2026-12-12T00:00:00Z");
  assert.equal(entry.patternFiles[0].warnings, undefined);
  plan.cellular = { ...plan.cellular, catalogue: { ...(plan.cellular.catalogue || {}), antennas: { ...(plan.cellular.catalogue?.antennas || {}), [modelId]: entry } } };

  // uploaded, no choice yet: the run asks
  assert.deepEqual(pendingPatternChoices(plan).map((r) => r.id), [modelId]);
  assert.equal(patternChoiceRows(plan)[0].files[0].freqMHz, 1800);

  const uploaded = withPatternChoices(plan, { [modelId]: "uploaded" });
  assert.equal(pendingPatternChoices(uploaded).length, 0);
  const m1 = antennaModels(uploaded)[modelId];
  assert.match(patternFor(m1, 1842.5).source, /pattern file 1800\.msi/);
  assert.equal(patternUse(m1, [1842.5])[0].source, "uploaded");
  assert.equal(displayCuts(m1, 1842.5).source, "uploaded");

  const datasheet = withPatternChoices(plan, { [modelId]: "default" });
  const m2 = antennaModels(datasheet)[modelId];
  assert.equal(m2.patternFiles.length, 1); // kept in the project
  assert.match(patternFor(m2, 1842.5).source, /^datasheet/);
  assert.equal(patternUse(m2, [1842.5])[0].source, "datasheet");
  assert.equal(displayCuts(m2, 1842.5).source, "datasheet");

  // the worker gets the resolved pattern, never the files; the choice changes it
  const carrierId = uploaded.cellular.carriers[0].id;
  const reqUp = dasDesignInput(uploaded, carrierId, null);
  const reqDs = dasDesignInput(datasheet, carrierId, null);
  assert.equal(reqUp.catalogue.antennas[modelId].patternFiles, undefined);
  assert.equal(dasBudgetInput(uploaded, uploaded.cellular.carriers[0]).catalogue.antennas[modelId].patternFiles, undefined);
  assert.match(reqUp.profile.patterns[modelId].source, /pattern file/);
  assert.match(reqDs.profile.patterns[modelId].source, /^datasheet/);
  assert.deepEqual(runPatterns(uploaded, reqUp.profile.patterns).map((x) => x.source), ["uploaded"]);
  assert.deepEqual(runPatterns(datasheet, reqDs.profile.patterns).map((x) => x.source), ["datasheet"]);

  // a new file at the same frequency replaces the old one; remove takes it away
  const again = withPatterns(entry, patterns);
  assert.deepEqual(again.replaced, ["1800.msi"]);
  assert.equal(again.entry.patternFiles.length, 1);
  assert.equal(withoutPattern(entry, "1800.msi").patternFiles, undefined);
});

test("a file that names its band is used across the band, not only near its FREQUENCY", async () => {
  const file = (freq, band) => ceilingOmni(freq).replace("NAME Ceiling omni", `NAME Omni_${band}MHz\nCOMMENT Omni; band ${band} MHz; converted`);
  const { patterns } = await parsePatternFiles([
    { name: "wide.msi", text: file(4650, "3300-6000") },
    { name: "mid.msi", text: file(2195, "1690-2700") },
    { name: "plain.msi", text: ceilingOmni(900) },
  ]);
  assert.deepEqual(patterns.map((p) => [p.fromMHz, p.toMHz]), [[3300, 6000], [1690, 2700], [null, null]]);
  const model = { id: "m", name: "M", type: "omni", bands: [{ fromMHz: 600, toMHz: 6000, gainDbi: 2, hBeamwidthDeg: 360, vBeamwidthDeg: 70 }], patternFiles: patterns };
  assert.equal(patternFor(model, 3500).source, "pattern file wide.msi (4650 MHz)"); // 25 % from 4650, inside its band
  assert.equal(patternFor(model, 1842.5).source, "pattern file mid.msi (2195 MHz)");
  assert.equal(patternFor(model, 942.5).source, "pattern file plain.msi (900 MHz)"); // no band: ±15 %
  assert.match(patternFor(model, 1200).source, /^datasheet/);
  assert.match(patternFor(model, 3000).source, /^datasheet/); // below the wide file's band
});
