import "./helpers/jsx.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { bandsFromBts, linkRadioUnitCarriers } from "../src/infra/cellular/radioUnitCarrierLink.js";

// a BTS with a 5G n78 and a 4G B8 radio unit, plus a 700 MHz band clicked in Network & RF
const plan = () => {
  let n = 0;
  const unit = (id, technology, band, freqMHz, bandwidthMHz) => ({
    id, name: id.toUpperCase(), operator: "bsnl", technology, band, freqMHz, bandwidthMHz,
    power: { value: 46, unit: "dBm", basis: "total" }, ports: [{ id: `${id}-p1`, name: "P1" }],
  });
  const base = {
    floors: [{ id: "f1", name: "Ground" }], selectedFloorId: "f1", rooms: [], rf: {},
    sources: [{ id: "bts", name: "BTS1", kind: "das", dasType: "source", floorId: "f1", x: 0, z: 0,
      radioUnits: [unit("ru1", "NR", "n78", 3500, 70), unit("ru2", "LTE", "B8", 942.5, 10)] }],
    cellular: { carriers: [{ id: "manual700", technology: "NR", band: "n28", freqMHz: 780.5, bandwidthMHz: 10, scsKHz: 15 }] },
  };
  return linkRadioUnitCarriers(base, { newId: () => `c${++n}` });
};

test("the bands the BTS sends are its radio units' carriers; a band typed apart is not one of them", () => {
  const p = plan();
  const { hasRadioUnits, senders } = bandsFromBts(p);
  assert.equal(hasRadioUnits, true);
  const sent = p.cellular.carriers.filter((c) => senders.has(c.id)).map((c) => `${c.band} ${c.freqMHz} ${c.bandwidthMHz}`);
  assert.deepEqual(sent.sort(), ["B8 942.5 10", "n78 3500 70"]);
  assert.equal(senders.has("manual700"), false);
});

test("Network & RF shows the BTS bands read-only, with no port power to type", async () => {
  const p = plan();
  const CellularPanel = (await import("../src/components/planner/CellularPanel.jsx")).default;
  const cellular = { licensed: true, carrierId: p.cellular.carriers[1].id, setCarrierId() {}, problems: [], budget: null, history: [],
    carriers: p.cellular.carriers, hasResult: false, run: null, metric: "rsrp", comparison: { run: null, stamp: null } };
  const text = (h) => h.replace(/<!-- -->/g, "");
  const html = text(renderToString(React.createElement(CellularPanel, { plan: p, mutate() {}, cellular, floorId: "f1", selectedSource: null,
    setTool() {}, onOpenSource() {}, parts: "network" })));
  assert.match(html, /data-bands-from-bts/);
  assert.match(html, /942.5 MHz/);
  assert.match(html, /Edit in BTS1/);
  assert.match(html, /no radio unit sends it/);
  assert.doesNotMatch(html, /Port power/);
  assert.doesNotMatch(html, /Remove 900 MHz band/);
  const editor = text(renderToString(React.createElement(CellularPanel, { plan: p, mutate() {}, cellular: { ...cellular, autoPredict: true, fresh: false },
    floorId: "f1", selectedSource: null, setTool() {}, setTab() {}, parts: "editor" })));
  assert.match(editor, /Run prediction \(all 2 bands\)/);
});
