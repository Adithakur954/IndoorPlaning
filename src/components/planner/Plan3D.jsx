import { floorWallSolids, ownerOfFace } from "../../utils/wallSolids.js";
import { curvedWallRuns } from "../../utils/wallCurves.js";
import { snapPoint, snapSettings, snapTargets } from "../../utils/cadSnap.js";
import { floorDrawOffset, floorStack } from "../../utils/buildingCoords.js";
import { isValidAlignment } from "../../utils/geographicAlignment.js";
import { cableRoute3D, DEFAULT_ROUTE_HEIGHT_M, dasCatalogue } from "../../infra/cellular/das.js";
import { physicalShafts, shaftEntries } from "../../infra/cellular/physicalShafts.js";
import { wifiApLabels } from "../../utils/wifiApNames.js";
import { wifiFloorCableTransitions, wifiRiserCableCount, wifiRiserServedFloors } from "../../infra/wifi/floorPlanOverlay.js";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import {
  Html,
  Line,
  OrbitControls,
  Grid,
  TransformControls,
} from "@react-three/drei";
import * as THREE from "three";
import {
  pointsOf,
  bbox,
  boundaryAreas,
  edgeMeasures,
  formatMetres,
} from "../../utils/geometry.js";
import { buildWalls } from "../../utils/wallGraph.js";
import { materialColors } from "../../config/materialColors.js";
import { Heatmap3D } from "./SmoothHeatmap.jsx";
import CellularCoverageVolume from "./CellularCoverageVolume.jsx";
import { CameraRig, NavControls, navKeyHandler } from "./Nav3D.jsx";
import {
  getFloorLogs,
  getLogGridCells,
  getMetricColor,
  getMetricRanges,
} from "../../utils/logOverlay.js";

function curveMeshes(plan, floorId) {
  const hosted = new Set([...plan.doors, ...plan.windows].filter((opening) => opening.wallId).map((opening) => opening.wallId));
  return curvedWallRuns(plan, floorId, hosted).map((run) => {
    const shape = new THREE.Shape();
    const { centre, angle, sweep, radius, thickness, height } = run;
    const end = angle + sweep;
    const outer = radius + thickness / 2, inner = radius - thickness / 2;
    shape.absarc(centre.x, centre.z, outer, angle, end, sweep < 0);
    shape.absarc(centre.x, centre.z, inner, end, angle, sweep > 0);
    shape.closePath();
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: height, bevelEnabled: false, curveSegments: 64 });
    geometry.rotateX(Math.PI / 2);
    geometry.translate(0, height, 0);
    return { ...run, geometry };
  });
}

// All walls of a floor from the shared wall model: walls between rooms (or a
// room and the building shell) once each, plus loose walls, at their real
// thickness with joined corners (wallSolids.js), cut around their doors and
// windows. One mesh per material; the selected wall is drawn again on top.
// Floors of the rooms found from walls, batched into one mesh (one draw call
// however many rooms; a face traces back to its room for clicks). These rooms
// never overlap (they are faces of the wall graph; a shaft is a hole), so they
// need no drawing layers. The selected room is drawn by ShapeRoom instead.
const BATCH_LABEL_LIMIT = 150; // more names than this as HTML labels slows the view
function RoomFloorsBatch({ rooms, tool, onSelect, onPlace, showRoomNames }) {
  const batch = useMemo(() => {
    const parts = [];
    const ranges = [];
    let tris = 0;
    for (const room of rooms) {
      const pts = pointsOf(room);
      if (pts.length < 3) continue;
      const twice = (ring) => ring.reduce((t, p, i) => t + p.x * ring[(i + 1) % ring.length].z - ring[(i + 1) % ring.length].x * p.z, 0);
      const outer = twice(pts) < 0 ? [...pts].reverse() : pts;
      const shape = new THREE.Shape(outer.map((p) => new THREE.Vector2(p.x, p.z)));
      for (const ring of room.holes || []) {
        if (ring.length < 3) continue;
        const h = twice(ring) > 0 ? [...ring].reverse() : ring;
        shape.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p.x, p.z))));
      }
      const g = new THREE.ExtrudeGeometry(shape, { depth: 0.08, bevelEnabled: false });
      g.rotateX(Math.PI / 2);
      const geo = g.index ? g.toNonIndexed() : g;
      if (geo !== g) g.dispose();
      const n = geo.attributes.position.count / 3;
      ranges.push({ start: tris, end: tris + n, owner: { type: "room", id: room.id } });
      tris += n;
      parts.push(geo);
    }
    if (!parts.length) return null;
    const positions = new Float32Array(tris * 9);
    const normals = new Float32Array(tris * 9);
    let o = 0;
    for (const g of parts) {
      positions.set(g.attributes.position.array, o);
      normals.set(g.attributes.normal.array, o);
      o += g.attributes.position.array.length;
      g.dispose();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    geometry.computeBoundingSphere();
    return { geometry, group: { ranges } };
  }, [rooms]);
  useEffect(() => () => batch?.geometry.dispose(), [batch]);
  if (!batch) return null;
  const labels = showRoomNames && rooms.length <= BATCH_LABEL_LIMIT;
  return (
    <group>
      <mesh
        geometry={batch.geometry}
        renderOrder={1}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (tool !== "select") {
            if (!["wall", "polygon", "boundary"].includes(tool)) onPlace(tool, { x: e.point.x, z: e.point.z });
            return;
          }
          const hit = ownerOfFace(batch.group, e.faceIndex);
          if (hit) onSelect({ type: "room", id: hit.owner.id });
        }}
      >
        <meshStandardMaterial color="#afdcd1" side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={12} polygonOffsetUnits={42} />
      </mesh>
      {labels &&
        rooms.map((r) => {
          const pts = pointsOf(r);
          const cx = pts.reduce((t, p) => t + p.x, 0) / pts.length,
            cz = pts.reduce((t, p) => t + p.z, 0) / pts.length;
          return (
            <Html
              key={`n-${r.id}`}
              position={[cx, (Number(r.height) || 3) + 0.3, cz]}
              center
              style={{ whiteSpace: "nowrap", fontSize: 11, color: "#183e3a", pointerEvents: "none" }}
            >
              {r.name}
            </Html>
          );
        })}
    </group>
  );
}

