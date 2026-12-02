import { dasCatalogue } from "./das.js";
import { dasFloorBoq } from "./optimizer.js";

export const procurementFloorBoq = (plan, floorId, options) =>
  dasFloorBoq(plan, floorId, options).filter((item) => item.group !== "risers" || item.partId !== "riser");

export const DEFAULT_CELLULAR_BOQ_OPTIONS = Object.freeze({
  mode: "standard",
  includeFloorSheets: true,
  includeBuildingBoq: true,
  includeZeroItems: false,
  includeFullSpecs: false,
  includeShared: true,
  includeServiceBoq: true,
  includeCostSummary: false,
  includeCalculationDetails: false,
  includeWarnings: false,
  pageSize: "A4",
});

const CATEGORY_ORDER = [
  "antennas",
  "splitters",
  "couplers",
  "inline",
  "terminations",
  "connectors",
  "jumpers",
  "cables",
  "sources",
];
export const boqCategoryName = (group) =>
  ({
    antennas: "Antennas",
    splitters: "Splitters",
    couplers: "Couplers",
    inline: "Combiners and terminators",
    terminations: "Combiners and terminators",
    connectors: "Connectors",
    jumpers: "Jumpers",
    cables: "RF feeder cables",
    sources: "Active RF equipment",
  })[group] || "Accessories";

export function cellularBoqOptions(raw = {}) {
  const mode = raw.mode === "detailed" ? "detailed" : "standard";
  return {
    ...DEFAULT_CELLULAR_BOQ_OPTIONS,
    ...raw,
    mode,
    includeFloorSheets: raw.includeFloorSheets ?? true,
    includeBuildingBoq: raw.includeBuildingBoq ?? true,
    includeFullSpecs: Boolean(raw.includeFullSpecs || mode === "detailed"),
    includeCalculationDetails: Boolean(
      raw.includeCalculationDetails || mode === "detailed",
    ),
    includeWarnings: raw.includeWarnings ?? (mode === "detailed"),
    includeShared: raw.includeShared ?? true,
    includeServiceBoq: raw.includeServiceBoq ?? true,
    pageSize: raw.pageSize === "A3" ? "A3" : "A4",
  };
}

const itemKey = (line) => `${line.group}|${line.partId}|${line.unit || "nos"}`;
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

function linesByKey(lines) {
  const result = new Map();
  for (const line of lines) {
    const key = itemKey(line);
    const current = result.get(key);
    if (current) {
      current.qty += number(line.qty);
      current.basis.push(
        ...(Array.isArray(line.basis)
          ? line.basis
          : line.basis
            ? [line.basis]
            : []),
      );
    } else
      result.set(key, {
        ...line,
        unit: line.unit || "nos",
        qty: number(line.qty),
        basis: line.basis
          ? Array.isArray(line.basis)
            ? [...line.basis]
            : [line.basis]
          : [],
      });
  }
  return result;
}

function catalogueItems(catalogue) {
  const groups = ["antennas", "splitters", "couplers", "inline", "cables"];
  return groups.flatMap((group) =>
    Object.values(catalogue[group] || {}).map((item) => ({
      group: group === "cables" && item.fixedLengthM ? "jumpers" : group,
      partId: item.id,
      name: item.name || item.model || item.id,
      unit: group === "cables" && !item.fixedLengthM ? "m" : "nos",
      qty: 0,
      source: item.source || "",
      basis: [],
    })),
  );
}

