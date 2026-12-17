import test from "node:test";
import assert from "node:assert/strict";
import {
  areaOf,
  overlapWarnings,
  resizePolygonPoints,
} from "../src/utils/geometry.js";
import {
  localToGeographic,
  geographicToLocal,
} from "../src/utils/geographicAlignment.js";
import { createStoryBuildingTemplateWorkbook } from "../src/templates/buildingTemplate.js";
import {
  parseBuildingWorkbook,
  parseLogsCsv,
  createReviewedDetectedWorkbook,
} from "../src/utils/excelPlan.js";
import { readBuilding } from "../src/services/imports.js";
import { parseIndoorLogZip } from "../src/utils/indoorZip.js";
import JSZip from "jszip";

test("area and overlap geometry", () => {
  const room = {
    id: "a",
    floorId: "level-1",
    name: "A",
    shape: "rectangle",
    x: 0,
    z: 0,
    width: 10,
    depth: 10,
    height: 3,
  };
  assert.equal(areaOf(room), 100);
  assert.ok(
    Math.abs(
      areaOf({ ...room, shape: "circle", width: 4, depth: 4, radius: 2 }) -
        Math.PI * 4,
    ) < 0.05,
  );
  assert.equal(
    overlapWarnings([room, { ...room, id: "b", name: "B", x: 8 }]).length,
    1,
  );
});

test("custom polygons can be resized to any supported vertex count", () => {
  const hexagon = resizePolygonPoints(
    [
      { x: 0, z: 0 },
      { x: 8, z: 0 },
      { x: 8, z: 6 },
      { x: 0, z: 6 },
    ],
    6,
  );
  assert.equal(hexagon.length, 6);
  assert.ok(
    hexagon.every(
      (point) => Number.isFinite(point.x) && Number.isFinite(point.z),
    ),
  );
  assert.equal(resizePolygonPoints(hexagon, 100).length, 64);
});

test("geographic alignment round trips local coordinates", () => {
  const a = { lat: 28.6, lng: 77.2, x: 3, z: 5, rotationDeg: 25, unit: "m" };
  const geo = localToGeographic({ x: 10, z: 14 }, a),
    back = geographicToLocal(geo, a);
  assert.ok(Math.abs(back.x - 10) < 1e-6);
  assert.ok(Math.abs(back.z - 14) < 1e-6);
});

test("at zero rotation the top of the plan is north and the right is east", () => {
  const a = { lat: 28.6, lng: 77.2, x: 0, z: 0, rotationDeg: 0, unit: "m" };
  const up = localToGeographic({ x: 0, z: -10 }, a);
  const right = localToGeographic({ x: 10, z: 0 }, a);
  assert.ok(up.lat > a.lat && Math.abs(up.lng - a.lng) < 1e-9);
  assert.ok(right.lng > a.lng && Math.abs(right.lat - a.lat) < 1e-9);
});

test("existing building template imports with floor and shape data", async () => {
  const workbook = await createStoryBuildingTemplateWorkbook(3);
  const parsed = await parseBuildingWorkbook(await workbook.xlsx.writeBuffer());
  assert.equal(parsed.error, undefined);
  assert.equal(new Set(parsed.rooms.map((r) => r.floorId)).size, 3);
  assert.ok(parsed.rooms.some((r) => r.shape === "circle"));
  assert.ok(parsed.rooms.some((r) => r.shape === "polygon"));
  assert.ok(parsed.doors.length > 0);
});

test("building import accepts prefixed OOXML, absolute worksheet paths and custom relationship IDs", async () => {
  const workbook = await createStoryBuildingTemplateWorkbook(5);
  const zip = await JSZip.loadAsync(await workbook.xlsx.writeBuffer());
  const rels = await zip.file("xl/_rels/workbook.xml.rels").async("string");
  const customRels = rels
    .replace(/Id="rId(\d+)"/g, 'Id="sheetLink_$1"')
    .replace(/Target="worksheets\//g, 'Target="/xl/worksheets/')
    .replace(/(<\/?)([A-Za-z_][\w.-]*)(?=[\s/>])/g, "$1p:$2")
    .replace("<p:Relationships ", '<p:Relationships xmlns:p="http://schemas.openxmlformats.org/package/2006/relationships" ');
  zip.file("xl/_rels/workbook.xml.rels", customRels);
  let workbookXml = await zip.file("xl/workbook.xml").async("string");
  workbookXml = workbookXml
    .replace(/r:id="rId(\d+)"/g, 'r:id="sheetLink_$1"')
    .replace(/(<\/?)([A-Za-z_][\w.-]*)(?=[\s/>])/g, "$1p:$2")
    .replace("<p:workbook ", '<p:workbook xmlns:p="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ');
  zip.file("xl/workbook.xml", workbookXml);

  for (const part of Object.values(zip.files).filter((entry) =>
    /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name),
  )) {
    let xml = await part.async("string");
    xml = xml
      .replace(/(<\/?)([A-Za-z_][\w.-]*)(?=[\s/>])/g, "$1p:$2")
      .replace("<p:worksheet ", '<p:worksheet xmlns:p="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ');
    zip.file(part.name, xml);
  }

  const parsed = await parseBuildingWorkbook(
    await zip.generateAsync({ type: "arraybuffer" }),
  );
  assert.equal(parsed.error, undefined);
  assert.equal(new Set(parsed.rooms.map((room) => room.floorId)).size, 5);
});