// The other floors of the building, drawn for context above / below the floor
// being edited (which stays at y = 0): their walls (same solids as the edited
// floor) and room floors, see-through and not clickable.
function OtherFloors({ plan, floorId, mode }) {
  const floors = useMemo(
    () => floorStack(plan).filter((f) => f.id !== floorId),
    [plan.floors, plan.rooms, plan.interiorWalls, plan.boundaries, floorId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const parts = useMemo(() => {
    const out = [];
    for (const f of floors) {
      const y = floorDrawOffset(plan, f.id, floorId, mode);
      const curves = curveMeshes(plan, f.id);
      const omitLoose = new Set(curves.flatMap((run) => run.ids));
      const solids = floorWallSolids(plan, f.id, { merged: buildWalls(plan, f.id), minThickness: 0.01, omitLoose });
      const positions = new Float32Array(solids.reduce((n, g) => n + g.positions.length, 0));
      let o = 0;
      for (const g of solids) {
        positions.set(g.positions, o);
        o += g.positions.length;
      }
      const walls = new THREE.BufferGeometry();
      walls.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      walls.computeVertexNormals();
      const slabs = plan.rooms
        .filter((r) => r.floorId === f.id)
        .map((r) => {
          const pts = pointsOf(r);
          if (pts.length < 3) return null;
          const shape = new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, -p.z)));
          for (const ring of r.holes || [])
            if (ring.length >= 3) shape.holes.push(new THREE.Path(ring.map((p) => new THREE.Vector2(p.x, -p.z))));
          const g = new THREE.ShapeGeometry(shape);
          g.rotateX(-Math.PI / 2);
          return g;
        })
        .filter(Boolean);
      out.push({ id: f.id, name: f.name, y, walls, slabs, curves });
    }
    return out;
  }, [floors, mode, plan.rooms, plan.interiorWalls, plan.doors, plan.windows, plan.boundaries, plan.wallTypes, plan.wallThickness, plan.materialOverrides, floorId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(
    () => () =>
      parts.forEach((p) => {
        p.walls.dispose();
        p.slabs.forEach((g) => g.dispose());
        p.curves.forEach((curve) => curve.geometry.dispose());
      }),
    [parts],
  );
  const none = () => null;
  return (
    <group>
      {parts.map((p) => (
        <group key={p.id} position={[0, p.y, 0]}>
          <mesh geometry={p.walls} raycast={none}>
            <meshStandardMaterial color="#9fb3b0" transparent opacity={0.35} depthWrite={false} />
          </mesh>
          {p.curves.map((curve) => (
            <mesh key={curve.ids[0]} geometry={curve.geometry} raycast={none}>
              <meshStandardMaterial color="#9fb3b0" transparent opacity={0.35} depthWrite={false} />
            </mesh>
          ))}
          {p.slabs.map((g, i) => (
            <mesh key={i} geometry={g} raycast={none}>
              <meshStandardMaterial color="#cfe3de" transparent opacity={0.3} side={THREE.DoubleSide} depthWrite={false} />
            </mesh>
          ))}
        </group>
      ))}
    </group>
  );
}

const hasMountHeight = (s) => s?.heightM != null && Number.isFinite(Number(s.heightM)) && Number(s.heightM) >= 0;
const mountHeight = (s) => hasMountHeight(s) ? Number(s.heightM) : DEFAULT_ROUTE_HEIGHT_M;

// DAS parts (sources, splitters, couplers, combiners, risers) and the cables
// between parts and antennas. Cable geometry and length use the same 3D route
// (das.js cableRoute3D / cableLengthM), including endpoint mounting heights
// and floor elevations. Inferred route heights are shown as dashed estimates.
function WifiApMarker({ name, scale, proposed = false }) {
  return (
    <Html center style={{ pointerEvents: "none", whiteSpace: "nowrap", fontSize: 12 * scale }}>
      <div className={proposed ? "wifi-ap-marker proposed" : "wifi-ap-marker"}>
        <i aria-hidden="true" />
        {name && <span>{name}</span>}
      </div>
    </Html>
  );
}

function WifiRiserShafts({ plan, floorId, mode, risers = [], cables, visible, selected, onSelect, tool, labelScale = 1 }) {
  if (!visible) return null;
  const floorNames = new Map((plan.floors || []).map((floor) => [floor.id, floor.name || floor.id]));
  const shafts = (risers || []).flatMap((riser) => {
    const served = wifiRiserServedFloors(riser, floorStack(plan));
    const levels = served.map((floor) => ({ floor, y: floorDrawOffset(plan, floor.id, floorId, mode) }))
      .filter((item) => item.y != null).sort((a, b) => a.y - b.y);
    if (!levels.length) return [];
    const bottom = levels[0].y + 0.08;
    const top = Math.max(bottom + 2.6, levels.at(-1).y + 0.35);
    return [{ riser, bottom, top, name: riser.name || "Wi-Fi riser", count: wifiRiserCableCount(riser, cables) }];
  });
  const transitions = new Map();
  for (const run of cables?.runs || []) {
    for (const item of wifiFloorCableTransitions(run, plan.floors)) {
      if (!risers.some((riser) => riser.id === item.riserId)) continue;
      const key = `${item.riserId}:${item.floorId}:${item.label}`;
      if (!transitions.has(key)) transitions.set(key, item);
    }
  }
  return (
    <group>
      {shafts.map(({ riser, bottom, top, name, count }) => {
        const active = selected?.type === "wifiRiser" && selected.id === riser.id;
        const height = top - bottom;
        return (
          <group key={`wifi-riser-3d-${riser.id}`}>
            <mesh position={[+riser.x, bottom + height / 2, +riser.z]}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.stopPropagation();
                if (tool === "select") onSelect?.({ type: "wifiRiser", id: riser.id });
              }}>
              <cylinderGeometry args={[0.18, 0.18, height, 8]} />
              <meshStandardMaterial color={active ? "#ea580c" : "#0f766e"} transparent opacity={0.34} wireframe />
              <Html position={[0, height / 2 + 0.18, 0]} center style={{ whiteSpace: "nowrap", fontSize: 11 * labelScale, color: active ? "#9a3412" : "#115e59", pointerEvents: "none", textShadow: "0 1px white" }}>
                {name}
              </Html>
              <Html position={[0, height / 2 - 0.08, 0]} center style={{ whiteSpace: "nowrap", fontSize: 9 * labelScale, color: "#334155", pointerEvents: "none", textShadow: "0 1px white" }}>
                {count} cables
              </Html>
            </mesh>
          </group>
        );
      })}
      {[...transitions.values()].map((item) => {
        const y = floorDrawOffset(plan, item.floorId, floorId, mode);
        if (y == null) return null;
        return <Html key={`${item.riserId}:${item.floorId}:${item.label}`} position={[item.x + 0.45, y + 2.8, item.z]} center style={{ whiteSpace: "nowrap", fontSize: 10 * labelScale, color: "#334155", pointerEvents: "none", textShadow: "0 1px white" }}>{item.label}</Html>;
      })}
    </group>
  );
}

function equipmentLabel(plan, source, mode) {
  if (mode === "off") return "";
  const id = source.name || source.id;
  if (mode === "id") return id;
  const catalogue = dasCatalogue(plan);
  const part = source.kind === "cellular" ? catalogue.antennas?.[source.antennaModelId]
    : source.dasType === "splitter" ? catalogue.splitters?.[source.partId]
      : source.dasType === "coupler" ? catalogue.couplers?.[source.partId]
        : source.dasType === "combiner" ? catalogue.inline?.[source.partId] : null;
  const detail = mode === "model" ? (part?.name || source.model || source.partId || (source.kind === "wifi" ? "Wi-Fi access point" : null))
    : source.kind === "cellular" ? (part?.name || (source.antennaModelId ? "Antenna" : null))
      : source.dasType === "splitter" && part?.ways ? `${part.ways}-way splitter`
        : source.dasType === "coupler" && Number.isFinite(part?.couplingDb) ? `${part.couplingDb} dB coupler`
          : source.dasType === "combiner" && part ? `Combiner ${part.inputs}×${part.outputs}`
      : source.kind === "wifi" ? "Wi-Fi access point"
        : source.dasType === "source" ? `BTS${source.sectorId ? ` | ${source.sectorId}` : ""}` : source.dasType || "RF equipment";
  return [id, detail].filter(Boolean).join(" | ");
}

