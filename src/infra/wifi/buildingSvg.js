import { floorRoutingInput } from "../core/planGeometry.js";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
const COLOUR = { ok: "#1f8a4c", "near limit": "#d98200", PoE: "#c0392b", "too long": "#c0392b" };
const WALL = { blocked: ["#9a3412", 0.18, false], permitted: ["#16a34a", 0.14, true], penalty: ["#7a8794", 0.12, false] };
const PAD = 2;
const MAP_W = 920;
const MIN_MAP_H = 100;
const BAND_GAP = 12;
const floorOrder = (floors) => [...floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));

function fallbackBounds(plan, floorId, racks, risers) {
  const points = [
    ...(plan.sources || []).filter((item) => item.floorId === floorId).map((item) => ({ x: +item.x || 0, z: +item.z || 0 })),
    ...racks.filter((item) => item.floorId === floorId).map((item) => ({ x: +item.x || 0, z: +item.z || 0 })),
    ...risers.filter((item) => !item.floorIds || item.floorIds.includes(floorId)).map((item) => ({ x: +item.x || 0, z: +item.z || 0 })),
  ];
  if (!points.length) return { minX: -10, maxX: 10, minZ: -7, maxZ: 7 };
  const xs = points.map((point) => point.x);
  const zs = points.map((point) => point.z);
  const spanX = Math.max(20, Math.max(...xs) - Math.min(...xs));
  const spanZ = Math.max(14, Math.max(...zs) - Math.min(...zs));
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cz = (Math.max(...zs) + Math.min(...zs)) / 2;
  return { minX: cx - spanX / 2, maxX: cx + spanX / 2, minZ: cz - spanZ / 2, maxZ: cz + spanZ / 2 };
}

function polyline(points) {
  return points.map((point) => `${point.x},${point.z}`).join(" ");
}

