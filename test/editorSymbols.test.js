import assert from "node:assert/strict";
import test from "node:test";
import { symbolKind, symbolShapes } from "../src/infra/cellular/editorSymbols.js";

const lines = (shapes) => shapes.filter((s) => s.type === "path").flatMap((s) => s.d).length;
const das = (dasType, partId) => ({ kind: "das", dasType, partId });

test("a splitter shows one input and one line per output", () => {
  for (const ways of [2, 3, 4]) {
    assert.equal(lines(symbolShapes(das("splitter"), { ways }, 10)), ways + 1);
    assert.equal(symbolKind(das("splitter"), { ways }).label, `${ways}-way splitter`);
  }
});

test("the editor pictograms: BTS box, coupler dB, combiner ports, antenna X", () => {
  assert.equal(symbolShapes(das("source"), null, 10).find((s) => s.type === "text").text, "BTS");
  assert.equal(symbolShapes(das("coupler"), { couplingDb: 10 }, 10).find((s) => s.type === "text").text, "10");
  assert.equal(symbolShapes(das("combiner"), { inputs: 2, outputs: 1 }, 10).find((s) => s.type === "text").text, "2x1");
  const antenna = symbolShapes({ kind: "cellular" }, null, 10);
  assert.equal(antenna[0].fill, "white");
  assert.equal(lines(antenna), 2);
  assert.equal(lines(symbolShapes({ kind: "cellular", mount: "wall", azimuthDeg: 90 }, null, 10)), 3);
});
