// The DAS equipment catalogue of a project: the built-in parts and cables
// (engine/catalogue.js) plus the ones the project imported (same id: the import
// wins), and the project's antenna models. Kept apart from das.js so the port
// model (physicalPorts.js) can use it without an import cycle.

import { DEFAULT_CATALOGUE } from "./engine/catalogue.js";
import { antennaModels, cellularOf } from "./model.js";

export const dasCatalogue = (plan) => {
  const own = cellularOf(plan).catalogue;
  return {
    ...DEFAULT_CATALOGUE,
    antennas: antennaModels(plan),
    splitters: { ...DEFAULT_CATALOGUE.splitters, ...own.splitters },
    couplers: { ...DEFAULT_CATALOGUE.couplers, ...own.couplers },
    inline: { ...DEFAULT_CATALOGUE.inline, ...own.inline },
    risers: { ...DEFAULT_CATALOGUE.risers, ...own.risers },
    cables: { ...DEFAULT_CATALOGUE.cables, ...own.cables },
  };
};
