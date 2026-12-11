const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]);
const COLOUR = { ok: "#1f8a4c", "near limit": "#d98200", PoE: "#c0392b", "too long": "#c0392b" };
const floorOrder = (floors) => [...floors].sort((a, b) => (+b.elevation || 0) - (+a.elevation || 0));
const AP_W = 142;
const AP_H = 44;
const RACK_W = 150;
const RACK_H = 54;
const SWITCH_W = 160;
const PANEL_W = 160;

/** Multi-floor Wi-Fi schematic: bands show components by floor, not their room positions. */
export function buildWifiBuildingSvg({ plan, design, racks = [], risers = [] }) {
  const floors = floorOrder(plan.floors || []);
  if (!floors.length) return null;
  const runRiserIds = [...new Set((design.runs || []).map((run) => run.riserId).filter(Boolean))];
  const risersById = new Map(risers.map((riser) => [riser.id, riser]));
  for (const id of runRiserIds) if (!risersById.has(id)) risersById.set(id, { id, name: id });
  const riserList = [...risersById.values()];
  const laneStart = 168;
  const laneGap = 26;
  const contentX = laneStart + Math.max(1, riserList.length) * laneGap + 24;
  const SWITCH_X = contentX + RACK_W + 34;
  const PANEL_X = SWITCH_X + SWITCH_W + 24;
  const AP_START_X = PANEL_X + PANEL_W + 52;
  const AP_COLS = 5;
  const canvasW = AP_START_X + AP_COLS * (AP_W + 20) + 30;
  const apSources = (plan.sources || []).filter((source) => source.kind === "wifi");
  const runByAp = new Map((design.runs || []).map((run) => [run.apId, run]));
  const rackById = new Map(racks.map((rack) => [rack.id, rack]));
  const floorInfo = floors.map((floor) => {
    const aps = apSources.filter((ap) => ap.floorId === floor.id).sort((a, b) => String(a.name || a.id).localeCompare(String(b.name || b.id), undefined, { numeric: true }));
    const floorRacks = racks.filter((rack) => rack.floorId === floor.id);
    const rows = Math.max(1, Math.ceil(aps.length / AP_COLS));
    const height = Math.max(126, 58 + rows * 64, 42 + floorRacks.length * 70);
    const floorRuns = (design.runs || []).filter((run) => run.floorId === floor.id || rackById.get(run.rackId)?.floorId === floor.id);
    return { floor, aps, floorRacks, height, runs: floorRuns };
  });
  let y = 58;
  for (const info of floorInfo) {
    info.y = y;
    info.rackPositions = new Map(info.floorRacks.map((rack, index) => [rack.id, y + 49 + index * 70]));
    info.apPositions = new Map(info.aps.map((ap, index) => [ap.id, { x: AP_START_X + (index % AP_COLS) * (AP_W + 20), y: y + 38 + Math.floor(index / AP_COLS) * 64 }]));
    info.riserPositions = new Map(riserList
      .filter((riser) => !riser.floorIds || riser.floorIds.includes(info.floor.id))
      .map((riser) => [riser.id, y + info.height / 2]));
    y += info.height + 12;
  }
  const height = y + 6;
  const floorById = new Map(floorInfo.map((info) => [info.floor.id, info]));
  const riserLane = new Map(riserList.map((riser, index) => [riser.id, laneStart + index * laneGap]));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvasW} ${height}" width="${canvasW}" height="${height}" font-family="Arial, Helvetica, sans-serif">`];
  out.push(`<rect width="${canvasW}" height="${height}" fill="#ffffff"/>`);
  out.push(`<text x="18" y="32" font-size="20" font-weight="700" fill="#173b33">Wi-Fi Design Plan</text>`);
  out.push(`<text x="${canvasW - 18}" y="31" font-size="12" text-anchor="end" fill="#607970">${floors.length} floors · ${apSources.length} APs · ${racks.length} racks · ${(design.runs || []).length} routed links</text>`);
  out.push(`<text x="${contentX}" y="49" font-size="11" font-weight="700" fill="#607970">RACKS</text>`);
  out.push(`<text x="${SWITCH_X}" y="49" font-size="11" font-weight="700" fill="#607970">ACCESS SWITCHES</text>`);
  out.push(`<text x="${PANEL_X}" y="49" font-size="11" font-weight="700" fill="#607970">PATCH PANELS</text>`);
  out.push(`<text x="${AP_START_X}" y="49" font-size="11" font-weight="700" fill="#607970">ACCESS POINTS · ETHERNET RUNS</text>`);

  floorInfo.forEach(({ floor, height: bandH, y: bandY }, bandIndex) => {
    out.push(`<rect x="8" y="${bandY}" width="${canvasW - 16}" height="${bandH}" rx="6" fill="#${bandIndex % 2 ? "f8faf9" : "ffffff"}" stroke="#dce7e2"/>`);
    out.push(`<text x="20" y="${bandY + 25}" font-size="16" font-weight="700" fill="#24443b">${esc(floor.name || floor.id)}</text>`);
    out.push(`<text x="20" y="${bandY + 44}" font-size="11" fill="#71877f">${(+floor.elevation || 0).toFixed(1)} m</text>`);
    out.push(`<text x="20" y="${bandY + 62}" font-size="10" fill="#71877f">${racks.filter((rack) => rack.floorId === floor.id).length} racks · ${apSources.filter((ap) => ap.floorId === floor.id).length} APs</text>`);
  });

  // Draw the shared vertical riser lanes behind the floor-to-floor bands.
  for (const riser of riserList) {
    const joined = floorInfo.filter(({ floor }) => !riser.floorIds || riser.floorIds.includes(floor.id));
    if (joined.length < 2) continue;
    const x = riserLane.get(riser.id);
    const first = joined[0];
    const last = joined[joined.length - 1];
    const usage = (design.riserUse || []).find((item) => item.id === riser.id);
    out.push(`<line x1="${x}" y1="${first.y + first.height / 2}" x2="${x}" y2="${last.y + last.height / 2}" stroke="#7c3aed" stroke-width="3" stroke-dasharray="8 4"/>`);
    out.push(`<text x="${x}" y="${first.y + 14}" font-size="10" text-anchor="middle" fill="#5b21b6">${esc(riser.name || "Riser")}</text>`);
    out.push(`<text x="${x}" y="${first.y + 27}" font-size="9" text-anchor="middle" fill="#7c3aed">${usage?.cables || 0} cables</text>`);
  }

  floorInfo.forEach((info) => {
    const { floor, aps, floorRacks, height: bandH } = info;
    out.push(`<g data-wifi-floor-id="${esc(floor.id)}">`);

    // Wi-Fi runs are schematic connections between equipment. Their polylines
    // deliberately ignore room coordinates while retaining floor and riser hops.
    for (const run of info.runs) {
      const apPos = info.apPositions.get(run.apId);
      const color = COLOUR[run.check] || COLOUR.ok;
      const rack = rackById.get(run.rackId);
      const rackFloor = rack && floorById.get(rack.floorId);
      if (run.riserId && riserLane.has(run.riserId)) {
        const laneX = riserLane.get(run.riserId);
        if (rackFloor?.floor.id === floor.id) {
          const rackY = rackFloor.rackPositions.get(rack.id) + RACK_H / 2;
          const panelRight = PANEL_X + PANEL_W;
          out.push(`<polyline data-wifi-run-ap="${esc(run.apId)}" points="${panelRight},${rackY} ${laneX + 8},${rackY} ${laneX + 8},${info.riserPositions.get(run.riserId) ?? rackY} ${laneX},${info.riserPositions.get(run.riserId) ?? rackY}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`);
        }
        if (run.floorId === floor.id && apPos) {
          const apY = apPos.y + AP_H / 2;
          out.push(`<polyline data-wifi-run-ap="${esc(run.apId)}" points="${laneX},${info.riserPositions.get(run.riserId) ?? apY} ${laneX + 8},${info.riserPositions.get(run.riserId) ?? apY} ${laneX + 8},${apY} ${apPos.x},${apY}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`);
        }
      } else if (run.floorId === floor.id && rackFloor?.floor.id === floor.id && apPos) {
        const rackY = info.rackPositions.get(rack.id) + RACK_H / 2;
        const apY = apPos.y + AP_H / 2;
        const elbowX = AP_START_X - 28;
        out.push(`<polyline data-wifi-run-ap="${esc(run.apId)}" points="${PANEL_X + PANEL_W},${rackY} ${elbowX},${rackY} ${elbowX},${apY} ${apPos.x},${apY}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`);
      }
    }

    for (const riser of riserList.filter((item) => !item.floorIds || item.floorIds.includes(floor.id))) {
      const laneX = riserLane.get(riser.id);
      const markerY = info.riserPositions.get(riser.id) ?? bandY + bandH / 2;
      out.push(`<g><rect x="${laneX - 7}" y="${markerY - 7}" width="14" height="14" transform="rotate(45 ${laneX} ${markerY})" fill="#7c3aed" stroke="#fff" stroke-width="2"/><text x="${laneX}" y="${markerY + 24}" font-size="9" text-anchor="middle" fill="#5b21b6">${esc(riser.name || "Riser")}</text></g>`);
    }

    floorRacks.forEach((rack) => {
      const rackY = info.rackPositions.get(rack.id);
      const summary = (design.racks || []).find((item) => item.rackId === rack.id);
      const mainRoom = summary?.role === "MDF" ? "MDF" : "IDF";
      const centerY = rackY + RACK_H / 2;
      out.push(`<line x1="${contentX + RACK_W}" y1="${centerY}" x2="${SWITCH_X}" y2="${centerY}" stroke="#497369" stroke-width="2"/>`);
      out.push(`<line x1="${SWITCH_X + SWITCH_W}" y1="${centerY}" x2="${PANEL_X}" y2="${centerY}" stroke="#497369" stroke-width="2"/>`);
      out.push(`<g><rect x="${contentX}" y="${rackY}" width="${RACK_W}" height="${RACK_H}" rx="7" fill="#172c3a" stroke="#0d7662" stroke-width="1.5"/><text x="${contentX + 10}" y="${rackY + 20}" font-size="11" font-weight="700" fill="#fff">${esc(rack.name || "Rack")}</text><text x="${contentX + 10}" y="${rackY + 39}" font-size="9" fill="#dbe7ed">${mainRoom} · rack</text></g>`);
      out.push(`<g><rect x="${SWITCH_X}" y="${rackY + 4}" width="${SWITCH_W}" height="${RACK_H - 8}" rx="6" fill="#e8f2ef" stroke="#4c8073"/><text x="${SWITCH_X + 10}" y="${rackY + 23}" font-size="11" font-weight="700" fill="#24443b">${summary?.switches || 0} × PoE switch</text><text x="${SWITCH_X + 10}" y="${rackY + 39}" font-size="9" fill="#607970">${summary?.poeAllocatedW || 0} W allocated</text></g>`);
      out.push(`<g><rect x="${PANEL_X}" y="${rackY + 4}" width="${PANEL_W}" height="${RACK_H - 8}" rx="6" fill="#f0edfa" stroke="#8170ad"/><text x="${PANEL_X + 10}" y="${rackY + 23}" font-size="11" font-weight="700" fill="#43356b">${summary?.patchPanels || 0} × patch panel</text><text x="${PANEL_X + 10}" y="${rackY + 39}" font-size="9" fill="#70658b">${summary?.apCount || 0} AP drops</text></g>`);
    });

    aps.forEach((ap) => {
      const apPos = info.apPositions.get(ap.id);
      const run = runByAp.get(ap.id);
      const status = run ? `${Number(run.permanentLinkM).toFixed(1)} m · ${run.check}` : "Not routed";
      const color = run ? (COLOUR[run.check] || COLOUR.ok) : "#87968f";
      out.push(`<g data-wifi-ap-id="${esc(ap.id)}" role="button" tabindex="0" aria-label="Access point ${esc(ap.name || "AP")}"><rect x="${apPos.x}" y="${apPos.y}" width="${AP_W}" height="${AP_H}" rx="7" fill="#fff" stroke="${color}" stroke-width="2"/><circle cx="${apPos.x + 16}" cy="${apPos.y + 22}" r="6" fill="#2563eb"/><text x="${apPos.x + 29}" y="${apPos.y + 18}" font-size="10.5" font-weight="700" fill="#1e293b">${esc(ap.name || "Access point")}</text><text x="${apPos.x + 29}" y="${apPos.y + 33}" font-size="9.5" fill="${color}">${esc(status)}</text></g>`);
    });

    if (!floorRacks.length) out.push(`<text x="${contentX + 8}" y="${bandY + 30}" font-size="11" fill="#7f1d1d">No rack on this floor</text>`);
    if (!aps.length) out.push(`<text x="${AP_START_X}" y="${bandY + 30}" font-size="11" fill="#71877f">No Wi-Fi APs on this floor</text>`);
    out.push(`</g>`);
  });
  out.push(`</svg>`);
  return { svg: out.join("\n"), width: canvasW, height, floors: floorInfo.length };
}
