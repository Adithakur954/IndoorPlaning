import { calculateWifiLinkLength, calculateWifiRouteMetrics, evaluateWifiEthernet, packWifiSwitchLoads, checkWifiRack, routeWifiGridShared, chooseWifiSwitch, selectWifiUplinks } from "./engineeringService.js";
import { withGrid } from "./rustFloorGrid.js";
import { DEFAULT_WIFI_CATALOGUE, DEFAULT_WIFI_RULES } from "./catalogue.js";
import { POE_TYPES } from "./ethernet.js";
import { wifiHeights, wifiRoute3D } from "./route3d.js";
import { floorPowerRoutes, pathwayStated, roomCeiling, withDefaults } from "../core/pathway.js";
import { areaOf, inside } from "../../utils/geometry.js";
import { approvalSummary, STATUS_TEXT } from "./approval.js";

const endpoint = (kind, run, input) => kind === "rack"
  ? (input.racks || []).find((x) => x.id === run.rackId)
  : kind === "riser"
    ? (input.risers || []).find((x) => x.id === run.riserId)
    : (input.plan?.sources || []).find((x) => x.id === run.apId);

function routeFromRust(route, grid) {
  return {
    cells: route.cells, edges: route.edges, horizontalM: route.horizontal_m,
    snapM: route.snap_m, gridM: route.edges.length * grid.cellM,
    crossings: route.crossings, permittedCrossings: route.permitted_crossings,
    penetrations: route.penetrations, crossingPoints: route.crossing_points || [],
    onTrayM: route.on_tray_m,
  };
}

async function applyRustSharedTrunks(design, input, routingGrids, rules) {
  if (!(rules.trayShareFactor < 1)) return true;
  if (!routingGrids) return false;
  const byFloor = new Map();
  for (const run of design.runs || []) for (let i = 0; i < (run.paths || []).length; i++) {
    const path = run.paths[i]; const gridEntry = routingGrids.get(path.floorId);
    if (!gridEntry) continue;
    const source = endpoint(path.from, run, input); const target = endpoint(path.to, run, input);
    if (!source || !target) continue;
    const key = `${source.x},${source.z}|${target.x},${target.z}`;
    const baseline = gridEntry.routes?.get(key);
    const fixedEdges = run.edited ? path.points.slice(1).map((p, index) => {
      const a = path.points[index];
      const cell = (q) => Math.round((q.z - gridEntry.grid.minZ) / gridEntry.grid.cellM - 0.5) * gridEntry.grid.nx
        + Math.round((q.x - gridEntry.grid.minX) / gridEntry.grid.cellM - 0.5);
      const x = cell(a), y = cell(p);
      return `${Math.min(x, y)}-${Math.max(x, y)}`;
    }) : [];
    const item = { run, i, path, source, target, baseline, fixedEdges };
    (byFloor.get(path.floorId) || byFloor.set(path.floorId, []).get(path.floorId)).push(item);
  }
  for (const [floorId, items] of byFloor) {
    const { grid, routes } = routingGrids.get(floorId);
    items.sort((a, b) => (b.baseline?.horizontalM || 0) - (a.baseline?.horizontalM || 0));
    try {
      const batch = await withGrid(grid, rules, routeWifiGridShared, {
        used_factor: rules.trayShareFactor, max_detour_fraction: rules.maxDetourFraction,
        routes: items.map(({ source, target, fixedEdges }) => ({ source: { x: source.x, z: source.z }, target: { x: target.x, z: target.z }, fixed_edges: fixedEdges })),
      });
      for (let i = 0; i < items.length; i++) {
        const route = batch.routes?.[i]; if (!route) continue;
        const item = items[i]; const decoded = routeFromRust(route, grid);
        item.path.points = decoded.cells.map((cell) => ({ x: grid.centerX(cell % grid.nx), z: grid.centerZ(Math.floor(cell / grid.nx)) }));
        item.path.__rustRoute = decoded;
      }
      const heights = wifiHeights({ plan: input.plan, pathway: withDefaults(input.pathway || {}), rules, floorInput: (id) => routingGrids.get(id)?.input });
      for (const run of new Set(items.map((item) => item.run))) {
        if ((run.paths || []).some((path) => !path.__rustRoute)) continue;
        const ap = (input.plan?.sources || []).find((source) => source.id === run.apId);
        const rack = (input.racks || []).find((candidate) => candidate.id === run.rackId);
        const riser = (input.risers || []).find((candidate) => candidate.id === run.riserId);
        const legs = run.paths.map((path) => ({
          floorId: path.floorId, from: endpoint(path.from, run, input), to: endpoint(path.to, run, input),
          route: path.__rustRoute,
        }));
        const route3d = wifiRoute3D({ legs, ap, rack, riser, heights, gridOf: (id) => routingGrids.get(id).grid });
        run.route3d.points = route3d.points;
        run.route3d.centrelineM = route3d.centrelineM;
        run.route3d.horizontalM = route3d.horizontalM;
        run.route3d.bends = route3d.bends;
        run.route3d.apDropM = route3d.apDropM;
        run.route3d.rackDropM = route3d.rackDropM;
        run.route3d.riserM = route3d.riserM;
        run.route3d.estimated = route3d.estimated;
        run.route3d.heights = route3d.heights;
        run.horizontalM = route3d.horizontalM;
        run.verticalM = route3d.apDropM + route3d.rackDropM + route3d.riserM;
        const crossings = run.paths.reduce((sum, path) => sum + path.__rustRoute.crossings, 0);
        const permitted = run.paths.reduce((sum, path) => sum + path.__rustRoute.permittedCrossings, 0);
        const penetrations = run.paths.reduce((sum, path) => sum + path.__rustRoute.penetrations, 0);
        run.crossings = crossings; run.permittedCrossings = permitted; run.penetrations = penetrations;
        run.onTrayM = run.paths.reduce((sum, path) => sum + path.__rustRoute.onTrayM, 0);
        run.layers = { ...run.layers, trayM: run.onTrayM, estimatedCrossings: crossings, ceilingCrossings: permitted, penetrations };
        run.crossingPoints = run.paths.flatMap((path) => path.__rustRoute.crossingPoints.map((p) => ({ ...p, floorId: path.floorId })));
      }
    } catch { return false; }
  }
  return true;
}