function Das3D({ plan, floorId, mode, selected, onSelect, onPlace, snapAt, tool, showNames, labelMode, labelScale = 1, dasPorts, cablePick, cableStartPort }) {
  const parts = plan.sources.filter((s) => s.floorId === floorId && s.kind === "das");
  const heightOf = mountHeight;
  const offset = (fid) => (fid === floorId ? 0 : mode === "floor" ? null : floorDrawOffset(plan, fid, floorId, mode));
  const selectedCable = selected?.type === "dascable" ? plan.cellular?.cables?.find((c) => c.id === selected.id) : null;
  const cables = (plan.cellular?.cables || [])
    .map((c) => {
      const route = cableRoute3D(plan, c);
      if (route.points.length < 2 || !route.points.some((p) => offset(p.floorId) != null)) return null;
      const pts = route.points
        .filter((p) => offset(p.floorId) != null)
        .map((p) => [p.x, offset(p.floorId) + p.heightAboveFloorM, p.z]);
      const active = selectedCable && (selectedCable.id === c.id || selectedCable.continuousFeederId &&
        selectedCable.continuousFeederId === c.continuousFeederId);
      return pts.length > 1 ? { id: c.id, pts, estimated: route.estimated, active } : null;
    })
    .filter(Boolean);
  const colour = { source: "#0f766e", splitter: "#7c3aed", coupler: "#2563eb", combiner: "#b45309", riser: "#475569" };
  // equipment on the other floors shown (context only, not clickable)
  const others =
    mode === "floor"
      ? []
      : plan.sources.filter(
          (s) => s.floorId !== floorId && (s.kind === "das" || s.kind === "cellular" || s.kind === "wifi"),
        );
  const none = () => null;
  return (
    <group>
      {mode !== "floor" && physicalShafts(plan).map((shaft) => {
        const entries = shaftEntries(plan, shaft.id);
        const pts = entries.map((item) => [item.x, offset(item.floorId) + heightOf(item), item.z]);
        return pts.length > 1 && <Line key={shaft.id} points={pts}
          color="#64748b" transparent opacity={0.35} lineWidth={5}
          dashed={shaft.status !== "verified" || entries.some((item) => item.positionStatus !== "verified")}
          dashSize={0.5} gapSize={0.2} raycast={none} />;
      })}
      {others.map((s) => (
        <mesh
          key={`o-${s.id}`}
          raycast={none}
          position={[+s.x, floorDrawOffset(plan, s.floorId, floorId, mode) + heightOf(s), +s.z]}
        >
          {s.kind === "das" ? <boxGeometry args={[0.35, 0.2, 0.25]} /> : <sphereGeometry args={[0.2, 12, 10]} />}
          <meshStandardMaterial
            color={s.kind === "das" ? colour[s.dasType] || "#475569" : s.kind === "wifi" ? "#7c3aed" : "#0891b2"}
            transparent
            opacity={0.6}
          />
        </mesh>
      ))}
      {parts.map((s) => (
        <group key={s.id} position={[+s.x, heightOf(s), +s.z]}>
          <mesh
            onPointerDown={(e) => {
              e.stopPropagation();
              if (tool === "dascable") onPlace("dascable", { id: s.id });
              else if (tool !== "select") {
                if (!["wall", "polygon", "boundary"].includes(tool))
                  onPlace(tool, snapAt(e.point.x, e.point.z, e, "equipment"));
              }
              else onSelect({ type: "source", id: s.id });
            }}
          >
            <boxGeometry args={s.dasType === "riser" ? [0.3, heightOf(s) * 2, 0.3] : [0.35, 0.2, 0.25]} />
            <meshStandardMaterial color={colour[s.dasType] || "#475569"} />
          </mesh>
          {tool === "dascable" && (dasPorts?.[s.id]?.input || (dasPorts?.[s.id]?.ports || []).length > 0) && (() => {
            const ports = dasPorts[s.id];
            const pick = (port, dir, used, x, z) => (
              <mesh key={port} position={[x, 0, z]} onPointerDown={(e) => {
                e.stopPropagation();
                if (!used) onPlace("dasport", { id: s.id, port, dir });
              }}>
                <sphereGeometry args={[cablePick === s.id ? 0.11 : 0.075, 12, 8]} />
                <meshBasicMaterial color={used ? "#9ca3af" : cableStartPort?.id === s.id && cableStartPort?.port === port ? "#16a34a" : "#f97316"} />
              </mesh>
            );
            return <group>
              {ports.inputs?.length > 1 ? ports.inputs.map((port, i) =>
                pick(port.id, "in", port.used, -0.28, (i - (ports.inputs.length - 1) / 2) * 0.16))
                : ports.input && pick(ports.input.id, "in", ports.input.used, -0.28, 0)}
              {(ports.ports || []).map((p, i) => pick(p.id, "out", Boolean(p.cableId), 0.28, (i - ((ports.ports.length - 1) / 2)) * 0.16))}
            </group>;
          })()}
          {showNames && labelMode !== "off" && (
            <Html position={[0, (s.dasType === "riser" ? heightOf(s) : 0.1) + 0.18, 0]} center style={{ whiteSpace: "nowrap", fontSize: 10 * labelScale, color: "#183e3a", pointerEvents: "none" }}>
              {equipmentLabel(plan, s, labelMode)}{s.dasType === "riser" && dasPorts?.[s.id]?.total > 1 ? ` · ${dasPorts[s.id].total} ch` : ""}
              {hasMountHeight(s) ? "" : " · height estimated"}
            </Html>
          )}
        </group>
      ))}
      {cables.map((c) => (
        <Line key={c.id} points={c.pts} color={c.active ? "#ea580c" : "#7c3aed"} lineWidth={c.active ? 4 : 2}
          dashed={c.estimated} dashSize={0.3} gapSize={0.15}
          onPointerDown={tool === "select" ? (event) => { event.stopPropagation(); onSelect({ type: "dascable", id: c.id }); } : undefined} />
      ))}
    </group>
  );
}

// Pointer drags on the floor plane (y = 0) for 3D editing: reports snapped
// deltas, like the 2D editor, and the end of the drag (topology commit).
function useGroundDrag(snapAt, onDelta, onEnd) {
  const { raycaster, camera, gl } = useThree();
  const drag = useRef(null);
  const hitAt = (e) => {
    const hit = new THREE.Vector3();
    raycaster.setFromCamera(e.pointer, camera);
    return raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit) ? hit : null;
  };
  return {
    start(e) {
      const hit = hitAt(e) || e.point;
      drag.current = { last: snapAt(hit.x, hit.z, e), moved: false };
      gl.domElement.style.cursor = "grabbing";
      e.target.setPointerCapture(e.pointerId);
    },
    move(e) {
      if (!drag.current) return;
      const hit = hitAt(e);
      if (!hit) return;
      const p = snapAt(hit.x, hit.z, e);
      const dx = p.x - drag.current.last.x,
        dz = p.z - drag.current.last.z;
      if (Math.abs(dx) + Math.abs(dz) > 1e-4) {
        onDelta(dx, dz);
        drag.current = { last: p, moved: true };
      }
    },
    end(e) {
      const d = drag.current;
      drag.current = null;
      gl.domElement.style.cursor = "auto";
      if (d && e.target.hasPointerCapture?.(e.pointerId)) e.target.releasePointerCapture(e.pointerId);
      if (d?.moved) onEnd();
    },
  };
}

// Corner handles of the selected wall, or of the selected room found from
// walls: dragging one moves that junction (joined walls follow), through the
// same transaction as a 2D vertex drag.
function VertexHandles({ plan, floorId, selected, snapAt, onMoveShapePart, onDragEnd, isStatic }) {
  const target = useRef(null);
  const drag = useGroundDrag(
    snapAt,
    (dx, dz) => {
      const t = target.current;
      if (t) onMoveShapePart(t.type, t.id, t.index, dx, dz, "vertex");
    },
    () => {
      const t = target.current;
      if (t) onDragEnd?.(t.type, t.id);
    },
  );
  let points = [],
    type = null;
  if (selected?.type === "wall") {
    const w = (plan.interiorWalls || []).find((x) => x.id === selected.id && x.floorId === floorId);
    if (w) {
      points = [
        { x: +w.x1, z: +w.z1 },
        { x: +w.x2, z: +w.z2 },
      ];
      type = "wall";
    }
  } else if (selected?.type === "room" && !isStatic) {
    const r = plan.rooms.find((x) => x.id === selected.id && x.floorId === floorId && x.wallBound);
    if (r) {
      points = pointsOf(r);
      type = "room";
    }
  }
  if (!type) return null;
  return (
    <group>
      {points.map((p, i) => (
        <mesh
          key={`${selected.id}-${i}`}
          position={[p.x, 0.15, p.z]}
          renderOrder={4}
          onPointerDown={(e) => {
            e.stopPropagation();
            target.current = { type, id: selected.id, index: i };
            drag.start(e);
          }}
          onPointerMove={(e) => drag.move(e)}
          onPointerUp={(e) => drag.end(e)}
        >
          <sphereGeometry args={[0.18, 16, 12]} />
          <meshBasicMaterial color="#f59e0b" depthTest={false} />
        </mesh>
      ))}
    </group>
  );
}

// A move gizmo (arrows on the floor plane) on the selected wall, room,
// furniture or equipment: each step goes through the same move as a drag
// (snapped like the 2D editor), and releasing it commits the topology.
function MoveGizmo({ plan, floorId, selected, snapAt, onMove, onDragEnd, isStatic }) {
  const tc = useRef(null);
  const last = useRef(null);
  const moved = useRef(false);
  let centre = null;
  const type = selected?.type;
  if (type === "wall") {
    const w = (plan.interiorWalls || []).find((x) => x.id === selected.id && x.floorId === floorId);
    if (w) centre = { x: (+w.x1 + +w.x2) / 2, y: 0.05, z: (+w.z1 + +w.z2) / 2 };
  } else if (type === "furniture") {
    const f = plan.furniture.find((x) => x.id === selected.id && x.floorId === floorId);
    if (f) centre = { x: +f.x + +f.width / 2, y: 0.05, z: +f.z + +f.depth / 2 };
  } else if (type === "source") {
    const s = plan.sources.find((x) => x.id === selected.id && x.floorId === floorId);
    if (s) centre = { x: +s.x, y: mountHeight(s), z: +s.z };
  } else if (type === "room") {
    const r = plan.rooms.find((x) => x.id === selected.id && x.floorId === floorId);
    if (r && (r.wallBound || !isStatic)) {
      const pts = pointsOf(r);
      centre = {
        x: pts.reduce((t, p) => t + p.x, 0) / pts.length,
        y: 0.05,
        z: pts.reduce((t, p) => t + p.z, 0) / pts.length,
      };
    }
  }
  if (!centre) return null;
  return (
    <TransformControls
      ref={tc}
      mode="translate"
      showY={false}
      size={0.7}
      position={[centre.x, centre.y, centre.z]}
      onMouseDown={() => {
        last.current = { x: centre.x, z: centre.z };
        moved.current = false;
      }}
      onObjectChange={(e) => {
        const o = tc.current?.object || e?.target?.object;
        if (!o || !last.current) return;
        const p = snapAt(o.position.x, o.position.z, e);
        const dx = p.x - last.current.x,
          dz = p.z - last.current.z;
        if (Math.abs(dx) + Math.abs(dz) < 1e-4) return;
        onMove(type, selected.id, dx, dz);
        last.current = p;
        moved.current = true;
      }}
      onMouseUp={() => {
        last.current = null;
        if (moved.current) onDragEnd?.(type, selected.id);
        moved.current = false;
      }}
    >
      <mesh visible={false}>
        <boxGeometry args={[0.01, 0.01, 0.01]} />
      </mesh>
    </TransformControls>
  );
}