/** Stacked building view: every floor has its own plan band and routed Wi-Fi cabling. */
export function buildWifiBuildingSvg({ plan, design, racks = [], risers = [], pathway = {} }) {
  const floors = floorOrder(plan.floors || []);
  if (!floors.length) return null;
  const usedRisers = risers.filter((riser) => (design.riserUse || []).some((used) => used.id === riser.id && used.cables > 0));
  const laneStart = 174;
  const laneGap = 22;
  const mapX = laneStart + Math.max(1, usedRisers.length) * laneGap + 20;
  const canvasW = mapX + MAP_W + 28;
  const floorInfo = floors.map((floor) => {
    const input = floorRoutingInput(plan, floor.id, pathway);
    const bounds = input?.bounds || fallbackBounds(plan, floor.id, racks, risers);
    const width = Math.max(8, bounds.maxX - bounds.minX);
    const height = Math.max(8, bounds.maxZ - bounds.minZ);
    const scale = Math.min(MAP_W / (width + PAD * 2), 640 / (height + PAD * 2));
    const mapH = Math.max(MIN_MAP_H, height * scale + PAD * 2);
    const apCount = (plan.sources || []).filter((item) => item.kind === "wifi" && item.floorId === floor.id).length;
    const rackCount = racks.filter((item) => item.floorId === floor.id).length;
    const floorRuns = (design.runs || []).filter((run) => run.paths.some((path) => path.floorId === floor.id));
    return { floor, input, bounds, scale, mapH, apCount, rackCount, floorRuns };
  });
  let y = 56;
  for (const item of floorInfo) {
    item.y = y;
    item.mapY = y + 8 + (item.mapH - (item.bounds.maxZ - item.bounds.minZ) * item.scale) / 2;
    y += item.mapH + BAND_GAP;
  }
  const height = y + 8;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasW} ${height}" width="${canvasW}" height="${height}" font-family="Arial, Helvetica, sans-serif">`];
  out.push(`<rect width="${canvasW}" height="${height}" fill="#ffffff"/>`);
  out.push(`<text x="18" y="32" font-size="20" font-weight="700" fill="#173b33">Wi-Fi Design Plan · all floors</text>`);
  out.push(`<text x="${canvasW - 18}" y="31" font-size="12" text-anchor="end" fill="#607970">${floors.length} floors · ${(plan.sources || []).filter((item) => item.kind === "wifi").length} APs · ${racks.length} racks · ${(design.runs || []).length} routed links</text>`);

  floorInfo.forEach(({ floor, input, bounds, scale, mapH, apCount, rackCount, floorRuns, y: bandY, mapY }, index) => {
    out.push(`<g data-wifi-floor-id="${esc(floor.id)}">`);
    out.push(`<rect x="8" y="${bandY}" width="${canvasW - 16}" height="${mapH}" rx="6" fill="#${index % 2 ? "f8faf9" : "ffffff"}" stroke="#dce7e2"/>`);
    out.push(`<text x="20" y="${bandY + 24}" font-size="16" font-weight="700" fill="#24443b">${esc(floor.name || floor.id)}</text>`);
    out.push(`<text x="20" y="${bandY + 43}" font-size="11" fill="#71877f">${(+floor.elevation || 0).toFixed(1)} m · ${apCount} APs · ${rackCount} racks · ${floorRuns.length} links</text>`);
    out.push(`<g transform="translate(${mapX},${mapY}) scale(${scale}) translate(${-bounds.minX},${-bounds.minZ})">`);
    const b = bounds;
    out.push(`<rect x="${b.minX}" y="${b.minZ}" width="${b.maxX - b.minX}" height="${b.maxZ - b.minZ}" fill="#fff" stroke="#a9beb5" stroke-width="0.2"/>`);
    if (input) {
      for (const polygon of input.footprintPolygons || []) out.push(`<polygon points="${polyline(polygon)}" fill="#f5f8f6" stroke="none"/>`);
      for (const polygon of input.noGo || []) out.push(`<polygon points="${polyline(polygon)}" fill="#dc2626" fill-opacity=".13" stroke="#dc2626" stroke-width=".16" stroke-dasharray=".7 .4"/>`);
      for (const tray of input.trays || []) out.push(`<polyline points="${polyline(tray.points)}" fill="none" stroke="#1d4ed8" stroke-opacity=".45" stroke-width=".38"${tray.status === "confirmed" ? "" : ` stroke-dasharray=".8 .4"`}/>`);
      for (const wall of input.walls || []) {
        const [color, width, dashed] = WALL[wall.policy] || WALL.penalty;
        out.push(`<line x1="${wall.a.x}" y1="${wall.a.z}" x2="${wall.b.x}" y2="${wall.b.z}" stroke="${color}" stroke-width="${width}"${dashed ? ` stroke-dasharray=".7 .4"` : ""}/>`);
      }
    }
    for (const run of floorRuns) {
      for (const path of run.paths.filter((item) => item.floorId === floor.id && item.points?.length)) {
        const color = COLOUR[run.check] || COLOUR.ok;
        out.push(`<polyline data-wifi-run-ap="${esc(run.apId)}" points="${polyline(path.points)}" fill="none" stroke="${color}" stroke-width=".24" stroke-linecap="round" stroke-linejoin="round"${run.pathwayStatus === "estimated" ? ` stroke-dasharray=".9 .45"` : ""}/>`);
        if (path.to === "ap" || path.from === "ap") {
          const endpoint = path.to === "ap" ? path.points[path.points.length - 1] : path.points[0];
          out.push(`<text x="${endpoint.x}" y="${endpoint.z - 1}" font-size="1.2" fill="${color}" text-anchor="middle">${Number(run.permanentLinkM).toFixed(1)} m</text>`);
        }
      }
    }
    for (const riser of risers.filter((item) => !item.floorIds || item.floorIds.includes(floor.id))) {
      out.push(`<g><rect x="${riser.x - 0.8}" y="${riser.z - 0.8}" width="1.6" height="1.6" transform="rotate(45 ${riser.x} ${riser.z})" fill="#7c3aed" stroke="#fff" stroke-width=".15"/><text x="${riser.x + 1}" y="${riser.z - 1}" font-size="1.35" fill="#5b21b6">${esc(riser.name || "Riser")}</text></g>`);
    }
    for (const rack of racks.filter((item) => item.floorId === floor.id)) {
      const summary = (design.racks || []).find((item) => item.rackId === rack.id);
      out.push(`<g><rect x="${rack.x - 1.5}" y="${rack.z - 1.1}" width="3" height="2.2" rx=".2" fill="#172c3a"/><text x="${rack.x}" y="${rack.z - .15}" font-size=".68" fill="#fff" font-weight="700" text-anchor="middle">RACK</text><text x="${rack.x}" y="${rack.z + .62}" font-size=".48" fill="#dbe7ed" text-anchor="middle">${summary ? `SW ${summary.switches} · PP ${summary.patchPanels}` : "IDF / MDF"}</text><text x="${rack.x + 1.8}" y="${rack.z}" font-size="1.35" fill="#172c3a">${esc(rack.name || "Rack")}</text></g>`);
    }
    for (const ap of (plan.sources || []).filter((item) => item.kind === "wifi" && item.floorId === floor.id)) {
      out.push(`<g data-wifi-ap-id="${esc(ap.id)}" role="button" tabindex="0" aria-label="Access point ${esc(ap.name || "AP")}"><circle cx="${ap.x}" cy="${ap.z}" r=".7" fill="#2563eb" stroke="#fff" stroke-width=".2"/><text x="${ap.x + .9}" y="${ap.z + .35}" font-size="1.3" fill="#1e293b">${esc(ap.name || "AP")}</text></g>`);
    }
    out.push(`</g></g>`);
  });

  usedRisers.forEach((riser, index) => {
    const joined = floorInfo.filter(({ floor }) => !riser.floorIds || riser.floorIds.includes(floor.id));
    if (joined.length < 2) return;
    const x = laneStart + index * laneGap;
    const top = joined[0].y + 10;
    const bottom = joined[joined.length - 1].y + joined[joined.length - 1].mapH - 10;
    const usage = (design.riserUse || []).find((item) => item.id === riser.id);
    out.push(`<line x1="${x}" y1="${top}" x2="${x}" y2="${bottom}" stroke="#7c3aed" stroke-width="3" stroke-dasharray="8 4"/>`);
    out.push(`<text x="${x - 5}" y="${top - 4}" font-size="10" text-anchor="end" fill="#5b21b6">${esc(riser.name || "Riser")} · ${usage?.cables || 0} cables</text>`);
    joined.forEach(({ y: bandY, mapH }) => out.push(`<line x1="${x}" y1="${bandY + mapH / 2}" x2="${mapX - 6}" y2="${bandY + mapH / 2}" stroke="#7c3aed" stroke-width="1.2" stroke-dasharray="4 3"/>`));
  });
  out.push(`</svg>`);
  return { svg: out.join("\n"), width: canvasW, height, floors: floorInfo.length };
}