function reconcileTrayAndCableBoq(design, input, routingGrids, rules, catalogue) {
  const canReconcileTray = (design.runs || []).every((run) => (run.paths || []).every((path) => routingGrids?.has(path.floorId)));
  const edgesByFloor = new Map(); const loadByEdge = new Map();
  const conduitEdges = new Set(); const closePowerEdges = new Set();
  const roomsByFloor = new Map(); const powerByFloor = new Map();
  const pathway = withDefaults(input.pathway || {});
  const noVoid = (roomId) => {
    const ceiling = roomCeiling(pathway, roomId);
    return ceiling.type === "solid" || ceiling.voidAccess === "restricted" || ceiling.voidAccess === "none";
  };
  const distanceToSegment = (px, pz, a, b) => {
    const dx=b.x-a.x, dz=b.z-a.z, length2=dx*dx+dz*dz;
    const t=length2?Math.max(0,Math.min(1,((px-a.x)*dx+(pz-a.z)*dz)/length2)):0;
    return Math.hypot(px-(a.x+dx*t),pz-(a.z+dz*t));
  };
  let maxCablesPerSection = 0;
  for (const run of design.runs || []) {
    let runConduitM=0;
    for (const path of run.paths || []) {
      const entry=routingGrids?.get(path.floorId); const grid=entry?.grid; if(!grid) continue;
      let edges=path.__rustRoute?.edges;
      if(!edges){
        const cells=path.points.map((p)=>Math.round((p.z-grid.minZ)/grid.cellM-0.5)*grid.nx+Math.round((p.x-grid.minX)/grid.cellM-0.5));
        edges=cells.slice(1).map((cell,i)=>`${Math.min(cell,cells[i])}-${Math.max(cell,cells[i])}`);
      }
      const floorEdges=edgesByFloor.get(path.floorId)||edgesByFloor.set(path.floorId,new Set()).get(path.floorId);
      const rooms=roomsByFloor.get(path.floorId)||roomsByFloor.set(path.floorId,(input.plan?.rooms||[]).filter((room)=>room.floorId===path.floorId).sort((a,b)=>areaOf(a)-areaOf(b))).get(path.floorId);
      const powers=powerByFloor.get(path.floorId)||powerByFloor.set(path.floorId,floorPowerRoutes(input.pathway||{},path.floorId)).get(path.floorId);
      for(const edge of new Set(edges)){
        floorEdges.add(edge);
        const key=`${path.floorId}:${edge}`;
        const load=(loadByEdge.get(key)||0)+1;loadByEdge.set(key,load);maxCablesPerSection=Math.max(maxCablesPerSection,load);
        const [a,b]=edge.split("-").map(Number);
        const x=(grid.centerX(a%grid.nx)+grid.centerX(b%grid.nx))/2;
        const z=(grid.centerZ(Math.floor(a/grid.nx))+grid.centerZ(Math.floor(b/grid.nx)))/2;
        const room=rooms.find((item)=>inside(x,z,item));
        if(room&&noVoid(room.id)){conduitEdges.add(key);runConduitM+=grid.cellM;}
        if(powers.some((power)=>power.points.slice(1).some((point,index)=>distanceToSegment(x,z,power.points[index],point)<=rules.powerSeparationM))) closePowerEdges.add(key);
      }
      delete path.__rustRoute;
    }
    run.layers={...run.layers,conduitM:Math.round(runConduitM*100)/100};
    run.pathwayStatus=pathway.routeEdits?.[run.apId]?.confirmed?"confirmed":pathwayStated(input.pathway||{})&&run.crossings===0?"stated":"estimated";
    design.violations=design.violations.filter((violation)=>!(violation.item===run.apName&&/the route passes \d+ wall\(s\)/.test(violation.message)));
    if(run.crossings>0)design.violations.push({severity:"warning",item:run.apName,message:`the route passes ${run.crossings} wall(s) on the assumption that cable can go over them. Ceiling access is not confirmed: set the ceiling settings or mark the wall (opening, sleeve, not permitted).`});
  }
  let trayM=0, existingTrayM=0, newTrayM=0;
  for(const [floorId,edges] of edgesByFloor){
    const grid=routingGrids.get(floorId).grid;trayM+=edges.size*grid.cellM;
    for(const edge of edges){const [a,b]=edge.split("-").map(Number);const code=(b-a===1?grid.trayRight[a]:grid.trayDown[a]);if(code===2)existingTrayM+=grid.cellM;else newTrayM+=grid.cellM;}
  }
  if (canReconcileTray) {
    design.trayM=Math.round(trayM*100)/100; design.existingTrayM=Math.round(existingTrayM*100)/100;
    design.maxCablesPerSection=maxCablesPerSection;
    design.conduitM=Math.round(conduitEdges.size*(routingGrids.values().next().value?.grid.cellM||rules.cellM)*100)/100;
    design.powerSeparationM=Math.round(closePowerEdges.size*(routingGrids.values().next().value?.grid.cellM||rules.cellM)*100)/100;
    design.violations=design.violations.filter((violation)=>!(violation.item==="Cable tray"&&/the busiest tray section carries/.test(violation.message))
      &&!(violation.item==="Cable bundles"&&/cables share one tray section/.test(violation.message))
      &&!(violation.item==="Power and data"&&/m of data route runs within/.test(violation.message)));
    const tray=catalogue.passive?.tray; const cablePart=catalogue.cables?.[rules.cablePartId];
    const cableArea=Math.PI*((cablePart?.outerDiameterMm||7.5)/2)**2;
    const widths=[100,150,200,300,450,600,900];
    design.trayFill=null;
    if(maxCablesPerSection&&tray?.widthMm&&tray?.depthMm){
      const fillPct=maxCablesPerSection*cableArea/(tray.widthMm*tray.depthMm)*100;
      const needWidth=maxCablesPerSection*cableArea/(rules.trayFillLimit*tray.depthMm);
      const requiredWidthMm=widths.find((width)=>width>=needWidth)??Math.ceil(needWidth/100)*100;
      design.trayFill={maxCables:maxCablesPerSection,fillPct:Math.round(fillPct*10)/10,limitPct:rules.trayFillLimit*100,requiredWidthMm,trayWidthMm:tray.widthMm};
      if(fillPct>rules.trayFillLimit*100)design.violations.push({severity:"error",item:"Cable tray",message:`the busiest tray section carries ${maxCablesPerSection} cables: ${Math.round(fillPct)}% of a ${tray.widthMm} x ${tray.depthMm} mm tray, above the ${rules.trayFillLimit*100}% limit. Use a tray at least ${requiredWidthMm} mm wide.`});
    }
    if(maxCablesPerSection>rules.bundleWarnCount)design.violations.push({severity:"warning",item:"Cable bundles",message:`up to ${maxCablesPerSection} cables share one tray section (planning threshold ${rules.bundleWarnCount}). Large PoE bundles heat up: check the cable's temperature derating (TIA TSB-184-A / the manufacturer) and tray fill.`});
    if(design.powerSeparationM>0)design.violations.push({severity:"warning",item:"Power and data",message:`${(Math.round(design.powerSeparationM*10)/10).toFixed(1)} m of data route runs within ${rules.powerSeparationM*1000} mm of power cabling. Move the route or add a divider or separate tray.`});
    const fireWalls=new Map();
    for(const [floorId,entry]of routingGrids)for(const wall of entry.input.walls||[])if(pathway.wallOverrides[wall.key]==="fire-stopped")fireWalls.set(wall.key,{...wall,floorId,cables:0});
    for(const run of design.runs||[])for(const crossing of run.crossingPoints||[])if(crossing.kind==="penetration")for(const wall of fireWalls.values())
      if(wall.floorId===crossing.floorId&&distanceToSegment(crossing.x,crossing.z,wall.a,wall.b)<=0.35)wall.cables++;
    design.fireStopKits=[...fireWalls.values()].reduce((sum,wall)=>sum+(wall.cables?Math.ceil(wall.cables/(catalogue.passive?.fireStop?.cablesPer||12)):0),0);
  }
  const cableM=(design.runs||[]).reduce((sum,run)=>sum+(run.permanentLinkM||0),0);
  const roundM=(n)=>Math.round(n*100)/100;
  const setLine=(partId,group,unit,qty,name,source,basis)=>{
    let line=design.boq.find((entry)=>entry.partId===partId&&entry.group===group);
    if(qty<=0){if(line)design.boq=design.boq.filter((entry)=>entry!==line);return;}
    if(!line){line={group,partId,name,unit,qty:0,basis:"",source:source||""};design.boq.push(line);}
    line.qty=unit==="m"?roundM(qty):Math.ceil(qty-1e-9);line.basis=basis;
  };
  const cable=catalogue.cables?.[rules.cablePartId]; const passive=catalogue.passive||{};
  if(cable){
    setLine(cable.id,"Cabling","m",cableM,`${cable.name} (metres)`,cable.source,`sum of ${design.runs.length} permanent links incl. drops, loops, risers and ${rules.slackFraction*100}% slack`);
    setLine(`${cable.id}-box`,"Cabling","nos",cableM/(cable.boxM||305),`${cable.name} (${cable.boxM||305} m box)`,cable.source,`${roundM(cableM)} m / ${cable.boxM||305} m per box, rounded up`);
  }
  if(passive.ties) setLine(passive.ties.id,"Consumables","nos",cableM/(passive.ties.coverM||1),passive.ties.name,passive.ties.source,`1 pack per ${passive.ties.coverM||1} m of cable`);
  if(canReconcileTray&&rules.useTray&&passive.tray) setLine(passive.tray.id,"Pathway","nos",newTrayM/(passive.tray.sectionM||1),passive.tray.name,passive.tray.source,`${roundM(newTrayM)} m of new tray / ${passive.tray.sectionM||1} m sections (a shared trunk is counted once)${existingTrayM?`; ${roundM(existingTrayM)} m runs on existing trays you drew and is not bought`:""}`);
  if(canReconcileTray&&passive.conduit)setLine(passive.conduit.id,"Pathway","nos",design.conduitM/(passive.conduit.sectionM||1),passive.conduit.name,passive.conduit.source,`${roundM(design.conduitM)} m of route in rooms without a usable ceiling void / ${passive.conduit.sectionM||1} m sections (shared conduit counted once)`);
  if(canReconcileTray&&passive.fireStop)setLine(passive.fireStop.id,"Pathway","nos",design.fireStopKits,passive.fireStop.name,passive.fireStop.source,"1 per fire-rated wall crossed through an approved sleeve, and per 12 cables through it");
}

