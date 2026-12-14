// Generic DAS equipment profiles. A project can import its own equipment and loss tables.

const ILLUSTRATIVE = "illustrative default - replace with the datasheet value";
const BUILT_IN = "Built-in equipment profile";

const table = (pairs) => pairs.map(([freqMHz, loss]) => ({ freqMHz, loss }));
// datasheet "insertion loss" of an n-way splitter is the whole loss per output:
// the equal split 10*log10(n) plus the part's own (excess) loss
const splitter = (id, ways, insertionLossDb, model) => ({
  id,
  name: `${ways}-way splitter`,
  fromMHz: 698, toMHz: 3800, connectorFamily: "N",
  ways,
  excessLossDb: insertionLossDb - 10 * Math.log10(ways),
  datasheetInsertionLossDb: insertionLossDb,
  maxPowerW: 300,
  model,
  source: BUILT_IN,
});
// coupler: the tap output loses the coupler value, the through output the datasheet insertion loss
const coupler = (couplingDb, throughLossDb, model) => ({
  id: `c${couplingDb}`,
  name: `${couplingDb} dB coupler`,
  fromMHz: 698, toMHz: 3800, connectorFamily: "N",
  couplingDb,
  tapLossDb: couplingDb,
  throughLossDb,
  maxPowerW: 300,
  model,
  source: BUILT_IN,
});

export const DEFAULT_CATALOGUE = {
  version: 2,
  antennas: {
    omni2: { id: "omni2", name: "2 dBi omni ceiling antenna", gainDbi: 2, pattern: "omni", source: ILLUSTRATIVE },
    patch7: { id: "patch7", name: "7 dBi directional patch antenna", gainDbi: 7, pattern: "patch", source: ILLUSTRATIVE },
  },
  cables: {
    hfc12d: {
      id: "hfc12d",
      name: '1/2" feeder (3.5 GHz)',
      model: "Feeder 1/2 in, 3.5 GHz",
      lossDbPer100m: table([[3500, 15.8]]),
      source: BUILT_IN,
    },
    hfc22d: {
      id: "hfc22d",
      name: '7/8" feeder (3.5 GHz)',
      model: "Feeder 7/8 in, 3.5 GHz",
      lossDbPer100m: table([[3500, 9.42]]),
      source: BUILT_IN,
    },
    "1/2": {
      id: "1/2",
      name: '1/2" superflex feeder',
      model: "Superflex 1/2 in",
      lossDbPer100m: table([
        [150, 4.2], [450, 7.6], [800, 10.2], [900, 10.8], [1800, 16.0],
        [2000, 17.0], [2500, 19.0], [3000, 21.5], [3800, 25.0],
      ]),
      source: BUILT_IN,
    },
    jumper: {
      id: "jumper",
      name: "Jumper 1 m (1/2\" superflex)",
      model: "N-to-N jumper, 1 m",
      fixedLengthM: 1,
      lossDbPer100m: table([
        [150, 4.2], [450, 7.6], [800, 10.2], [900, 10.8], [1800, 16.0],
        [2000, 17.0], [2500, 19.0], [3000, 21.5], [3800, 25.0],
      ]),
      source: BUILT_IN,
    },
    "7/8": {
      id: "7/8",
      name: '7/8" low-loss feeder (riser)',
      model: "Low-loss feeder 7/8 in",
      lossDbPer100m: table([
        [450, 2.57], [700, 3.25], [800, 3.49], [870, 3.65], [900, 3.72], [960, 3.85],
        [1800, 5.45], [2000, 5.78], [2200, 6.09], [2400, 6.4], [2600, 6.7], [2700, 6.84],
        [3000, 7.27], [3500, 7.94], [4000, 8.58],
      ]),
      maxPowerW: 1720, // average power rating at 2000 MHz, 40 °C
      source: BUILT_IN,
    },
  },
  couplers: Object.fromEntries(
    [
      coupler(5, 2.2, "Coupler 5 dB"),
      coupler(7, 1.4, "Coupler 7 dB"),
      coupler(10, 1.1, "Coupler 10 dB"),
      coupler(15, 0.6, "Coupler 15 dB"),
      coupler(20, 0.4, "Coupler 20 dB"),
      ...[
        [5, 2.1],
        [7, 1.5],
        [10, 0.8],
        [15, 0.5],
      ].map(([db, thru]) => ({
        ...coupler(db, thru, `Coupler ${db} dB, profile B`),
        id: `cp0642-${db}`,
        name: `${db} dB coupler (profile B)`,
        maxPowerW: 100,
        source: BUILT_IN,
      })),
    ].map((c) => [c.id, c]),
  ),
  splitters: {
    s2: splitter("s2", 2, 3.4, "Splitter 2-way"),
    s3: splitter("s3", 3, 5.4, "Splitter 3-way"),
    s4: splitter("s4", 4, 6.6, "Splitter 4-way"),
    ...Object.fromEntries(
      [
        [2, 3.5],
        [3, 5.5],
      ].map(([ways, il]) => [
        `sp0642-${ways}w`,
        {
          ...splitter(`sp0642-${ways}w`, ways, il, `Splitter ${ways}-way, profile B`),
          name: `${ways}-way splitter (profile B)`,
          maxPowerW: 100,
          source: BUILT_IN,
        },
      ]),
    ),
  },
  // inline parts: one input unless `inputs` says otherwise (physical ports only:
  // the RF engine evaluates one feed per part). `outputs` defaults to one.
  inline: {
    cm21: { id: "cm21", name: "Combiner 2x1", inputs: 2, lossDb: 3.8, maxPowerW: 100, model: "Combiner 2x1", source: BUILT_IN },
    cm22: { id: "cm22", name: "Combiner 2x2", inputs: 2, lossDb: 3.9, maxPowerW: 100, model: "Combiner 2x2", source: BUILT_IN },
    cm44: { id: "cm44", name: "Combiner 4x4", inputs: 4, outputs: 4, lossDb: 7.0, maxPowerW: 100, model: "Combiner 4x4", source: BUILT_IN },
    combiner: { id: "combiner", name: "combiner (series loss)", lossDb: 0.5, maxPowerW: 200, source: ILLUSTRATIVE },
    "cm0642-44": {
      id: "cm0642-44",
      name: "Combiner 4x4 (profile B)",
      inputs: 4,
      outputs: 4,
      lossDb: 6.2,
      maxPowerW: 100,
      model: "Combiner 4x4, profile B",
      source: BUILT_IN,
    },
    "fps2405": {
      id: "fps2405",
      name: "Inline passive (0.5 dB)",
      lossDb: 0.5,
      model: "Inline passive 0.5 dB",
      source: BUILT_IN,
    },
    // fixed attenuators (one in, one out, flat loss): inserted before an antenna
    // that is too strong (Optimise > Fix EIRP)
    ...Object.fromEntries([3, 6, 10, 15, 20].map((db) => [`att${db}`, {
      id: `att${db}`, name: `Attenuator ${db} dB`, attenuator: true, lossDb: db, maxPowerW: 10,
      fromMHz: 698, toMHz: 3800, connectorFamily: "N", model: `Fixed attenuator ${db} dB, N`, source: BUILT_IN,
    }])),
  },
  // where a cable changes floor: no part of its own unless the project imports one
  risers: {
    riser: { id: "riser", name: "Floor transition (no loss)", lossDb: 0, source: "no part: the point where the cable changes floor" },
  },
  // each cable end: an N connector / adaptor
  connector: { id: "n-adaptor", name: "N connector / adaptor", lossDb: 0.1, model: "N adaptor", source: BUILT_IN },
};
