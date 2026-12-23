// Small DAS networks for the repair benchmarks: nested splitters, several
// couplers, two bands. Positions in metres on one floor.
const floor = { id: "f", name: "Ground", elevation: 0 };
const carriers = [
  { id: "c1", technology: "LTE", band: "B3", freqMHz: 1842.5, bandwidthMHz: 20, scsKHz: 15 },
  { id: "c2", technology: "LTE", band: "B1", freqMHz: 2140, bandwidthMHz: 10, scsKHz: 15 },
];
const base = (sources, cables, bands = carriers) => ({
  floors: [floor], rooms: [], doors: [], windows: [], interiorWalls: [], boundaries: [], furniture: [], sources,
  cellular: { carriers: bands, sectors: [{ id: "s1", name: "Sector 1" }], cables, settings: {} },
});
const ant = (id, x, z) => ({ id, kind: "cellular", name: id.toUpperCase(), floorId: "f", x, z, heightM: 3, antennaModelId: "builtin-omni-siso", mount: "ceiling" });
const part = (id, dasType, partId, x, z) => ({ id, kind: "das", dasType, partId, name: id.toUpperCase(), floorId: "f", x, z, heightM: 3 });
const bts = (power) => ({ id: "bts", kind: "das", dasType: "source", name: "BTS1", floorId: "f", x: 1, z: 6, heightM: 3, powerDbm: { c1: power, c2: power } });
const cab = (id, from, to, extra = {}) => ({ id, from, to, cableId: "1/2", extraM: 0, connectors: 2, ...extra });

/** A 3-way head splitter; one branch a coupler then a 2-way, one a 2-way then a coupler, one antenna direct. */
export const branched = (power = 30) => base(
  [bts(power), part("h", "splitter", "s3", 8, 6),
    part("cp1", "coupler", "c10", 16, 2), part("spa", "splitter", "s2", 26, 2),
    part("spb", "splitter", "s2", 16, 10), part("cp2", "coupler", "c7", 26, 10),
    ant("a1", 18, 0), ant("a2", 30, 0), ant("a3", 30, 4), ant("a4", 18, 12), ant("a5", 28, 12), ant("a6", 34, 10), ant("a7", 10, 12)],
  [cab("k0", "bts", "h"), cab("k1", "h", "cp1", { port: "out1" }), cab("k2", "h", "spb", { port: "out2" }), cab("k3", "h", "a7", { port: "out3" }),
    cab("k4", "cp1", "a1", { port: "tap" }), cab("k5", "cp1", "spa", { port: "through" }), cab("k6", "spa", "a2", { port: "out1" }), cab("k7", "spa", "a3", { port: "out2" }),
    cab("k8", "spb", "a4", { port: "out1" }), cab("k9", "spb", "cp2", { port: "out2" }), cab("k10", "cp2", "a5", { port: "tap" }), cab("k11", "cp2", "a6", { port: "through" })],
);

/** A splitter with one output used, then a chain of three couplers. */
export const couplerChain = (power = 30) => base(
  [bts(power), part("w", "splitter", "s2", 5, 6),
    part("cp1", "coupler", "c5", 12, 6), part("cp2", "coupler", "c7", 22, 6), part("cp3", "coupler", "c10", 32, 6),
    ant("a1", 12, 9), ant("a2", 22, 9), ant("a3", 32, 9), ant("a4", 40, 6)],
  [cab("k0", "bts", "w"), cab("k1", "w", "cp1", { port: "out1" }),
    cab("k2", "cp1", "a1", { port: "tap" }), cab("k3", "cp1", "cp2", { port: "through" }),
    cab("k4", "cp2", "a2", { port: "tap" }), cab("k5", "cp2", "cp3", { port: "through" }),
    cab("k6", "cp3", "a3", { port: "tap" }), cab("k7", "cp3", "a4", { port: "through" })],
);