async function applyRustUplinkSelection(design, input, routingGrids, rules, catalogue) {
  if (!routingGrids?.size || !catalogue.fibre || !design.network) return true;
  const racks = input.racks || []; const marked = racks.filter((rack) => rack.role === "mdf");
  const mdfs = marked.length ? marked : racks.slice(0, 1);
  if (!mdfs.length) return true;
  const activeIdfs = new Set((design.racks || []).filter((summary) => summary.switches > 0 && !mdfs.some((rack) => rack.id === summary.rackId))
    .map((summary) => summary.rackId));
  design.network.uplinks = (design.network.uplinks || []).filter((uplink) => activeIdfs.has(uplink.from));
  const groups = [];
  for (const idf of racks.filter((rack) => !mdfs.includes(rack))) {
    const summary = design.racks.find((entry) => entry.rackId === idf.id);
    if (!summary?.switches) continue;
    const candidates = [];
    for (const mdf of mdfs) {
      if (mdf.floorId === idf.floorId) {
        const route = routingGrids.get(idf.floorId)?.routes.get(`${idf.x},${idf.z}|${mdf.x},${mdf.z}`);
        if (route) candidates.push({ to_rack_id: mdf.id, riser_id: null, horizontal_m: route.horizontalM, vertical_m: 0 });
      } else for (const riser of input.risers || []) {
        if (riser.floorIds && !(riser.floorIds.includes(idf.floorId) && riser.floorIds.includes(mdf.floorId))) continue;
        const a = routingGrids.get(idf.floorId)?.routes.get(`${idf.x},${idf.z}|${riser.x},${riser.z}`);
        const b = routingGrids.get(mdf.floorId)?.routes.get(`${riser.x},${riser.z}|${mdf.x},${mdf.z}`);
        if (!a || !b) continue;
        const elevation = (floorId) => Number((input.plan.floors || []).find((floor) => floor.id === floorId)?.elevation) || 0;
        candidates.push({
          to_rack_id: mdf.id, riser_id: riser.id, horizontal_m: a.horizontalM + b.horizontalM,
          vertical_m: Math.abs(elevation(idf.floorId) - elevation(mdf.floorId)),
        });
      }
    }
    groups.push({ from_rack_id: idf.id, candidates });
  }
  try {
    const selected = await selectWifiUplinks({ groups });
    for (const choice of selected.choices || []) {
      let uplink = design.network.uplinks.find((entry) => entry.from === choice.from_rack_id);
      if (!choice.to_rack_id) {
        design.network.uplinks = design.network.uplinks.filter((entry) => entry.from !== choice.from_rack_id);
        if (!design.violations.some((v) => v.item === (racks.find((rack) => rack.id === choice.from_rack_id)?.name || choice.from_rack_id)
          && /no route for the fibre uplink/.test(v.message))) {
          const rack = racks.find((item) => item.id === choice.from_rack_id);
          design.violations.push({ severity: "error", item: rack?.name || rack?.id || choice.from_rack_id,
            message: "no permitted route for the fibre uplink to a main room" });
        }
        continue;
      }
      const fromRack = racks.find((rack) => rack.id === choice.from_rack_id);
      const toRack = racks.find((rack) => rack.id === choice.to_rack_id);
      const summary = design.racks.find((entry) => entry.rackId === choice.from_rack_id);
      const switchPart = catalogue.switches?.[summary?.switchPartId];
      if (!uplink) {
        uplink = { from: choice.from_rack_id, fromName: fromRack?.name || fromRack?.id,
          to: choice.to_rack_id, toName: toRack?.name || toRack?.id,
          riserId: choice.riser_id, lengthM: 0, strands: 0, links: 0, speedGbps: switchPart?.uplinkSpeedGbps || 10 };
        design.network.uplinks.push(uplink);
      }
      const lengths = await calculateWifiLinkLength({
        centreline_m: choice.horizontal_m + choice.vertical_m + 2 * rules.rackDropM,
        ap_loop_m: 0, rack_loop_m: 2 * rules.rackLoopM,
        slack_fraction: rules.slackFraction, patch_cord_m: 0, estimated: false,
      });
      uplink.to = choice.to_rack_id;
      uplink.toName = toRack?.name || toRack?.id;
      uplink.riserId = choice.riser_id;
      uplink.lengthM = Math.round(lengths.permanent_link_m * 100) / 100;
      uplink.links = (summary?.switches || 0) * rules.uplinksPerSwitch;
      const neededStrands = Math.ceil(uplink.links * 2 * (1 + rules.fibreSpareFraction));
      const standardStrands = [4, 6, 8, 12, 24, 48, 72, 96, 144];
      uplink.strands = standardStrands.find((count) => count >= neededStrands)
        ?? Math.ceil(neededStrands / 144) * 144;
      uplink.speedGbps = switchPart?.uplinkSpeedGbps || 10;
      design.violations = design.violations.filter((v) => !(v.item === uplink.fromName && /fibre uplink .* longer than/.test(v.message)));
      if (uplink.lengthM > catalogue.fibre.cable.maxLengthM)
        design.violations.push({ severity: "error", item: uplink.fromName, message: `fibre uplink ${uplink.lengthM} m is longer than ${catalogue.fibre.cable.maxLengthM} m, the limit for ${catalogue.fibre.cable.name}` });
    }
    const fibre = catalogue.fibre;
    if (fibre) {
      const strandsAt = new Map();
      const byStrands = new Map();
      for (const uplink of design.network.uplinks) {
        strandsAt.set(uplink.from, (strandsAt.get(uplink.from) || 0) + uplink.strands);
        strandsAt.set(uplink.to, (strandsAt.get(uplink.to) || 0) + uplink.strands);
        const group = byStrands.get(uplink.strands) || byStrands.set(uplink.strands, { metres: 0, links: 0 }).get(uplink.strands);
        group.metres += uplink.lengthM;
        group.links += uplink.links;
      }
      for (const networkRack of design.network.racks || []) {
        const summary = design.racks.find((entry) => entry.rackId === networkRack.rackId);
        networkRack.fibreStrands = strandsAt.get(networkRack.rackId) || 0;
        networkRack.fibrePanels = Math.ceil(networkRack.fibreStrands / fibre.panel.strands);
        networkRack.managers = Math.ceil(((summary?.switches || 0) + (summary?.patchPanels || 0) + networkRack.fibrePanels) / 2);
      }
      const setLine = (partId, group, unit, qty, name, source, basis) => {
        let line = design.boq.find((entry) => entry.partId === partId && entry.group === group);
        if (qty <= 0) {
          if (line) design.boq = design.boq.filter((entry) => entry !== line);
          return;
        }
        if (!line) {
          line = { group, partId, name, unit, qty: 0, basis: "", source: source || "" };
          const backboneCable = group === "Backbone" && partId.startsWith(`${fibre.cable.id}-`);
          const firstBackboneAccessory = backboneCable
            ? design.boq.findIndex((entry) => entry.group === "Backbone" && entry.partId !== partId)
            : -1;
          if (firstBackboneAccessory >= 0) design.boq.splice(firstBackboneAccessory, 0, line);
          else design.boq.push(line);
        }
        line.qty = unit === "m" ? Math.round(qty * 100) / 100 : Math.ceil(qty - 1e-9);
        line.basis = basis;
      };
      const cableLines = new Map();
      for (const [strands, group] of byStrands) cableLines.set(`${fibre.cable.id}-${strands}`, group);
      for (const line of [...design.boq]) if (line.group === "Backbone" && line.partId.startsWith(`${fibre.cable.id}-`)
        && !cableLines.has(line.partId)) design.boq = design.boq.filter((entry) => entry !== line);
      for (const [strands, group] of byStrands) setLine(`${fibre.cable.id}-${strands}`, "Backbone", "m", group.metres,
        `${fibre.cable.name}, ${strands}-strand (metres)`, fibre.cable.source,
        `fibre uplinks from the floor rooms to the main room, including drops, loops and ${rules.slackFraction * 100}% slack`);
      const totalLinks = [...byStrands.values()].reduce((sum, group) => sum + group.links, 0);
      setLine(fibre.sfp.id, "Backbone", "nos", totalLinks * 2, fibre.sfp.name, fibre.sfp.source,
        "2 per fibre uplink (one at each end); the main room's aggregation ports are not sized");
      setLine(fibre.cord.id, "Backbone", "nos", totalLinks * 2, fibre.cord.name, fibre.cord.source, "2 per fibre uplink");
      const panels = (design.network.racks || []).reduce((sum, rack) => sum + rack.fibrePanels, 0);
      const managers = (design.network.racks || []).reduce((sum, rack) => sum + rack.managers, 0);
      setLine(fibre.panel.id, "Rack", "nos", panels, fibre.panel.name, fibre.panel.source,
        `${fibre.panel.strands} strands per panel, for the strands that end in each room`);
      setLine(fibre.manager.id, "Rack", "nos", managers, fibre.manager.name, fibre.manager.source,
        "1 per 2 devices in a rack");
    }
    return true;
  } catch { return false; }
}

