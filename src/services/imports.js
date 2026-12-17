import {
  parseBuildingWorkbook,
  parseLogsWorkbook,
  parseLogsCsv,
  createReviewedDetectedWorkbook,
  downloadWorkbook,
} from "../utils/excelPlan.js";
import { parseIndoorLogZip } from "../utils/indoorZip.js";
import { createStoryBuildingTemplateWorkbook } from "../templates/buildingTemplate.js";

// ExcelJS in the browser accepts an ArrayBuffer (not a plain Uint8Array) as its input
const fileBytes = async (file) => file.arrayBuffer();

export async function readBuilding(file) {
  const parsed = await parseBuildingWorkbook(await fileBytes(file));
  if (parsed.error) throw Error(parsed.error);
  const floors = [
    ...new Map(
      parsed.rooms.map((room) => [
        room.floorId,
        {
          id: room.floorId,
          name: room.floorName || room.floorId,
          elevation: Number.isFinite(room.floorElevationM)
            ? room.floorElevationM
            : 0,
        },
      ]),
    ).values(),
  ];
  return { ...parsed, floors };
}

export async function readLogs(file, floorId, alignment) {
  const extension = file.name.split(".").pop().toLowerCase();
  const parsed =
    extension === "zip"
      ? await parseIndoorLogZip(await fileBytes(file), floorId, alignment)
      : extension === "csv"
        ? parseLogsCsv(await file.text(), null, floorId, alignment)
        : await parseLogsWorkbook(
            await fileBytes(file),
            null,
            floorId,
            alignment,
          );
  if (parsed.error) throw Error(parsed.error);
  return parsed;
}

export async function downloadReviewedRooms(
  rooms,
  projectName,
  wallThickness,
  floor,
  interiorWalls = [],
  furniture = [],
) {
  const workbook = await createReviewedDetectedWorkbook(
    { rooms, interiorWalls, furniture, siteName: projectName, wallThickness },
    floor,
  );
  await downloadWorkbook(workbook, "reviewed_floor_plan.xlsx");
}

export async function downloadBuildingTemplate() {
  await downloadWorkbook(
    await createStoryBuildingTemplateWorkbook(3),
    "building_template.xlsx",
  );
}
