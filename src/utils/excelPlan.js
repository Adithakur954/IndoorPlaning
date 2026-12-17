import { MAX_SHEET_ROWS } from "../config/floorPlannerConfig.js";
import {
  floorSheetNumber,
  getFirst,
  getFloorIdentity,
  toNumber,
} from "./floorPlan.js";
import { geographicToLocal, isValidLatLng } from "./geographicAlignment.js";
import {
  INDOOR_LOG_KPIS,
  normalizeLogColumn,
  readLogKpi,
} from "./indoorLogKpis.js";
import JSZip from "jszip";

const loadExcelJS = async () => {
  const module = await import("exceljs/dist/exceljs.min.js");
  return module.default || module;
};

// ExcelJS 3.x's XML transforms match element names literally (for example,
// `worksheet` and `Relationship`) even though XML namespace prefixes are
// semantically irrelevant. Normalize qualified names in OOXML parts before
// handing them to ExcelJS. Keep the relationship `id` prefix expected by its
// workbook transform while allowing source workbooks to choose any prefix.
const normalizeOoxmlPart = (xml) =>
  xml
    .replace(/(<\/?)[\w.-]+:([\w.-]+)/g, "$1$2")
    .replace(/\s([\w.-]+):id=/g, ' r:id=');

const normalizeWorkbookForExcelJS = async (buffer) => {
  const zip = await JSZip.loadAsync(buffer);
  const xmlParts = Object.values(zip.files).filter(
    (part) =>
      !part.dir &&
      (part.name.toLowerCase().endsWith(".xml") ||
        part.name.toLowerCase().endsWith(".rels")) &&
      (part.name === "xl/workbook.xml" ||
        /^xl\/_rels\/workbook\.xml\.rels$/i.test(part.name) ||
        /^xl\/worksheets\/(?:_rels\/)?[^/]+\.xml(?:\.rels)?$/i.test(
          part.name,
        )),
  );
  await Promise.all(
    xmlParts.map(async (part) => {
      const xml = await part.async("string");
      const normalized = normalizeOoxmlPart(xml);
      if (normalized !== xml) zip.file(part.name, normalized);
    }),
  );
  return zip.generateAsync({ type: "arraybuffer" });
};

const loadBuildingWorkbook = async (buffer) => {
  try {
    const ExcelJS = await loadExcelJS();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await normalizeWorkbookForExcelJS(buffer));
    return workbook;
  } catch (error) {
    throw new Error(
      "Could not read the building workbook. Check that it is a valid .xlsx file and try saving it again in Excel.",
      { cause: error },
    );
  }
};

const parseJsonCell = (value) => {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
};

const getPolygonBounds = (points) => {
  if (!Array.isArray(points) || points.length < 3) return null;
  const numeric = points
    .map((point) => {
      if (!Array.isArray(point) || point.length < 2) return null;
      const x = Number(point[0]);
      const z = Number(point[1]);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
      return { x, z };
    })
    .filter(Boolean);
  if (numeric.length < 3) return null;
  const xs = numeric.map((p) => p.x);
  const zs = numeric.map((p) => p.z);
  return {
    points: numeric,
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
};

const parseBoundaryFromBuildingMeta = (buildingMeta) => {
  const raw = buildingMeta?.outer_boundary_json;
  if (!raw) return null;
  const parsed = parseJsonCell(String(raw));
  if (!parsed || typeof parsed !== "object") return null;
  if (Array.isArray(parsed.polygon_m)) {
    const points = parsed.polygon_m
      .map((point) => {
        if (!Array.isArray(point) || point.length < 2) return null;
        const x = Number(point[0]);
        const z = Number(point[1]);
        return Number.isFinite(x) && Number.isFinite(z) ? { x, z } : null;
      })
      .filter(Boolean);
    return points.length >= 3 ? points : null;
  }
  return null;
};

export const worksheetToRows = (worksheet) => {
  if (!worksheet) return [];
  const headers = worksheet
    .getRow(1)
    .values.slice(1)
    .map((value) => String(value || "").trim());
  const rows = [];

  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1 || rows.length >= MAX_SHEET_ROWS) return;
    const item = {};
    let hasValue = false;
    headers.forEach((header, index) => {
      if (!header) return;
      const cellValue = row.getCell(index + 1).value;
      const normalizedValue =
        typeof cellValue === "object" &&
        cellValue !== null &&
        "text" in cellValue
          ? cellValue.text
          : cellValue;
      item[header] = normalizedValue ?? "";
      if (
        normalizedValue !== undefined &&
        normalizedValue !== null &&
        normalizedValue !== ""
      )
        hasValue = true;
    });
    if (hasValue) rows.push(item);
  });

  return rows;
};