// The design worker and direct fallback share one Rust-backed final route pass.
// Keep the design result shape stable for CablingPanel and all report consumers.
export async function applyRustRouteMetrics(design, input = {}, routingGrids = null) {
  const rules = { ...DEFAULT_WIFI_RULES, ...(input.rules || {}) };
  const catalogue = input.catalogue || DEFAULT_WIFI_CATALOGUE;
  const edits = input.pathway?.routeEdits || {};
  let rustEngineeringFailed = false;
  const sharedApplied = await applyRustSharedTrunks(design, input, routingGrids, rules);
  await Promise.all((design.runs || []).map(async (run) => {
    const points = run.route3d?.points;
    if (!Array.isArray(points) || points.length < 2) return;
    try {
      const metrics = await calculateWifiRouteMetrics(points);
      const edit = edits[run.apId] || {};
      const lengths = await calculateWifiLinkLength({
        centreline_m: metrics.centreline_m,
        ap_loop_m: rules.apLoopM,
        rack_loop_m: rules.rackLoopM,
        slack_fraction: rules.slackFraction,
        patch_cord_m: rules.patchCordM,
        estimated: run.route3d.estimated,
        extra_m: edit.extraM,
        installed_length_m: edit.installedLengthM,
      });
      // to the centimetre, as the JavaScript engine gives them (no 88.15800000000004 m in tables and labels)
      const cm = (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : v);
      run.route3d.centrelineM = cm(metrics.centreline_m);
      run.route3d.horizontalM = cm(metrics.horizontal_m);
      run.route3d.bends = metrics.bends;
      run.bends = metrics.bends;
      run.permanentLinkM = cm(lengths.permanent_link_m);
      run.channelM = cm(lengths.channel_m);
      run.slackM = cm(lengths.slack_m);
      run.lengthBasis = lengths.basis;
      run.extraM = cm(lengths.extra_m);
      run.verticalM = cm(run.route3d.apDropM + run.route3d.rackDropM + run.route3d.riserM + lengths.fixed_m + lengths.extra_m);
      run.check = "ok";
      design.violations = design.violations.filter((v) => !(v.item === run.apName && /permanent link|channel|installed length|^PoE over /.test(v.message)));
      if (lengths.basis === "installed" && Math.abs(lengths.calculated_m - lengths.permanent_link_m) > Math.max(1, 0.1 * lengths.permanent_link_m)) {
        design.violations.push({ severity: "warning", item: run.apName, message: `the installed length ${lengths.permanent_link_m.toFixed(1)} m differs from the routed length ${lengths.calculated_m.toFixed(1)} m by more than 10 %: check the route or the measurement` });
      }
      if (lengths.permanent_link_m > rules.maxPermanentLinkM) {
        run.check = "too long";
        design.violations.push({ severity: "error", item: run.apName, message: `permanent link ${lengths.permanent_link_m.toFixed(1)} m is above the ${rules.maxPermanentLinkM} m limit` });
      } else if (lengths.channel_m > rules.maxChannelM) {
        run.check = "too long";
        design.violations.push({ severity: "error", item: run.apName, message: `channel ${lengths.channel_m.toFixed(1)} m is above the ${rules.maxChannelM} m limit` });
      } else if (lengths.permanent_link_m > rules.maxPermanentLinkM * rules.nearLimitFraction) {
        run.check = "near limit";
        design.violations.push({ severity: "warning", item: run.apName, message: `permanent link ${lengths.permanent_link_m.toFixed(1)} m is close to the ${rules.maxPermanentLinkM} m limit` });
      }
      const cable = catalogue.cables?.[rules.cablePartId];
      if (Number.isFinite(cable?.insertionLossDbPer100m100MHz)) run.insertionLossDb = Math.round(cable.insertionLossDbPer100m100MHz * lengths.channel_m / 10) / 10;
      const ap = (input.plan?.sources || []).find((source) => source.id === run.apId);
      const apPart = catalogue.accessPoints?.[ap?.apPartId || rules.apPartId];
      const poeType = POE_TYPES[apPart?.poeType];
      if (poeType && Number.isFinite(cable?.dcResistanceOhmPer100m)) {
        const actualDraw = Number(ap?.drawW ?? apPart.typicalDrawW);
        const pdPowerW = rules.poeAllocation === "actual" && Number.isFinite(actualDraw) ? actualDraw : poeType.pdPowerW;
        const electrical = await evaluateWifiEthernet({
          channel_m: lengths.channel_m,
          resistance_per_100m: cable.dcResistanceOhmPer100m,
          pairs: poeType.pairs,
          temp_c: rules.cableTempC,
          pd_power_w: pdPowerW,
          pse_voltage_v: poeType.pseVoltageV,
          pd_min_voltage_v: poeType.pdMinVoltageV,
          pse_power_w: poeType.psePowerW,
        });
        run.pdVoltageV = electrical.pd_voltage_v == null ? null : Math.round(electrical.pd_voltage_v * 10) / 10;
        run.poeCableLossW = electrical.cable_loss_w == null ? null : Math.round(electrical.cable_loss_w * 100) / 100;
        if (!electrical.ok && !design.violations.some((v) => v.item === run.apName && v.message.startsWith("PoE over "))) {
          design.violations.push({ severity: "error", item: run.apName, message: `PoE over ${lengths.channel_m.toFixed(1)} m: ${electrical.reason}` });
          if (run.check === "ok" || run.check === "near limit") run.check = "PoE";
        }
      }
    } catch { rustEngineeringFailed = true; }
  }));
  // Rust repeats the switch bin packing for the AP assignments selected by the
  // design. Rack assignment remains a separate stage in the current migration.
  for (const summary of design.racks || []) {
    const runs = (design.runs || []).filter((run) => run.rackId === summary.rackId);
    const items = runs.map((run) => {
      const ap = (input.plan?.sources || []).find((source) => source.id === run.apId);
      const apPart = catalogue.accessPoints?.[ap?.apPartId || rules.apPartId];
      const actual = Number(ap?.drawW ?? apPart?.typicalDrawW);
      return { watts: rules.poeAllocation === "actual" && Number.isFinite(actual) ? actual : (apPart?.portPowerW || run.portPowerW), port_power_w: apPart?.portPowerW || run.portPowerW };
    });
    try {
      let part = catalogue.switches?.[summary.switchPartId]; let packed;
      if (rules.switchPartId === "auto") {
        const selected = await chooseWifiSwitch({
          items, switches: Object.values(catalogue.switches).map((model) => ({
            id: model.id, poe_ports: model.poePorts, poe_budget_w: model.poeBudgetW,
            poe_budget_redundant_w: model.poeBudgetRedundantW, max_port_power_w: model.maxPortPowerW,
          })),
          poe_margin: rules.poeMargin || 0, n_plus_one: rules.psuRedundancy === "N+1",
        });
        if (selected.switch_part_id) {
          part = catalogue.switches[selected.switch_part_id];
          summary.switchPartId = part.id; summary.switchName = part.name;
          summary.switches = selected.bins.length; summary.usableBudgetW = Math.round(selected.usable_budget_w * 10) / 10;
          packed = { feasible: true, switches: selected.bins, allocated_w: selected.bins.reduce((sum, bin) => sum + bin.watts, 0) };
        } else {
          summary.switches = 0;
          design.violations.push({ severity: "error", item: summary.name || summary.rackId,
            message: "no switch model can supply the AP port power and PoE load" });
          continue;
        }
      }
      if (!part) continue;
      packed ||= await packWifiSwitchLoads({
        items, poe_ports: part.poePorts, poe_budget_w: part.poeBudgetW,
        poe_budget_redundant_w: part.poeBudgetRedundantW,
        poe_margin: rules.poeMargin || 0, n_plus_one: rules.psuRedundancy === "N+1",
        max_port_power_w: part.maxPortPowerW,
      });
      design.violations = design.violations.filter((v) => !(v.severity === "error"
        && runs.some((run) => run.apName === v.item) && /needs .* per port/.test(v.message)));
      summary.switches = packed.switches.length;
      summary.poeAllocatedW = Math.round(packed.allocated_w * 10) / 10;
      if (!packed.feasible) design.violations.push({ severity: "error", item: summary.name || summary.rackId,
        message: packed.reason || "the AP loads do not fit this switch's ports and PoE budget" });
    } catch { rustEngineeringFailed = true; }
  }
  if (!await applyRustUplinkSelection(design,input,routingGrids,rules,catalogue)) rustEngineeringFailed = true;
  const switchIds = new Set(Object.keys(catalogue.switches || {}));
  {
    const switchTotals = new Map();
    for (const summary of design.racks || []) if (summary.switches > 0) {
      const total = switchTotals.get(summary.switchPartId) || 0;
      switchTotals.set(summary.switchPartId, total + summary.switches);
    }
    const existing = new Map((design.boq || []).filter((line) => line.group === "Active equipment" && switchIds.has(line.partId)).map((line) => [line.partId, line]));
    design.boq = (design.boq || []).filter((line) => !(line.group === "Active equipment" && switchIds.has(line.partId) && !switchTotals.has(line.partId)));
    for (const [partId, qty] of switchTotals) {
      const part = catalogue.switches[partId];
      const line = existing.get(partId) || { group: "Active equipment", partId, name: part.name, unit: "nos", qty: 0, basis: "", source: part.source };
      line.qty = qty;
      line.basis = `${part.poePorts} ports and ${Math.round((design.racks.find((r) => r.switchPartId === partId)?.usableBudgetW || 0))} W usable PoE per switch (${rules.poeAllocation} allocation${rules.poeMargin ? `, ${Math.round(rules.poeMargin * 100)}% margin` : ""}${rules.psuRedundancy === "N+1" ? ", N+1 power supply" : ""})`;
      if (!existing.has(partId)) design.boq.push(line);
    }
  }
  for (const networkRack of design.network?.racks || []) {
    const sourceRack = (input.racks || []).find((rack) => rack.id === networkRack.rackId);
    const summary = (design.racks || []).find((rack) => rack.rackId === networkRack.rackId);
    const part = catalogue.switches?.[summary?.switchPartId]
      || catalogue.switches?.[rules.switchPartId]
      || Object.values(catalogue.switches || {})[0];
    if (!sourceRack || !part) continue;
    const items = (design.runs || []).filter((run) => run.rackId === networkRack.rackId);
    const accessGbps = items.reduce((sum, run) => {
      const ap = (input.plan?.sources || []).find((source) => source.id === run.apId);
      const apPart = catalogue.accessPoints?.[ap?.apPartId || rules.apPartId];
      return sum + (apPart?.portSpeedGbps || 1);
    }, 0);
    try {
      const result = await checkWifiRack({
        rack_units: sourceRack.rackUnits, rack_spare_fraction: rules.rackSpareFraction,
        switches: summary?.switches || 0, switch_units: part.rackUnits || 1,
        patch_panels: summary?.patchPanels || 0, fibre_panels: networkRack.fibrePanels,
        managers: networkRack.managers, switch_base_w: part.baseWatts || 0,
        poe_allocated_w: summary?.poeAllocatedW || 0, room_power_w: sourceRack.powerW,
        room_cooling_w: sourceRack.coolingW, access_gbps: accessGbps,
        uplinks_per_switch: rules.uplinksPerSwitch,
        uplink_gbps: part.uplinkSpeedGbps || 10,
        max_oversubscription: rules.maxOversubscription,
      });
      Object.assign(networkRack, {
        unitsUsed: result.units_used, unitsTotal: result.units_total,
        unitsUsable: result.units_usable, powerW: result.power_w,
        heatW: result.heat_w, heatBtuHr: result.heat_btu_hr,
        oversubscription: result.oversubscription == null ? null : {
          accessGbps, uplinkGbps: summary.switches * rules.uplinksPerSwitch * (part.uplinkSpeedGbps || 10),
          ratio: Math.round(result.oversubscription * 100) / 100,
        },
      });
      design.violations = design.violations.filter((v) => !(v.item === networkRack.name && /needs .* U|draws up to|gives off .* heat/.test(v.message)));
      design.violations.push(...result.issues.map((message) => ({ severity: "error", item: networkRack.name, message })));
      design.violations.push(...result.warnings.map((message) => ({ severity: "warning", item: networkRack.name, message })));
    } catch { rustEngineeringFailed = true; }
  }
  reconcileTrayAndCableBoq(design,input,routingGrids,rules,catalogue);
  design.approval=approvalSummary({runs:design.runs||[],racks:input.racks||[],pathway:input.pathway||{}});
  design.status=STATUS_TEXT[design.approval.level];
  Object.defineProperty(design, "__rustSharedApplied", { value: sharedApplied, configurable: true });
  Object.defineProperty(design, "__rustEngineeringFailed", { value: rustEngineeringFailed, configurable: true });
  return design;
}