function Walls3D({ plan, floorId, tool, onSelect, selected, snapAt, onMove, onDragEnd }) {
  const dragged = useRef(null);
  const wallDrag = useGroundDrag(
    snapAt || ((x, z) => ({ x, z })),
    (dx, dz) => dragged.current && onMove?.("wall", dragged.current, dx, dz),
    () => dragged.current && onDragEnd?.("wall", dragged.current),
  );
  const { groups, curves } = useMemo(
    () => {
      const curves = curveMeshes(plan, floorId);
      const omitLoose = new Set(curves.flatMap((run) => run.ids));
      const groups = floorWallSolids(plan, floorId, {
        merged: buildWalls(plan, floorId),
        minThickness: 0.01,
        omitLoose,
      });
      return { groups, curves };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      plan.rooms,
      plan.boundaries,
      plan.interiorWalls,
      plan.doors,
      plan.windows,
      plan.wallTypes,
      plan.wallThickness,
      plan.materialOverrides,
      floorId,
    ],
  );
  const geometries = useMemo(
    () =>
      groups.map((g) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(g.positions, 3));
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        return geometry;
      }),
    [groups],
  );
  // one shared material per wall material (not one per wall piece)
  const materials = useMemo(() => {
    const out = {};
    for (const g of [...groups, ...curves]) {
      const key = materialColors[g.material] ? g.material : "drywall";
      out[key] ||= new THREE.MeshStandardMaterial({
        color: materialColors[key] || materialColors.drywall,
        transparent: true,
        opacity: key === "glass" ? 0.35 : 0.78,
      });
    }
    return out;
  }, [groups, curves]);
  const selectedWallIds = useMemo(() => {
    if (selected?.type === "room") {
      const room = (plan.rooms || []).find((item) => item.id === selected.id && item.wallBound);
      return new Set(room?.wallIds || []);
    }
    if (selected?.type !== "wall") return new Set();
    const walls = plan.interiorWalls || [];
    const curveId = walls.find((wall) => wall.id === selected.id)?.curve?.id;
    return new Set(curveId ? walls.filter((wall) => wall.curve?.id === curveId).map((wall) => wall.id) : [selected.id]);
  }, [selected, plan.rooms, plan.interiorWalls]);
  // the selected wall (or the walls of the selected room) highlighted
  const highlight = useMemo(() => {
    if (!selected) return null;
    const parts = [];
    for (const g of groups)
      for (const r of g.ranges)
        if (
          r.owner &&
          ((r.owner.type === selected.type && r.owner.id === selected.id) ||
            (r.owner.type === "wall" && selectedWallIds.has(r.owner.id)))
        )
          parts.push(g.positions.subarray(r.start * 9, r.end * 9));
    if (!parts.length) return null;
    const positions = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) {
      positions.set(p, o);
      o += p.length;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    return geometry;
  }, [groups, selected, selectedWallIds]);
  useEffect(() => () => geometries.forEach((g) => g.dispose()), [geometries]);
  useEffect(() => () => curves.forEach((curve) => curve.geometry.dispose()), [curves]);
  useEffect(() => () => highlight?.dispose(), [highlight]);
  useEffect(
    () => () => Object.values(materials).forEach((m) => m.dispose()),
    [materials],
  );
  const pickWall = (e, owner) => {
    if (tool !== "select" || !owner) return;
    e.stopPropagation();
    onSelect({ type: owner.type, id: owner.id });
    if (owner.type === "wall" && onMove) {
      dragged.current = owner.id;
      wallDrag.start(e);
    }
  };
  const endWallDrag = (e) => {
    wallDrag.end(e);
    dragged.current = null;
  };
  return (
    <group>
      {groups.map((g, i) => (
        <mesh
          key={g.material}
          geometry={geometries[i]}
          material={materials[materialColors[g.material] ? g.material : "drywall"]}
          onPointerDown={(e) => pickWall(e, ownerOfFace(g, e.faceIndex)?.owner)}
          onPointerMove={(e) => wallDrag.move(e)}
          onPointerUp={endWallDrag}
        />
      ))}
      {curves.map((curve) => (
        <group key={curve.ids[0]}>
          <mesh geometry={curve.geometry} material={materials[materialColors[curve.material] ? curve.material : "drywall"]}
            onPointerDown={(e) => pickWall(e, { type: "wall", id: curve.ids[0] })}
            onPointerMove={(e) => wallDrag.move(e)} onPointerUp={endWallDrag} />
          {curve.ids.some((id) => selectedWallIds.has(id)) && (
            <mesh geometry={curve.geometry} renderOrder={3} raycast={() => null}>
              <meshBasicMaterial color="#f59e0b" transparent opacity={0.55} depthTest={false} />
            </mesh>
          )}
        </group>
      ))}
      {highlight && (
        <mesh geometry={highlight} renderOrder={3}>
          <meshBasicMaterial color="#f59e0b" transparent opacity={0.55} depthTest={false} />
        </mesh>
      )}
    </group>
  );
}
// Edge lengths just above the wall tops, and each room's width x depth
// under its name.
function Measurements3D({ plan, floorId, rooms, walls, shown }) {
  const labels = [];
  const add = (key, x, y, z, text, kind = "") =>
    labels.push({ key, position: [x, y, z], text, kind });
  if (shown("rooms"))
    for (const r of rooms) {
      const h = Number(r.height) || 3;
      const b = bbox(r);
      add(
        `size-${r.id}`,
        (b.minX + b.maxX) / 2,
        h + 0.05,
        (b.minZ + b.maxZ) / 2,
        r.shape === "circle"
          ? `Ø ${formatMetres(b.maxX - b.minX)}`
          : `${(b.maxX - b.minX).toFixed(2)} × ${formatMetres(b.maxZ - b.minZ)}`,
        "size",
      );
      if (r.shape === "circle") continue;
      for (const m of edgeMeasures(pointsOf(r)))
        add(
          `e-${r.id}-${m.index}`,
          m.mid.x + m.inward.x * 0.35,
          h + 0.15,
          m.mid.z + m.inward.z * 0.35,
          formatMetres(m.length),
        );
    }
  if (shown("boundary"))
    for (const b of (plan.boundaries || []).filter(
      (x) => x.floorId === floorId && x.points?.length >= 3,
    )) {
      const h = Number(b.height) || 3;
      for (const m of edgeMeasures(b.points))
        add(
          `b-${b.id}-${m.index}`,
          m.mid.x - m.inward.x * 0.5,
          h + 0.15,
          m.mid.z - m.inward.z * 0.5,
          formatMetres(m.length),
          "boundary",
        );
    }
  if (shown("walls"))
    for (const w of walls) {
      const len = Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
      if (len > 1e-6)
        add(`w-${w.id}`, (+w.x1 + +w.x2) / 2, 3.15, (+w.z1 + +w.z2) / 2, formatMetres(len));
    }
  return (
    <group>
      {labels.map((l) => (
        <Html key={l.key} position={l.position} center zIndexRange={[20, 0]}
          className={`measure-3d ${l.kind}`} style={{ pointerEvents: "none" }}>
          {l.text}
        </Html>
      ))}
    </group>
  );
}
function ShapeRoom({
  room,
  selected,
  onSelect,
  onMove,
  // a drag ended: rooms found from walls commit their topology (same as 2D)
  onDragEnd,
  tool,
  onPlace,
  dasPorts = {},
  cablePick = null,
  cableStartPort = null,
  snapAt,
  doors,
  windows,
  wallTypes,
  showRoomNames,
  isStatic = true,
  layer = 0, // 0 = the largest room; rooms inside it get higher numbers and draw over it
}) {
  const group = useRef(),
    drag = useRef(null),
    { raycaster, camera, gl } = useThree();
  // build the extruded floor only when the outline changes, and free the old one
  // a room found from walls may have holes (shafts, courtyards): its floor has them too
  const outline = JSON.stringify([pointsOf(room), ...(room.holes || [])]);
  const geometry = useMemo(() => {
    const shape = new THREE.Shape();
    // every outline in the same direction: an outline drawn the other way round (common in imported rooms)
    // made the floor's top face point down, so it was lit grey-white instead of the room colour
    const [outer, ...holes] = JSON.parse(outline);
    const twiceOf = (ring) => ring.reduce((t, p, i) => t + p.x * ring[(i + 1) % ring.length].z - ring[(i + 1) % ring.length].x * p.z, 0);
    let pts = outer;
    if (twiceOf(pts) < 0) pts = [...pts].reverse();
    pts.forEach((pt, i) =>
      i ? shape.lineTo(pt.x, pt.z) : shape.moveTo(pt.x, pt.z),
    );
    shape.closePath();
    for (const ring of holes) {
      if (ring.length < 3) continue;
      const h = twiceOf(ring) > 0 ? [...ring].reverse() : ring;
      const path = new THREE.Path();
      h.forEach((pt, i) => (i ? path.lineTo(pt.x, pt.z) : path.moveTo(pt.x, pt.z)));
      path.closePath();
      shape.holes.push(path);
    }
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 0.08,
      bevelEnabled: false,
    });
    g.rotateX(Math.PI / 2);
    return g;
  }, [outline]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const wallHeight = Number(room.height) || 3;
  const move = (e) => {
    if (!drag.current) return;
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
      hit = new THREE.Vector3();
    raycaster.setFromCamera(e.pointer, camera);
    if (raycaster.ray.intersectPlane(plane, hit)) {
      const { x, z } = snapAt(hit.x, hit.z, e),
        dx = x - drag.current.x,
        dz = z - drag.current.z;
      if (Math.abs(dx) + Math.abs(dz) > 0.05) {
        onMove("room", room.id, dx, dz);
        drag.current = { x, z };
      }
    }
  };
  return (
    <group
      ref={group}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (tool !== "select") {
          if (!["wall", "polygon", "boundary"].includes(tool))
            onPlace(tool, { x: e.point.x, z: e.point.z });
          return;
        }
        onSelect({ type: "room", id: room.id });
        if (isStatic) return;
        drag.current = wifi ? projectToFloor(e) : snapAt(e.point.x, e.point.z, e);
        if (!drag.current) return;
        if (wifi) onWifiDrag?.(true);
        gl.domElement.style.cursor = "grabbing";
        e.target.setPointerCapture(e.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        const wasDragging = Boolean(drag.current);
        drag.current = null;
        gl.domElement.style.cursor = "auto";
        if (wasDragging && e.target.hasPointerCapture(e.pointerId))
          e.target.releasePointerCapture(e.pointerId);
        if (wasDragging) onDragEnd?.("room", room.id);
      }}
    >
      {/* Room floors lie on top of each other (an imported "Floor" with the rooms inside it), all at the same
          height: the depth buffer cannot decide between them and they took turns while the view moved. A room
          inside another (smaller) is pulled forward in the depth test by its layer, so it always draws over the
          room around it. All room offsets are positive (pushed away), so no room floor is ever pulled in front of a
          wall or of the heatmap above it (SmoothHeatmap.jsx). */}
      <mesh geometry={geometry} renderOrder={1}>
        <meshStandardMaterial
          color={selected ? "#76cdb7" : "#afdcd1"}
          side={THREE.DoubleSide}
          polygonOffset
          polygonOffsetFactor={12 - Math.min(layer, 20) * 0.5}
          polygonOffsetUnits={42 - Math.min(layer, 20) * 2}
        />
      </mesh>
      {showRoomNames && (
        <Html
          position={[
            Number(room.x) + Number(room.width) / 2,
            wallHeight + 0.3,
            Number(room.z) + Number(room.depth) / 2,
          ]}
          center
          style={{
            whiteSpace: "nowrap",
            fontSize: 11,
            color: "#183e3a",
            pointerEvents: "none",
          }}
        >
          {room.name}
        </Html>
      )}
    </group>
  );
}
function Draggable({
  type,
  item,
  onSelect,
  onMove,
  onWifiDrag,
  children,
  snapAt,
  tool,
  onPlace,
  dasPorts,
  cablePick,
  cableStartPort,
}) {
  const { raycaster, camera, gl } = useThree();
  const drag = useRef(null);
  const preview = useRef(null);
  const wifi = item.kind === "wifi";
  const projectToFloor = (event) => {
    raycaster.setFromCamera(event.pointer, camera);
    const hit = raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    return hit ? snapAt(hit.x, hit.z, event) : null;
  };
  const finish = (event, commit) => {
    const current = drag.current;
    drag.current = null;
    gl.domElement.style.cursor = "auto";
    if (wifi && preview.current) {
      if (current) onWifiDrag?.(false);
      const { x, z } = preview.current.position;
      preview.current.position.set(0, 0, 0);
      if (commit && current && (x || z)) onMove(type, item.id, x, z);
    }
    if (current && event.target.hasPointerCapture(event.pointerId))
      event.target.releasePointerCapture(event.pointerId);
  };
  return (
    <group
      ref={preview}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (tool !== "select") {
          if (tool === "dascable") onPlace(tool, { id: item.id });
          else if (!["wall", "polygon", "boundary"].includes(tool)) {
            const mode = ["wifi", "cellular", "dassource", "splitter", "coupler", "combiner", "riser"].includes(tool) ? "equipment" : "full";
            onPlace(tool, snapAt(e.point.x, e.point.z, e, mode));
          }
          return;
        }
        onSelect({ type, id: item.id });
        drag.current = snapAt(e.point.x, e.point.z, e);
        gl.domElement.style.cursor = "grabbing";
        e.target.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const point = projectToFloor(e);
        if (!point) return;
        const dx = point.x - drag.current.x, dz = point.z - drag.current.z;
        if (wifi) {
          preview.current.position.set(dx, 0, dz);
        } else if (Math.abs(dx) + Math.abs(dz) > 0.05) {
          onMove(type, item.id, dx, dz);
          drag.current = point;
        }
      }}
      onPointerUp={(e) => finish(e, true)}
      onPointerCancel={(e) => finish(e, false)}
      onLostPointerCapture={(e) => finish(e, false)}
    >
      {children}
      {tool === "dascable" && item.kind === "cellular" && dasPorts?.[item.id]?.input && (
        <mesh position={[-0.35, 0, 0]} onPointerDown={(e) => {
          e.stopPropagation();
          const p = dasPorts[item.id].input;
          if (!p.used) onPlace("dasport", { id: item.id, port: p.id, dir: "in" });
        }}>
          <sphereGeometry args={[cablePick === item.id ? 0.11 : 0.075, 12, 8]} />
          <meshBasicMaterial color={dasPorts[item.id].input.used ? "#9ca3af" : cableStartPort?.id === item.id ? "#16a34a" : "#f97316"} />
        </mesh>
      )}
    </group>
  );
}
// A door or window as a box in its wall gap. Rectangle rooms place it by side (north/east/south/west) and offset;
// rooms with corners (polygons, e.g. imported rooms) by edge number and offset along that edge, turned with
// the edge. (Placing polygon openings by the rectangle rule put them inside other walls, where the see-through
// box fought with the wall's faces and blinked as the view moved.) The box is a centimetre narrower and lower than
// the gap, so its faces never coincide with the wall pieces around it.
function Opening({ item, room, wall, type, onSelect }) {
  if (!room && !wall) return null;
  const off = Number(item.offset || 0),
    w = Number(item.width || 1),
    h = Number(item.height || 2);
  const bottom = type === "door" ? 0 : Number(item.sillHeight || 1);
  let x, z, angle;
  if (wall) {
    // on a loose wall, `offset` from its first end
    const len = Math.hypot(wall.x2 - wall.x1, wall.z2 - wall.z1) || 1;
    const t = Math.min(len, off + w / 2);
    x = +wall.x1 + ((wall.x2 - wall.x1) * t) / len;
    z = +wall.z1 + ((wall.z2 - wall.z1) * t) / len;
    angle = -Math.atan2(wall.z2 - wall.z1, wall.x2 - wall.x1);
  } else if (room.shape !== "rectangle" && Number.isInteger(item.edgeIndex)) {
    const pts = pointsOf(room);
    const a = pts[item.edgeIndex % pts.length],
      b = pts[(item.edgeIndex + 1) % pts.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const t = Math.min(len, off + w / 2);
    x = a.x + ((b.x - a.x) * t) / len;
    z = a.z + ((b.z - a.z) * t) / len;
    angle = -Math.atan2(b.z - a.z, b.x - a.x);
  } else {
    const bb = bbox(room);
    const side = item.wallSide || "north";
    const horizontal = side === "north" || side === "south";
    x = horizontal ? bb.minX + off + w / 2 : side === "west" ? bb.minX : bb.maxX;
    z = horizontal ? (side === "north" ? bb.minZ : bb.maxZ) : bb.minZ + off + w / 2;
    angle = horizontal ? 0 : Math.PI / 2;
  }
  return (
    <mesh
      position={[x, bottom + h / 2, z]}
      rotation={[0, angle, 0]}
      onClick={(e) => {
        e.stopPropagation();
        onSelect({ type, id: item.id });
      }}
    >
      <boxGeometry args={[Math.max(0.05, w - 0.02), Math.max(0.05, h - 0.02), 0.12]} />
      <meshStandardMaterial
        color={type === "door" ? "#b77938" : "#56a9c7"}
        transparent
        opacity={type === "door" ? 0.9 : 0.45}
        depthWrite={false}
      />
    </mesh>
  );
}
function Scene({
  plan,
  floorId,
  selected,
  onSelect,
  onMove,
  onDragEnd,
  onPlace,
  dasPorts = {},
  cablePick = null,
  cableStartPort = null,
  tool,
  snap,
  snapGrid = 0.5,
  onMoveShapePart,
  predictions,
  wifiProbeMetric,
  onWifiDrag,
  wifiHeatmap,
  overlay,
  heatmap,
  heatmapOpacity = 0.8,
  cellularVolume,
  logsVisible,
  logGrid,
  metric,
  gridSize,
  aggregation,
  showRoomNames = true,
  showFurnitureNames = true,
  showWifiNames = true,
  showDasNames = true,
  labelMode = "type",
  labelScale = 1,
  showMeasurements = false,
  cables = null,
  racks = null,
  risers = [],
  wifiCablingVisible = false,
  wifiCablingMessage = "",
  isStatic = true,
  hiddenLayers = [],
  quality = "high",
  maxAnisotropy = 1,
  navApi,
  compassRef,
  zoom = 1,
  onZoom,
  // "floor": the edited floor only; "building": every floor at its level;
  // "exploded": floors pulled apart
  stackMode = "floor",
}) {
  const shown = (id) => !hiddenLayers.includes(id);
  // the same snapping as the 2D editor (cadSnap.js): wall ends, midpoints,
  // crossings, walls, grid. The pick tolerance is in screen pixels, turned into
  // metres at the point's distance from the camera. Alt: no snapping.
  const { camera, size } = useThree();
  const snapTargetsOfFloor = useMemo(
    () => snapTargets(plan, floorId),
    [plan.interiorWalls, plan.rooms, plan.boundaries, floorId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const snapTargetsWithEquipment = useMemo(
    () => snapTargets(plan, floorId, { equipment: true }),
    [plan.interiorWalls, plan.rooms, plan.boundaries, plan.sources, floorId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const snapConfig = useMemo(() => snapSettings({ snapGrid }), [snapGrid]);
  // mode "grid": drags move by the grid only (as in the 2D editor), so the
  // pointer passing other walls never pulls the item sideways
  const snapAt = (x, z, e, mode = "full", excludeId = null) => {
    if (!snap || e?.altKey) return { x, z };
    if (mode === "grid") {
      const g = snapConfig.grid > 0 ? snapConfig.grid : 0;
      return g ? { x: Math.round(x / g) * g, z: Math.round(z / g) * g } : { x, z };
    }
    const d = camera.position.distanceTo(new THREE.Vector3(x, 0, z));
    const fov = ((camera.fov || 45) * Math.PI) / 180;
    const metresPerPixel = (2 * d * Math.tan(fov / 2)) / Math.max(1, size.height);
    const targets = mode === "equipment"
      ? { ...snapTargetsWithEquipment, points: snapTargetsWithEquipment.points.filter((p) => p.id !== excludeId) }
      : snapTargetsOfFloor;
    const s = snapPoint({ x, z }, targets, { settings: snapConfig, metresPerPixel });
    return { x: s.x, z: s.z };
  };
  const gridAt = (x, z, e) => snapAt(x, z, e, "grid");
  const rooms = plan.rooms.filter((r) => r.floorId === floorId),
    sources = plan.sources.filter((s) => s.floorId === floorId && s.kind !== "das"),
    // rooms found from walls, except the selected one (drawn on its own,
    // highlighted and draggable): one batched mesh
    batchedRooms = useMemo(
      () => rooms.filter((r) => r.wallBound && !(selected?.type === "room" && selected.id === r.id)),
      [plan.rooms, floorId, selected?.type, selected?.id], // eslint-disable-line react-hooks/exhaustive-deps
    ),
    batchedIds = new Set(batchedRooms.map((r) => r.id)),
    walls = plan.interiorWalls.filter((w) => w.floorId === floorId),
    furniture = plan.furniture.filter((f) => f.floorId === floorId);
  // drawing layer of each room floor: largest first (0), smaller ones over it
  const roomLayer = useMemo(() => {
    const areaOfRoom = (r) => {
      const pts = pointsOf(r);
      return Math.abs(pts.reduce((t, q, i) => t + q.x * pts[(i + 1) % pts.length].z - pts[(i + 1) % pts.length].x * q.z, 0)) / 2;
    };
    return new Map([...rooms].sort((x, y) => areaOfRoom(y) - areaOfRoom(x)).map((r, i) => [r.id, i]));
  }, [plan.rooms, floorId]); // eslint-disable-line react-hooks/exhaustive-deps
  const logs = getFloorLogs(plan, floorId);
  const ranges = getMetricRanges(plan, metric);
  const apLabels = wifiApLabels(plan.sources);
  const metricColor = (value) => getMetricColor(value, ranges);
  const cells = logGrid
    ? getLogGridCells({ logs, rooms, gridSize, aggregation, metric, ranges })
    : [];
  // Stable inputs for the heatmap: a fresh array would rebuild the whole image
  // (and upload a new GPU texture) on every render.
  const heatAreas = useMemo(
    () => [
      ...plan.rooms.filter((r) => r.floorId === floorId),
      ...boundaryAreas(plan, floorId),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [plan.rooms, plan.boundaries, floorId],
  );
  // Floor extent, for "fit to view".
  const fitBox = useMemo(() => {
    let box = null;
    const floors = floorStack(plan).filter((floor) => stackMode !== "floor" || floor.id === floorId);
    const areas = floors.flatMap((floor) => [
      ...plan.rooms.filter((room) => room.floorId === floor.id),
      ...boundaryAreas(plan, floor.id),
      ...(plan.sources || []).filter((source) => source.floorId === floor.id).map((source) => ({
        shape: "rectangle", x: Number(source.x) - 0.5, z: Number(source.z) - 0.5, width: 1, depth: 1,
      })),
    ]);
    for (const area of areas) {
      const b = bbox(area);
      if (![b.minX, b.maxX, b.minZ, b.maxZ].every(Number.isFinite)) continue;
      box = box
        ? {
            minX: Math.min(box.minX, b.minX),
            maxX: Math.max(box.maxX, b.maxX),
            minZ: Math.min(box.minZ, b.minZ),
            maxZ: Math.max(box.maxZ, b.maxZ),
          }
        : { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ };
    }
    if (box) {
      const offsets = floors.map((f) => ({
        floor: f,
        y: stackMode === "floor" ? 0 : floorDrawOffset(plan, f.id, floorId, stackMode),
      }));
      if (offsets.length) {
        box.minY = Math.min(...offsets.map(({ y }) => y));
        box.maxY = Math.max(...offsets.map(({ floor, y }) => y + floor.clearHeightM));
      }
    }
    return box;
  }, [plan, floorId, stackMode]);
  const northTheta = isValidAlignment(plan.alignment) ? -THREE.MathUtils.degToRad(Number(plan.alignment.rotationDeg)) : 0;
  return (
    <>
      <ambientLight intensity={1.5} />
      <directionalLight position={[10, 20, 10]} intensity={2} />
      {shown("grid") && (
      <Grid
        args={[200, 200]}
        cellSize={1}
        sectionSize={5}
        cellColor="#b8ccc8"
        sectionColor="#8daaa4"
        position={[0, -0.06, 0]}
        infiniteGrid
      />
      )}
      <mesh
        position={[0, -0.04, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (tool === "select") onSelect(null);
          else if (!["wall", "polygon", "boundary"].includes(tool))
            onPlace(tool, snapAt(e.point.x, e.point.z, e, ["wifi", "cellular", "dassource", "splitter", "coupler", "combiner", "riser"].includes(tool) ? "equipment" : "full"));
        }}
      >
        <planeGeometry args={[1000, 1000]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {heatmap && !cellularVolume?.forFloor(floorId) && (
        <Heatmap3D
          cells={predictions}
          rooms={heatAreas}
          opacity={heatmapOpacity}
          ranges={predictions[0]?.ranges}
          pxPerM={quality === "low" ? 10 : undefined}
          maxAnisotropy={maxAnisotropy}
          wifiProbeMetric={tool === "select" ? wifiProbeMetric : null}
          asyncWifi={wifiHeatmap}
          holdKey={floorId}
        />
      )}
      {heatmap && cellularVolume && floorStack(plan).map((floor) => {
        if (stackMode === "floor" && floor.id !== floorId) return null;
        const volume = cellularVolume.forFloor(floor.id);
        return volume && (
          <CellularCoverageVolume
            key={floor.id}
            volume={volume}
            plan={plan}
            floorId={floor.id}
            offset={floorDrawOffset(plan, floor.id, floorId, stackMode)}
            metric={cellularVolume.metric}
            rsrpView={cellularVolume.rsrpView}
            ranges={cellularVolume.ranges}
            opacity={heatmapOpacity}
            quality={quality}
          />
        );
      })}
      {logsVisible &&
        (logGrid
          ? cells.map((c) => (
              <mesh
                key={c.id}
                position={[c.x, 0.13, c.z]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={[c.width, c.depth]} />
                <meshBasicMaterial
                  color={c.color}
                  transparent
                  opacity={0.7}
                  depthWrite={false}
                />
              </mesh>
            ))
          : logs.map((l) => (
              <mesh key={l.id} position={[l.x, 0.2, l.z]}>
                <sphereGeometry args={[0.18, 8, 8]} />
                <meshBasicMaterial color={metricColor(l[metric])} />
              </mesh>
            )))}
      {shown("rooms") && (
        <RoomFloorsBatch
          rooms={batchedRooms}
          tool={tool}
          onSelect={onSelect}
          onPlace={onPlace}
          showRoomNames={showRoomNames}
        />
      )}
      {(shown("rooms") ? rooms.filter((r) => !batchedIds.has(r.id)) : []).map((r) => (
        <ShapeRoom
          key={r.id}
          layer={roomLayer.get(r.id) || 0}
          room={r}
          selected={selected?.type === "room" && selected.id === r.id}
          onSelect={onSelect}
          onMove={onMove}
          onDragEnd={onDragEnd}
          tool={tool}
          onPlace={onPlace}
          snapAt={selected?.type === "source" ? (x, z, e) => snapAt(x, z, e, "equipment", selected.id) : gridAt}
          doors={plan.doors}
          windows={plan.windows}
          wallTypes={plan.wallTypes}
          showRoomNames={showRoomNames}
          isStatic={isStatic}
        />
      ))}
      {plan.doors
        .filter((d) => d.floorId === floorId)
        .map((d) => (
          <Opening
            key={d.id}
            item={d}
            room={rooms.find((r) => r.id === d.roomId)}
            wall={d.wallId ? walls.find((w) => w.id === d.wallId) : null}
            type="door"
            onSelect={onSelect}
          />
        ))}
      {plan.windows
        .filter((w) => w.floorId === floorId)
        .map((w) => (
          <Opening
            key={w.id}
            item={w}
            room={rooms.find((r) => r.id === w.roomId)}
            wall={w.wallId ? walls.find((x) => x.id === w.wallId) : null}
            type="window"
            onSelect={onSelect}
          />
        ))}
      {shown("walls") && (
        <Walls3D
          plan={plan}
          floorId={floorId}
          tool={tool}
          onSelect={onSelect}
          selected={selected}
          snapAt={gridAt}
          onMove={onMove}
          onDragEnd={onDragEnd}
        />
      )}
      {tool === "select" && selected && (
        <MoveGizmo
          plan={plan}
          floorId={floorId}
          selected={selected}
          snapAt={selected.type === "source" ? (x, z, e) => snapAt(x, z, e, "equipment", selected.id) : gridAt}
          onMove={onMove}
          onDragEnd={onDragEnd}
          isStatic={isStatic}
        />
      )}
      {tool === "select" && onMoveShapePart && (
        <VertexHandles
          plan={plan}
          floorId={floorId}
          selected={selected}
          snapAt={gridAt}
          onMoveShapePart={onMoveShapePart}
          onDragEnd={onDragEnd}
          isStatic={isStatic}
        />
      )}
      {stackMode !== "floor" && <OtherFloors plan={plan} floorId={floorId} mode={stackMode} />}
      {shown("sources") && (
        <Das3D plan={plan} floorId={floorId} mode={stackMode} selected={selected} onSelect={onSelect} onPlace={onPlace} snapAt={snapAt} tool={tool} showNames={showDasNames} labelMode={labelMode} labelScale={labelScale} dasPorts={dasPorts} cablePick={cablePick} cableStartPort={cableStartPort} />
      )}
      {wifiCablingVisible && <WifiRiserShafts plan={plan} floorId={floorId} mode={stackMode} risers={risers} cables={cables} visible={wifiCablingVisible} selected={selected} onSelect={onSelect} tool={tool} labelScale={labelScale} />}
      {showMeasurements && (
        <Measurements3D plan={plan} floorId={floorId} rooms={rooms} walls={walls} shown={shown} />
      )}
      {cables && (
        <group>
          {/* a run with its 3D route (design.js / route3d.js): drawn as measured,
              dashed when its route or heights are estimates; the other floors'
              parts appear in the building and exploded views */}
          {cables.runs.filter((run) => run.route3d?.points?.length > 1).flatMap((run) => {
            const colour = run.check === "ok" ? "#1f8a4c" : run.check === "near limit" ? "#d98200" : "#c0392b";
            const dashed = run.lengthBasis === "estimated" || run.pathwayStatus === "estimated";
            const offsetOf = (fid) => (fid === floorId ? 0 : stackMode === "floor" ? null : floorDrawOffset(plan, fid, floorId, stackMode));
            const pieces = [];
            let piece = [];
            for (const q of run.route3d.points) {
              const off = offsetOf(q.floorId);
              if (off == null) {
                if (piece.length > 1) pieces.push(piece);
                piece = [];
                continue;
              }
              piece.push([q.x, off + q.heightAboveFloorM, q.z]);
            }
            if (piece.length > 1) pieces.push(piece);
            return pieces.map((pts, i) => (
              <Line key={`c3r-${run.apId}-${i}`} points={pts} color={colour} lineWidth={2}
                dashed={dashed} dashSize={0.3} gapSize={0.15} />
            ));
          })}
          {cables.runs.filter((run) => !(run.route3d?.points?.length > 1)).flatMap((run) =>
            run.paths
              .filter((p) => p.floorId === floorId && p.points.length > 1)
              .map((p, i) => {
                const apSource = sources.find((s) => s.id === run.apId);
                // a saved result from before the 3D route: its tray height and
                // drops, else the former planning defaults
                const top = Number.isFinite(p.trayHeightM) ? p.trayHeightM : 2.7;
                const a = p.points[0];
                const b = p.points[p.points.length - 1];
                const d2 = (q, s) => (q.x - s.x) ** 2 + (q.z - s.z) ** 2;
                const apAtStart = p.to ? p.from === "ap" : !apSource || d2(a, apSource) <= d2(b, apSource);
                const endAt = (q, kind) =>
                  kind === "ap" && apSource
                    ? [[+apSource.x, Number(apSource.heightM || 2.5), +apSource.z]]
                    : kind === "rack"
                      ? [[q.x, Math.max(0, top - (Number(p.rackDropM) || 2)), q.z]]
                      : kind === "riser"
                        ? []
                        : [[q.x, 2, q.z]];
                const startKind = p.from || (apAtStart ? "ap" : "rack"),
                  endKind = p.to || (apAtStart ? "rack" : "ap");
                const pts = [
                  ...endAt(a, startKind),
                  ...p.points.map((q) => [q.x, top, q.z]),
                  ...endAt(b, endKind),
                ];
                const colour = run.check === "ok" ? "#1f8a4c" : run.check === "near limit" ? "#d98200" : "#c0392b";
                return (
                  <Line key={`c3-${run.apId}-${i}`} points={pts} color={colour} lineWidth={2}
                    dashed={run.pathwayStatus === "estimated"} dashSize={0.3} gapSize={0.15} />
                );
              }),
          )}
          {(racks || []).filter((r) => r.floorId === floorId).map((r) => {
            // the cabinet (2 m, taller when the panel sits higher) and its patch
            // panel at the stated height, where the cable routes start
            const panel = Number.isFinite(Number(r.connectorHeightM)) && r.connectorHeightM !== "" && r.connectorHeightM != null ? Number(r.connectorHeightM) : null;
            const tall = Math.max(2, (panel ?? 0) + 0.3);
            return (
              <group key={`r3-${r.id}`}>
                <mesh position={[r.x, tall / 2, r.z]}>
                  <boxGeometry args={[0.6, tall, 0.6]} />
                  <meshStandardMaterial color="#1d4ed8" transparent opacity={panel != null ? 0.55 : 1} />
                </mesh>
                {panel != null && (
                  <mesh position={[r.x, panel, r.z]}>
                    <boxGeometry args={[0.62, 0.09, 0.62]} />
                    <meshStandardMaterial color="#f8fafc" />
                  </mesh>
                )}
              </group>
            );
          })}
        </group>
      )}
      {shown("sources") && overlay?.recommended?.map((r) => (
        <group key={r.candidateId} position={[r.planX, r.heightM, r.planZ]}>
          <mesh>
            <sphereGeometry args={[0.30, 16, 16]} />
            <meshBasicMaterial color="#e8790a" />
          </mesh>
          <WifiApMarker name={showWifiNames && labelMode !== "off" ? r.label : ""} scale={labelScale} proposed />
        </group>
      ))}
      {overlay?.candidates?.valid.map((c) => (
        <mesh key={c.id} position={[c.x, c.heightM, c.z]}>
          <sphereGeometry args={[0.08, 8, 8]} />
          <meshBasicMaterial color="#16a34a" />
        </mesh>
      ))}
      {(shown("furniture") ? furniture : []).map((f) => (
        <Draggable
          key={f.id}
          type="furniture"
          item={f}
          onSelect={onSelect}
          onMove={onMove}
          tool={tool}
          onPlace={onPlace}
          snapAt={gridAt}
        >
          <mesh
            position={[
              +f.x + f.width / 2,
              Number(f.height || 0.8) / 2,
              +f.z + f.depth / 2,
            ]}
          >
            <boxGeometry args={[f.width, Number(f.height || 0.8), f.depth]} />
            <meshStandardMaterial color="#a88964" />
          </mesh>
          {showFurnitureNames && (
            <Html
              position={[
                +f.x + f.width / 2,
                Number(f.height || 0.8) + 0.15,
                +f.z + f.depth / 2,
              ]}
              center
              style={{
                whiteSpace: "nowrap",
                fontSize: 11,
                color: "#183e3a",
                pointerEvents: "none",
              }}
            >
              {f.name}
            </Html>
          )}
        </Draggable>
      ))}
      {(shown("sources") ? sources : []).map((s) => (
        <Draggable
          key={s.id}
          type="source"
          item={s}
          onSelect={onSelect}
          onMove={onMove}
          onWifiDrag={onWifiDrag}
          tool={tool}
          onPlace={onPlace}
          snapAt={gridAt}
          dasPorts={dasPorts}
          cablePick={cablePick}
          cableStartPort={cableStartPort}
        >
          <group position={[s.x, mountHeight(s), s.z]}>
            <mesh>
              <sphereGeometry args={[0.25, 16, 16]} />
              <meshStandardMaterial
                color={s.kind === "wifi" ? "#7c3aed" : "#0891b2"}
                emissive={s.kind === "wifi" ? "#7c3aed" : "#0891b2"}
                emissiveIntensity={0.5}
              />
            </mesh>
            {s.kind === "wifi" && (
              <WifiApMarker name={showWifiNames && labelMode !== "off" ? apLabels.get(s.id) : ""} scale={labelScale} />
            )}
            {s.kind !== "wifi" && showWifiNames && labelMode !== "off" && (
              <Html
                position={[0, 0.5, 0]}
                center
                style={{
                  whiteSpace: "nowrap",
                  fontSize: 11 * labelScale,
                  color: "#183e3a",
                  pointerEvents: "none",
                }}
              >
                {equipmentLabel(plan, s, labelMode)}{hasMountHeight(s) ? "" : " · height estimated"}
              </Html>
            )}
          </group>
        </Draggable>
      ))}
      {/* no "regress": lowering the resolution while the view moves resized the drawing surface, which the
          browser clears, so the picture blinked white / low-resolution during every rotation */}
      <OrbitControls
        makeDefault
        minDistance={1}
        maxDistance={2000}
        maxPolarAngle={Math.PI / 2.05}
      />
      <CameraRig
        apiRef={navApi}
        compassRef={compassRef}
        box={fitBox}
        northTheta={northTheta}
        fitKey={`${floorId}|${stackMode}|${fitBox ? 1 : 0}`}
        zoom={zoom}
        onZoom={onZoom}
      />
    </>
  );
}
// Renderer names that mean WebGL is running on the CPU (no usable GPU).
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render|software/i;

class Plan3DErrorBoundary extends React.Component {
  state = { failed: false, error: "" };
  static getDerivedStateFromError(error) {
    return { failed: true, error: error?.message || String(error) };
  }
  componentDidCatch(error) {
    console.error("3D WebGL view failed to initialize", error);
  }
  render() {
    return this.state.failed ? (
      <div className="plan3d-fallback">
        The 3D view encountered an error and could not render. Use the 2D view
        or expand Technical details to inspect the error.
        {this.state.error && (
          <details>
            <summary>Technical details</summary>
            <code>{this.state.error}</code>
          </details>
        )}
      </div>
    ) : (
      this.props.children
    );
  }
}

export default function Plan3D(props) {
  const navApi = useRef(null),
    compassRef = useRef(null);
  // "high" on a GPU; "low" when WebGL falls back to software (CPU) rendering
  const [quality, setQuality] = useState("high");
  const [maxAnisotropy, setMaxAnisotropy] = useState(1);
  const { labelMode = "type", labelScale = 1, stackMode = "floor" } = props;
  const floorCount = props.plan?.floors?.length || 0;
  const onKeyDown = useMemo(() => navKeyHandler(navApi), []);
  return (
    <div
      className="plan3d"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label="3D view. Arrow keys pan, Shift+arrows rotate and tilt, + and - zoom, N faces north, F fits the floor."
    >
      {props.wifiCablingMessage && <div className="map-status" role="status">{props.wifiCablingMessage}</div>}
      <Plan3DErrorBoundary>
        <Canvas
          frameloop="demand"
          // one fixed resolution: it never changes while the view moves (no blinking)
          dpr={quality === "low" ? 1 : Math.min(1.75, Math.max(1, window.devicePixelRatio || 1))}
          camera={{ position: [17, 23, 28], fov: 45, near: 0.1, far: 5000 }}
          gl={{
            // Let WebView2 choose an available adapter. Requesting a discrete
            // GPU can fail on hybrid laptops even when integrated WebGL works.
            powerPreference: "default",
            antialias: quality !== "low",
            // kept so the plot export can read the canvas
            preserveDrawingBuffer: true,
          }}
          onCreated={({ gl }) => {
            const ctx = gl.getContext();
            const info = ctx.getExtension("WEBGL_debug_renderer_info");
            const name = info
              ? ctx.getParameter(info.UNMASKED_RENDERER_WEBGL)
              : ctx.getParameter(ctx.RENDERER);
            if (SOFTWARE_RENDERER.test(String(name))) setQuality("low");
            else
              setMaxAnisotropy(Math.min(8, gl.capabilities.getMaxAnisotropy()));
          }}
        >
          <Scene
            {...props}
            labelMode={labelMode}
            labelScale={labelScale}
            stackMode={floorCount > 1 ? stackMode : "floor"}
            quality={quality}
            maxAnisotropy={maxAnisotropy}
            navApi={navApi}
            compassRef={compassRef}
          />
        </Canvas>
        <NavControls apiRef={navApi} compassRef={compassRef} stackMode={floorCount > 1 ? stackMode : "floor"} />
        {quality === "low" && (
          <div
            className="plan3d-badge"
            title="No GPU is available to the browser, so the 3D view runs on the CPU at reduced quality."
          >
            CPU rendering
          </div>
        )}
      </Plan3DErrorBoundary>
    </div>
  );
}