function specifications(item, catalogue) {
  const group =
    item.group === "connectors"
      ? "connector"
      : item.group === "jumpers"
        ? "cables"
        : item.group;
  const part =
    group === "connector"
      ? catalogue.connector
      : catalogue[group]?.[item.partId];
  if (!part) return { part: null, text: item.name };
  const frequency =
    Number.isFinite(part.fromMHz) || Number.isFinite(part.toMHz)
      ? `${part.fromMHz ?? "?"}-${part.toMHz ?? "?"} MHz`
      : null;
  const physical = [
    frequency,
    Number.isFinite(part.ways) ? `${part.ways}-way` : null,
    part.connectorFamily || part.connector,
  ].filter(Boolean);
  const values = [
    part.model,
    part.manufacturer,
    frequency,
    Number.isFinite(part.gainDbi) ? `${part.gainDbi} dBi` : null,
    Number.isFinite(part.ways) ? `${part.ways}-way` : null,
    part.connectorFamily || part.connector,
    Number.isFinite(part.lossDb) ? `${part.lossDb} dB loss` : null,
    Number.isFinite(part.fixedLengthM)
      ? `${part.fixedLengthM} m fixed length`
      : null,
  ].filter(Boolean);
  const full = [...new Set(values)].join(" | ");
  const short = [...new Set(physical)].join(" | ");
  return {
    part,
    text: full ? `${item.name} (${full})` : item.name,
    shortText: short ? `${item.name} (${short})` : item.name,
  };
}

/**
 * Build a procurement view from the authoritative DAS BOQ calculation. Every
 * physical line is allocated to its destination floor by dasFloorBoq; items
 * with no floor assignment remain in Shared Infrastructure.
 */