export const addJsonWorksheet = (workbook, name, rows) => {
  const worksheet = workbook.addWorksheet(name);
  const headers = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  worksheet.columns = headers.map((header) => ({ header, key: header }));
  rows.forEach((row) => worksheet.addRow(row));
};

export const downloadWorkbook = async (workbook, fileName) => {
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
};

export const createReviewedDetectedWorkbook = async (
  detectedPlan,
  selectedFloor,
) => {
  const ExcelJS = await loadExcelJS();
  const wb = new ExcelJS.Workbook();
  addJsonWorksheet(wb, "FloorMeta", [
    {
      site_name: detectedPlan.siteName || "Parsed Floorplan",
      floor_id: selectedFloor.id,
      floor_name: selectedFloor.name,
      unit: "m",
      wall_thickness: detectedPlan.wallThickness,
      ceiling_height: 3,
      origin_x: 0,
      origin_z: 0,
    },
  ]);
  addJsonWorksheet(
    wb,
    "Rooms",
    detectedPlan.rooms.map((room) => ({
      floor_id: room.floorId || selectedFloor.id,
      floor_name: room.floorName || selectedFloor.name,
      room_id: room.id,
      room_name: room.name,
      x: room.x,
      z: room.z,
      width: room.width,
      depth: room.depth,
      height: room.height,
      shape: room.shape || "rectangle",
      radius: room.radius ?? "",
      polygon_json: room.polygonPoints
        ? JSON.stringify(
            room.polygonPoints.map((point) => [
              point.x ?? point[0],
              point.z ?? point[1],
            ]),
          )
        : "",
    })),
  );
  addJsonWorksheet(wb, "Doors", []);
  addJsonWorksheet(wb, "Windows", []);
  if (detectedPlan.interiorWalls?.length)
    addJsonWorksheet(
      wb,
      "InteriorWalls",
      detectedPlan.interiorWalls.map((wall) => ({
        floor_id: wall.floorId || selectedFloor.id,
        wall_id: wall.id,
        wall_name: wall.name || "Interior wall",
        x1: wall.x1,
        z1: wall.z1,
        x2: wall.x2,
        z2: wall.z2,
        material: wall.material || "drywall",
      })),
    );
  if (detectedPlan.furniture?.length)
    addJsonWorksheet(
      wb,
      "Furniture",
      detectedPlan.furniture.map((item) => ({
        floor_id: item.floorId || selectedFloor.id,
        furniture_id: item.id,
        furniture_name: item.name || "Furniture",
        x: item.x,
        z: item.z,
        width: item.width,
        depth: item.depth,
        height: item.height || 0.8,
      })),
    );
  return wb;
};

// The picture size, ceiling height and wall thickness written in the FloorMeta sheet (first floor), without
// reading the rest of the workbook. Used as the scale of an imported plan image when the drawing prints none.
export const readFloorMeta = async (buffer) => {
  const workbook = await loadBuildingWorkbook(buffer);
  const row = worksheetToRows(workbook.getWorksheet("FloorMeta"))[0];
  if (!row) return null;
  const unit = String(getFirst(row, ["unit"]) || "m").trim().toLowerCase();
  const perUnit = { m: 1, ft: 0.3048, feet: 0.3048, cm: 0.01, mm: 0.001 }[unit] || 1;
  const metres = (keys) => {
    const v = toNumber(getFirst(row, keys), null);
    return v ? v * perUnit : null;
  };
  return {
    imageWidthM: metres(["image_width_m", "image_width"]),
    imageHeightM: metres(["image_height_m", "image_height"]),
    ceilingHeightM: metres(["ceiling_height", "height"]),
    wallThicknessM: metres(["wall_thickness", "wall"]),
  };
};

