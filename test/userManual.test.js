import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { MANUAL, manualFor } from "../src/content/userManual.js";

test("the manual's marks become paragraphs, lists and tips", async () => {
  const { manualBlocks } = await import("../src/components/planner/UserManual.jsx");
  const blocks = manualBlocks("Intro **bold**.\n- one\n- two\n\n1. first\n2. second\n> tip");
  assert.deepEqual(blocks.map((b) => [b.type, b.items.length]), [["p", 1], ["ul", 2], ["ol", 2], ["tip", 1]]);
});

test("each project type gets its own chapters and sections", () => {
  const ids = (ws) => manualFor(ws).map((c) => c.id);
  assert.ok(ids("cellular").includes("das") && !ids("cellular").includes("wifi"));
  assert.ok(ids("wifi").includes("wifi") && !ids("wifi").includes("das"));
  assert.ok(ids(null).includes("das") && ids(null).includes("wifi"));
  const prediction = (ws) => manualFor(ws).find((c) => c.id === "prediction").sections.map((s) => s.title);
  assert.ok(prediction("cellular").includes("Cellular: Optimise") && !prediction("cellular").includes("Wi-Fi: Optimise APs"));
});

test("the manual has content everywhere and names no removed screen", () => {
  for (const chapter of MANUAL) {
    assert.ok(chapter.sections.length, chapter.id);
    for (const section of chapter.sections) assert.ok(section.body.trim().length > 40, `${chapter.id}: ${section.title}`);
  }
  const all = JSON.stringify(MANUAL);
  assert.doesNotMatch(all, /Imports & logs|Imports and logs|Calibration and imports/);
  assert.match(all, /User manual/);
});

test("the downloaded page is a whole HTML document with escaped text", async () => {
  const { manualHtml } = await import("../src/components/planner/UserManual.jsx");
  const html = manualHtml([{ id: "x", title: "A <b>", sections: [{ title: "S", body: "Use **Draw** & 4.5<30\n- item" }] }], "sub");
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /A &lt;b&gt;/);
  assert.match(html, /<strong>Draw<\/strong> &amp; 4\.5&lt;30/);
  assert.match(html, /<ul><li>item<\/li><\/ul>/);
});