export function buildCellularBoqModel({
  plan,
  floors,
  floorIds = [],
  bufferPct = 0,
  options = {},
  itemCodes = new Map(),
  itemDescriptions = new Map(),
  accessories = [],
}) {
  const config = cellularBoqOptions(options);
  const percent = Number(bufferPct);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100)
    throw Error("Enter a BOQ buffer from 0 to 100 percent.");
  const known = new Set(floors.map((floor) => floor.id));
  const unknown = floorIds.filter((id) => !known.has(id));
  if (unknown.length)
    throw Error(
      `Selected floor is no longer in this project: ${unknown.join(", ")}.`,
    );
  const orderedFloors = [...floors].sort(
    (a, b) =>
      number(a.elevation) - number(b.elevation) ||
      String(a.name).localeCompare(String(b.name)),
  );
  const selectedFloors = floorIds.length
    ? orderedFloors.filter((floor) => floorIds.includes(floor.id))
    : orderedFloors;
  // BTS/headend sources are building-shared procurement even when their model
  // coordinate is placed on a floor. Feeder cable stays on its destination floor.
  const floorLines = new Map(
    orderedFloors.map((floor) => [
      floor.id,
      linesByKey(
        procurementFloorBoq(plan, floor.id).filter((line) => line.group !== "sources"),
      ),
    ]),
  );
  const buildingLines = linesByKey(procurementFloorBoq(plan));
  const accessoryLines = linesByKey(accessories);
  const accessoryOrder = new Map(accessories.map((line, index) => [itemKey(line), index]));
  const allKeys = new Set([
    ...buildingLines.keys(),
    ...accessoryLines.keys(),
    ...[...floorLines.values()].flatMap((entries) => [...entries.keys()]),
  ]);
  const catalogue = dasCatalogue(plan);
  if (config.includeZeroItems)
    for (const item of catalogueItems(catalogue)) {
      const key = itemKey(item);
      if (!buildingLines.has(key)) buildingLines.set(key, item);
      allKeys.add(key);
    }
  const rows = [...allKeys]
    .map((key) => {
      const accessory = accessoryLines.get(key);
      const base =
        buildingLines.get(key) ||
        accessory ||
        [...floorLines.values()]
          .map((entries) => entries.get(key))
          .find(Boolean);
      const allFloorQty = orderedFloors.reduce(
        (sum, floor) => sum + number(floorLines.get(floor.id).get(key)?.qty),
        0,
      );
      const accessoryQty = base?.unit === "m" ? round2(number(accessory?.qty)) : Math.ceil(number(accessory?.qty) - 1e-9);
      const sharedQty = Math.max(0, round2(number(buildingLines.get(key)?.qty) - allFloorQty)) + accessoryQty;
      const allocations = new Map(
        selectedFloors.map((floor) => [
          floor.id,
          round2(number(floorLines.get(floor.id).get(key)?.qty)),
        ]),
      );
      const selectedQty = [...allocations.values()].reduce(
        (sum, qty) => sum + qty,
        0,
      );
      const commonQty = config.includeShared ? sharedQty : 0;
      const totalDesignQty = round2(selectedQty + commonQty);
      const itemBufferPct = accessory?.bufferPct ?? percent;
      const exactBuffer = (totalDesignQty * itemBufferPct) / 100;
      const bufferQty =
        base?.unit === "m"
          ? Math.ceil(exactBuffer * 100 - 1e-9) / 100
          : Math.ceil(exactBuffer - 1e-9);
      const finalQty = round2(totalDesignQty + bufferQty);
      // Do not split whole spare equipment across floors. Keep those buffers at
      // building level and disclose them in Shared Infrastructure adjustments.
      const allocation = (qty) =>
        base?.unit === "m" && totalDesignQty
          ? round2((bufferQty * qty) / totalDesignQty)
          : 0;
      const {
        part,
        text: fullName,
        shortText,
      } = specifications(base || {}, catalogue);
      const name = config.includeFullSpecs
        ? fullName
        : shortText || base?.name || base?.partId || "Unnamed item";
      return {
        key,
        group: base?.group || "accessories",
        category: boqCategoryName(base?.group || "accessories"),
        partId: base?.partId || "",
        code: itemCodes.get(base?.partId) || base?.code || part?.itemCode || "",
        name,
        supplyName: itemDescriptions.get(base?.partId) || fullName || name,
        unit: base?.unit || "nos",
        source: base?.source || part?.source || "",
        basis: [...new Set(base?.basis || [])],
        specifications: part || null,
        allocations,
        sharedQty: commonQty,
        totalDesignQty,
        bufferPct: itemBufferPct,
        showZero: config.includeShared && accessory?.showZero,
        estimated: accessory?.estimated,
        bufferQty,
        finalQty,
        floorBuffers: new Map(
          selectedFloors.map((floor) => [
            floor.id,
            allocation(allocations.get(floor.id)),
          ]),
        ),
        sharedBuffer: allocation(commonQty),
        roundingAdjustment: round2(
          finalQty -
            (selectedQty +
              commonQty +
              [...selectedFloors].reduce(
                (sum, floor) => sum + allocation(allocations.get(floor.id)),
                0,
              ) +
              allocation(commonQty)),
        ),
      };
    })
    .filter(
      (row) =>
        config.includeZeroItems || row.showZero || row.totalDesignQty > 0 || row.finalQty > 0,
    );
  rows.sort(
    (a, b) =>
      (CATEGORY_ORDER.indexOf(a.group) < 0
        ? 99
        : CATEGORY_ORDER.indexOf(a.group)) -
        (CATEGORY_ORDER.indexOf(b.group) < 0
          ? 99
          : CATEGORY_ORDER.indexOf(b.group)) ||
      (accessoryOrder.get(a.key) ?? -1) - (accessoryOrder.get(b.key) ?? -1) ||
      a.name.localeCompare(b.name, undefined, { numeric: true }) ||
      a.partId.localeCompare(b.partId),
  );
  const sharedRows = rows.filter((row) => row.sharedQty > 0);
  const adjustments = rows.filter(
    (row) => Math.abs(row.roundingAdjustment) >= 0.01,
  );
  return {
    options: config,
    bufferPct: percent,
    selectedFloors,
    scopeLabel:
      selectedFloors.length < orderedFloors.length
        ? "Selected Floors"
        : config.includeShared
          ? "Whole Building"
          : "Floor Allocations Only",
    wholeBuilding:
      selectedFloors.length === orderedFloors.length && config.includeShared,
    rows,
    sharedRows,
    adjustments,
    floors: orderedFloors,
    warnings: rows
      .filter((row) => !row.source || !row.name || row.name === row.partId)
      .map(
        (row) =>
          `${row.partId}: catalogue description or provenance is incomplete.`,
      ),
  };
}
