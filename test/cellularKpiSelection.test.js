import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToString } from "react-dom/server";
import { useCellularPrediction } from "../src/hooks/useCellularPrediction.js";
import { cellPlan } from "./fixtures/predictionPlans.js";

function renderPrediction(props) {
  let prediction;
  function Harness() {
    prediction = useCellularPrediction({ plan: cellPlan(), mutate() {}, floorId: "f0", ...props });
    return null;
  }
  renderToString(React.createElement(Harness));
  return prediction;
}

test("a restored SINR selection drives the cellular map immediately", () => {
  const setMetric = () => {};
  const prediction = renderPrediction({ metric: "sinr", setMetric });
  assert.equal(prediction.metric, "sinr", "the hook must not initialise a conflicting RSRP selection");
  assert.equal(prediction.setMetric, setMetric, "the legend updates the page's selection directly");
});

test("KPI changes in either direction and floor changes retain the shared selection", () => {
  let selected = "sinr";
  const setMetric = (value) => { selected = value; };
  const render = (floorId) => renderPrediction({ metric: selected, setMetric, floorId });
  let prediction = render("f0");
  prediction.setMetric("rsrp");
  assert.equal(selected, "rsrp");
  assert.equal(render("f0").metric, "rsrp");
  prediction = render("f1");
  assert.equal(prediction.metric, "rsrp");
  prediction.setMetric("sinr");
  assert.equal(selected, "sinr");
  for (let i = 0; i < 10; i++) assert.equal(render(i % 2 ? "f0" : "f1").metric, "sinr");
});