export const parseBuildingWorkbook = async (buffer) => {
  let workbook;
  try {
    workbook = await loadBuildingWorkbook(buffer);
  } catch (error) {
    return { error: error.message };
  }

  const allowedSheets = new Set([
    "BuildingMeta",
    "FloorMeta",
    "Rooms",
    "Doors",
    "Windows",
    "InteriorWalls",
    "Furniture",
  ]);
  const floorSheets = workbook.worksheets.filter((worksheet) =>
    floorSheetNumber(worksheet.name),
  );
  const unexpectedSheet = workbook.worksheets.find(
    (worksheet) =>
      !allowedSheets.has(worksheet.name) && !floorSheetNumber(worksheet.name),
  )?.name;
  if (unexpectedSheet) {
    return {
      error: `Unexpected sheet "${unexpectedSheet}". Use BuildingMeta, FloorMeta, Rooms, Doors, Windows, InteriorWalls, Furniture, or Floor_1 style sheets.`,
    };
  }

  const buildingMetaSheet = workbook.getWorksheet("BuildingMeta");
  const floorMetaSheet = workbook.getWorksheet("FloorMeta");
  const roomsSheet = workbook.getWorksheet("Rooms");
  const doorsSheet = workbook.getWorksheet("Doors");
  const windowsSheet = workbook.getWorksheet("Windows");
  const wallsSheet = workbook.getWorksheet("InteriorWalls");
  const furnitureSheet = workbook.getWorksheet("Furniture");

  if (!roomsSheet && floorSheets.length === 0) {
    return {
      error:
        "Missing room data. Add a Rooms sheet or Floor_1, Floor_2 style sheets.",
    };
  }

  const buildingRows = worksheetToRows(buildingMetaSheet);
  const metaRows = worksheetToRows(floorMetaSheet);
  const roomRows = roomsSheet
    ? worksheetToRows(roomsSheet)
    : floorSheets.flatMap((worksheet) => {
        const floorNumber = floorSheetNumber(worksheet.name);
        return worksheetToRows(worksheet).map((row) => ({
          floor_id: `floor-${floorNumber}`,
          floor_name: `Floor ${floorNumber}`,
          ...row,
        }));
      });
  const doorRows = worksheetToRows(doorsSheet);
  const windowRows = worksheetToRows(windowsSheet);
  const wallRows = worksheetToRows(wallsSheet);
  const furnitureRows = worksheetToRows(furnitureSheet);

  if (roomRows.length === 0) return { error: "Room sheets are empty." };

  const buildingMeta = buildingRows[0] || {};
  const meta = metaRows[0] || {};
  const unit = String(
    getFirst(buildingMeta, ["unit"]) || getFirst(meta, ["unit"]) || "m",
  )
    .trim()
    .toLowerCase();
  const unitScale = {
    m: 1,
    metre: 1,
    metres: 1,
    meter: 1,
    meters: 1,
    ft: 0.3048,
    feet: 0.3048,
    foot: 0.3048,
    cm: 0.01,
    mm: 0.001,
  };
  const metresPerUnit = unitScale[unit];
  if (!metresPerUnit)
    return {
      error: `Unsupported building unit "${unit}". Use m, ft, cm or mm.`,
    };
  const metaByFloorId = new Map(
    metaRows.map((row, index) => {
      const identity = getFloorIdentity(
        row,
        `level-${index + 1}`,
        `Level ${index + 1}`,
      );
      return [identity.floorId, { ...row, ...identity }];
    }),
  );
  const defaultHeight = toNumber(
    getFirst(meta, ["ceiling_height", "height"]) ??
      getFirst(buildingMeta, ["ceiling_height", "height"]),
    3,
  );
  const parsedWallThickness = toNumber(
    getFirst(meta, ["wall_thickness", "wall"]) ??
      getFirst(buildingMeta, ["wall_thickness", "wall"]),
    0.2,
  );

  const rooms = roomRows
    .map((row, index) => {
      const rowFloor = getFloorIdentity(row);
      const floorMeta = metaByFloorId.get(rowFloor.floorId);
      const floorId = floorMeta?.floorId || rowFloor.floorId;
      const floorName = floorMeta?.floorName || rowFloor.floorName;
      const roomDefaultHeight = toNumber(
        getFirst(floorMeta || {}, ["ceiling_height", "height"]),
        defaultHeight,
      );
      const roomName = getFirst(row, ["room_name", "name"]);
      const shapeType = String(
        getFirst(row, ["shape", "shape_type"]) || "rectangle",
      )
        .trim()
        .toLowerCase();
      const parsedPolygon = parseJsonCell(
        getFirst(row, ["polygon_json", "polygon"]),
      );
      const polygonBounds = getPolygonBounds(parsedPolygon);
      const radius = toNumber(getFirst(row, ["radius", "r"]), NaN);
      let width = toNumber(getFirst(row, ["width", "w"]), NaN);
      let depth = toNumber(getFirst(row, ["depth", "d"]), NaN);
      const height = toNumber(
        getFirst(row, ["height", "h"]),
        roomDefaultHeight,
      );
      let x = toNumber(getFirst(row, ["x", "origin_x"]), 0);
      let z = toNumber(getFirst(row, ["z", "origin_z"]), 0);

      if (shapeType === "circle" && Number.isFinite(radius) && radius > 0) {
        width = radius * 2;
        depth = radius * 2;
      }

      if ((shapeType === "polygon" || shapeType === "poly") && polygonBounds) {
        width = polygonBounds.maxX - polygonBounds.minX;
        depth = polygonBounds.maxZ - polygonBounds.minZ;
        x = polygonBounds.minX;
        z = polygonBounds.minZ;
      }

      if (!roomName || width <= 0 || depth <= 0 || height <= 0) return null;
      return {
        id: getFirst(row, ["room_id", "id"]) || `R${index + 1}`,
        floorId,
        floorName,
        name: String(roomName),
        width,
        depth,
        height,
        x,
        z,
        shape: shapeType,
        radius: Number.isFinite(radius) && radius > 0 ? radius : undefined,
        polygonPoints: polygonBounds?.points,
        floorElevationM:
          getFirst(floorMeta || {}, ["floor_elevation_m", "elevation_m"]) !==
          undefined
            ? toNumber(
                getFirst(floorMeta || {}, ["floor_elevation_m", "elevation_m"]),
                NaN,
              )
            : toNumber(
                getFirst(floorMeta || {}, ["floor_elevation", "elevation"]),
                NaN,
              ) * metresPerUnit,
        floorHeightM:
          toNumber(
            getFirst(floorMeta || {}, [
              "floor_height",
              "floor_to_floor_height",
            ]) ??
              getFirst(buildingMeta, ["floor_height", "floor_to_floor_height"]),
            NaN,
          ) * metresPerUnit,
      };
    })
    .filter(Boolean);

  const doors = doorRows
    .map((row, index) => ({
      id: getFirst(row, ["door_id", "id"]) || `D${index + 1}`,
      ...getFloorIdentity(row),
      roomId: getFirst(row, ["room_id", "room"]),
      wallSide: getFirst(row, ["wall_side", "side"]),
      offset: toNumber(getFirst(row, ["offset"]), 0),
      width: toNumber(getFirst(row, ["width"]), 0.9),
      height: toNumber(getFirst(row, ["height"]), 2.1),
    }))
    .filter((item) => item.roomId && item.wallSide);

  const windows = windowRows
    .map((row, index) => ({
      id: getFirst(row, ["window_id", "id"]) || `W${index + 1}`,
      ...getFloorIdentity(row),
      roomId: getFirst(row, ["room_id", "room"]),
      wallSide: getFirst(row, ["wall_side", "side"]),
      offset: toNumber(getFirst(row, ["offset"]), 0),
      width: toNumber(getFirst(row, ["width"]), 1),
      height: toNumber(getFirst(row, ["height"]), 1),
      sillHeight: toNumber(getFirst(row, ["sill_height"]), 1),
    }))
    .filter((item) => item.roomId && item.wallSide);

  const interiorWalls = wallRows
    .map((row, index) => ({
      id: getFirst(row, ["wall_id", "id"]) || `IW${index + 1}`,
      ...getFloorIdentity(row),
      name: String(getFirst(row, ["wall_name", "name"]) || "Interior wall"),
      x1: toNumber(getFirst(row, ["x1"]), NaN),
      z1: toNumber(getFirst(row, ["z1"]), NaN),
      x2: toNumber(getFirst(row, ["x2"]), NaN),
      z2: toNumber(getFirst(row, ["z2"]), NaN),
      material: String(getFirst(row, ["material"]) || "drywall"),
    }))
    .filter((wall) =>
      [wall.x1, wall.z1, wall.x2, wall.z2].every(Number.isFinite),
    );
  const furniture = furnitureRows
    .map((row, index) => ({
      id: getFirst(row, ["furniture_id", "id"]) || `F${index + 1}`,
      ...getFloorIdentity(row),
      name: String(getFirst(row, ["furniture_name", "name"]) || "Furniture"),
      x: toNumber(getFirst(row, ["x"]), NaN),
      z: toNumber(getFirst(row, ["z"]), NaN),
      width: toNumber(getFirst(row, ["width"]), NaN),
      depth: toNumber(getFirst(row, ["depth"]), NaN),
      height: toNumber(getFirst(row, ["height"]), 0.8),
    }))
    .filter(
      (item) =>
        [item.x, item.z, item.width, item.depth, item.height].every(
          Number.isFinite,
        ) &&
        item.width > 0 &&
        item.depth > 0 &&
        item.height > 0,
    );

  return {
    rooms: rooms.map((room) => ({
      ...room,
      x: room.x * metresPerUnit,
      z: room.z * metresPerUnit,
      width: room.width * metresPerUnit,
      depth: room.depth * metresPerUnit,
      height: room.height * metresPerUnit,
      radius:
        room.radius === undefined ? undefined : room.radius * metresPerUnit,
      polygonPoints: room.polygonPoints?.map((point) => ({
        x: point.x * metresPerUnit,
        z: point.z * metresPerUnit,
      })),
    })),
    doors: doors.map((door) => ({
      ...door,
      offset: door.offset * metresPerUnit,
      width: door.width * metresPerUnit,
      height: door.height * metresPerUnit,
    })),
    windows: windows.map((windowItem) => ({
      ...windowItem,
      offset: windowItem.offset * metresPerUnit,
      width: windowItem.width * metresPerUnit,
      height: windowItem.height * metresPerUnit,
      sillHeight: windowItem.sillHeight * metresPerUnit,
    })),
    interiorWalls: interiorWalls.map((wall) => ({
      ...wall,
      x1: wall.x1 * metresPerUnit,
      z1: wall.z1 * metresPerUnit,
      x2: wall.x2 * metresPerUnit,
      z2: wall.z2 * metresPerUnit,
    })),
    furniture: furniture.map((item) => ({
      ...item,
      x: item.x * metresPerUnit,
      z: item.z * metresPerUnit,
      width: item.width * metresPerUnit,
      depth: item.depth * metresPerUnit,
      height: item.height * metresPerUnit,
    })),
    wallThickness: Math.max(0.03, parsedWallThickness * metresPerUnit),
    siteName:
      getFirst(buildingMeta, ["site_name", "building_name", "name"]) ||
      getFirst(meta, ["site_name", "building_name", "name"]),
    boundaryPolygon:
      parseBoundaryFromBuildingMeta(buildingMeta)?.map((point) => ({
        x: point.x * metresPerUnit,
        z: point.z * metresPerUnit,
      })) || null,
  };
};

