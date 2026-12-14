// Imported parts name their connector with the gender ("N female"): the
// optimiser must still offer them (it refused every Frog coupler and splitter).
import { test } from "node:test";
import assert from "node:assert/strict";
import { hasDasNCoaxPort } from "../src/infra/cellular/engine/partCompatibility.js";
import { dasPassiveIssue } from "../src/infra/cellular/optimizerParts.js";

test("N connector written with or without the gender", () => {
  for (const connectorFamily of ["N", "N female", "N-F", "Type N", "n jack"]) assert.equal(hasDasNCoaxPort({ connectorFamily }), true, connectorFamily);
  for (const connectorFamily of ["4.3-10", "SMA", "", null]) assert.equal(hasDasNCoaxPort({ connectorFamily }), false, String(connectorFamily));
  assert.equal(hasDasNCoaxPort({ connector: "N female" }), true);
});

test("a Frog coupler with an N female connector is a usable optimiser part", () => {
  const part = { id: "cp0642-10", connectorFamily: "N female", maxPowerW: 300, fromMHz: 698, toMHz: 3800, couplingDb: 10 };
  assert.equal(dasPassiveIssue(part, [{ freqMHz: 3500 }, { freqMHz: 780.5 }]), null);
});