test("building import retains floor elevations and reports invalid workbooks clearly", async () => {
  const ExcelJS = (await import("exceljs/dist/exceljs.min.js")).default;
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("BuildingMeta").addRows([
    ["unit"],
    ["m"],
  ]);
  workbook.addWorksheet("FloorMeta").addRows([
    ["floor_id", "floor_name", "floor_elevation_m"],
    ["gf", "Ground", 0],
    ["l1", "Level 1", 4.25],
  ]);
  workbook.addWorksheet("Rooms").addRows([
    ["floor_id", "room_id", "room_name", "x", "z", "width", "depth", "height"],
    ["gf", "r1", "Lobby", 0, 0, 5, 4, 3],
    ["l1", "r2", "Office", 1, 2, 6, 4, 3],
  ]);
  const bytes = await workbook.xlsx.writeBuffer();
  const result = await readBuilding({ arrayBuffer: async () => bytes });
  assert.deepEqual(result.floors.map((floor) => floor.elevation), [0, 4.25]);
  assert.deepEqual(result.rooms.map((room) => room.width), [5, 6]);

  const invalid = await parseBuildingWorkbook(new Uint8Array([1, 2, 3]));
  assert.match(invalid.error, /valid \.xlsx file/);
  assert.doesNotMatch(invalid.error, /TypeError|Cannot set properties/);
});

test("local and geographic CSV samples load with KPI values", () => {
  const data = "x,z,RSRP,latitude,longitude\n2,3,-85,,\n,, -95,28.6,77.2";
  const result = parseLogsCsv(data, null, "level-1", null);
  assert.equal(result.logs.length, 2);
  assert.equal(result.pendingAlignment, 1);
  assert.equal(result.logs[0].rsrp, -85);
});

test("reviewed image rooms download and reimport in metres", async () => {
  const room = {
    id: "detected",
    floorId: "level-1",
    name: "Detected office",
    shape: "rectangle",
    x: 2,
    z: 3,
    width: 6,
    depth: 4,
    height: 3,
  };
  const workbook = await createReviewedDetectedWorkbook(
    { rooms: [room], siteName: "Test", wallThickness: 0.2 },
    { id: "level-1", name: "Level 1" },
  );
  const parsed = await parseBuildingWorkbook(await workbook.xlsx.writeBuffer());
  assert.equal(parsed.rooms[0].width, 6);
  assert.equal(parsed.rooms[0].x, 2);
});

test("building workbook round trips walls and furniture for image plotting", async () => {
  const workbook = await createReviewedDetectedWorkbook(
    {
      siteName: "Office trace",
      wallThickness: 0.2,
      rooms: [
        {
          id: "R1",
          floorId: "level-1",
          name: "Office",
          x: 1,
          z: 2,
          width: 3,
          depth: 4,
          height: 3,
        },
      ],
      interiorWalls: [
        {
          id: "IW1",
          floorId: "level-1",
          x1: 0,
          z1: 5,
          x2: 8,
          z2: 5,
          material: "drywall",
        },
      ],
      furniture: [
        {
          id: "F1",
          floorId: "level-1",
          name: "Desk cluster",
          x: 4,
          z: 6,
          width: 2,
          depth: 1,
          height: 0.8,
        },
      ],
    },
    { id: "level-1", name: "Level 1" },
  );
  const parsed = await parseBuildingWorkbook(await workbook.xlsx.writeBuffer());
  assert.equal(parsed.rooms.length, 1);
  assert.deepEqual(
    [parsed.interiorWalls[0].x1, parsed.interiorWalls[0].z2],
    [0, 5],
  );
  assert.deepEqual([parsed.furniture[0].x, parsed.furniture[0].depth], [4, 1]);
});

test("standard network log ZIP loads samples and color ranges", async () => {
  const zip = new JSZip();
  zip.file("NetworkLog_sample.csv", "x,z,RSRP\n2,3,-85");
  zip.file(
    "ColorSettings_sample.csv",
    "metric,type,min,max,color,label\nrsrp,RANGE,-100,-80,#16a34a,Good",
  );
  const parsed = await parseIndoorLogZip(
    await zip.generateAsync({ type: "uint8array" }),
    "level-1",
    null,
  );
  assert.equal(parsed.logs.length, 1);
  assert.equal(parsed.logs[0].rsrp, -85);
  assert.equal(parsed.zipThresholds.rsrp[0].color, "#16a34a");
});