const coordinate = (row, keys) => {
  const value = getFirst(row, keys);
  if (value === undefined || value === null || String(value).trim() === "")
    return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const parseLogRows = (
  rows,
  selectedFloorId = "level-1",
  alignment = null,
) => {
  let rejected = 0;
  const logs = rows
    .map((row, index) => {
      const fields = Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          normalizeLogColumn(key),
          value,
        ]),
      );
      const localX = coordinate(fields, ["x", "pos_x"]);
      const localZ = coordinate(fields, ["z", "pos_z", "y"]);
      const lat = coordinate(fields, ["lat", "latitude"]);
      const lng = coordinate(fields, ["lon", "lng", "longitude"]);
      const geographic =
        lat !== null || lng !== null || (localX === null && localZ === null);
      if (
        geographic
          ? !isValidLatLng(lat, lng)
          : localX === null || localZ === null
      ) {
        rejected += 1;
        return null;
      }
      const position = geographic
        ? geographicToLocal({ lat, lng }, alignment)
        : { x: localX, z: localZ };
      const accuracyLabel = String(getFirst(fields, ["indoor_outdoor"]) || "");
      const accuracyM =
        coordinate(fields, ["gps_accuracy_m", "horizontal_accuracy_m"]) ??
        Number(/\(([\d.]+)\s*m\)/i.exec(accuracyLabel)?.[1]);
      return {
        id: String(getFirst(fields, ["id"]) || `L${index + 1}`),
        floorId: String(
          getFirst(fields, ["floor_id", "floor", "floor_name", "level_id"]) ||
            selectedFloorId,
        ).trim(),
        x: position?.x ?? null,
        z: position?.z ?? null,
        ...(geographic ? { lat, lng } : {}),
        accuracyM:
          Number.isFinite(accuracyM) && accuracyM > 0 ? accuracyM : null,
        gpsHdop: coordinate(fields, ["gps_hdop"]),
        ...Object.fromEntries(
          INDOOR_LOG_KPIS.map((kpi) => [kpi.key, readLogKpi(fields, kpi)]),
        ),
        timestamp: String(getFirst(fields, ["timestamp", "time"]) || ""),
      };
    })
    .filter(Boolean);
  return {
    logs,
    total: logs.length,
    rejected,
    pendingAlignment: logs.filter(
      (log) => log.lat !== undefined && log.x === null,
    ).length,
  };
};

export const parseLogsWorkbook = async (
  buffer,
  _boundaryPolygon,
  selectedFloorId = "level-1",
  alignment = null,
) => {
  const ExcelJS = await loadExcelJS();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheet = workbook.getWorksheet("Logs") || workbook.worksheets[0];
  if (!worksheet) return { error: "No sheet found in logs Excel." };
  const rows = worksheetToRows(worksheet);
  if (rows.length === 0) return { error: "Logs sheet is empty." };
  return parseLogRows(rows, selectedFloorId, alignment);
};

export const parseCsvRows = (text) => {
  const rows = [];
  let row = [];
  let value = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (inQuotes && text[i + 1] === '"') {
        value += '"';
        i += 1;
      } else inQuotes = !inQuotes;
    } else if (char === "," && !inQuotes) {
      row.push(value);
      value = "";
    } else if (char === "\n" && !inQuotes) {
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else if (char !== "\r" || inQuotes) value += char;
  }
  if (value || row.length) {
    row.push(value);
    rows.push(row);
  }
  return rows;
};

export const parseLogsCsv = (
  text,
  _boundaryPolygon,
  selectedFloorId = "level-1",
  alignment = null,
) => {
  const csvRows = parseCsvRows(text);
  if (csvRows.length < 2) return { error: "CSV is empty." };
  const headers = csvRows[0].map((header) => String(header || "").trim());
  const rows = csvRows
    .slice(1)
    .filter(
      (values) =>
        values.length > 1 &&
        values.some((value) => String(value ?? "").trim() !== ""),
    )
    .map((values) =>
      Object.fromEntries(
        headers.map((header, index) => [header, values[index] ?? ""]),
      ),
    );
  return parseLogRows(rows, selectedFloorId, alignment);
};
