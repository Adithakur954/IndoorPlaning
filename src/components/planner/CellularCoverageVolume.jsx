import React, { useEffect, useMemo } from "react";
import * as THREE from "three";
import { coverageVolumeGeometry, coverageVolumeTexture } from "../../infra/cellular/coverageVolume.js";
import { cellularFloorArea } from "../../infra/cellular/mapStatistics.js";
import { buildAreas, DEFAULT_AREA } from "../../infra/prediction/areas.js";

// The box's back faces cover the ray exits, including when the camera is inside.
const vertexShader = `
  out vec3 exitPoint;
  out vec3 eye;

  void main() {
    exitPoint = position + vec3(0.5);
    eye = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz + vec3(0.5);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = `
  precision highp sampler3D;
  in vec3 exitPoint;
  in vec3 eye;
  out vec4 outputColor;

  uniform sampler3D signalVolume;
  uniform sampler2D footprintHeights;
  uniform vec3 gridSize;
  uniform float opacity;
  uniform float sampleLimit;
  uniform mat4 modelViewMatrix;
  uniform mat4 projectionMatrix;

  void main() {
    vec3 ray = normalize(exitPoint - eye);
    vec3 safeRay = mix(vec3(-1.0), vec3(1.0), step(vec3(0.0), ray)) * max(abs(ray), vec3(1e-6));
    vec3 first = -eye / safeRay;
    vec3 last = (vec3(1.0) - eye) / safeRay;
    vec3 entry = min(first, last);
    float start = max(0.0, max(entry.x, max(entry.y, entry.z)));
    float span = length(exitPoint - eye) - start;
    if (span <= 0.0) discard;

    float samples = clamp(ceil(span * length(ray * gridSize) * 1.5), 1.0, sampleLimit);
    float stride = span / samples;
    float alphaPerSample = 1.0 - exp(-2.2 * opacity / samples);
    vec4 sum = vec4(0.0);
    vec3 visiblePoint = vec3(0.0);
    for (int i = 0; i < 192; i++) {
      if (float(i) >= samples) break;
      vec3 point = eye + (start + (float(i) + 0.5) * stride) * ray;
      if (point.y >= texture(footprintHeights, point.xz).r) continue;
      vec4 color = texture(signalVolume, clamp(point, 0.0, 1.0));
      if (color.a == 0.0) continue;
      if (sum.a == 0.0) visiblePoint = point;
      float alpha = (1.0 - sum.a) * color.a * alphaPerSample;
      sum += vec4(color.rgb * alpha, alpha);
    }
    if (sum.a <= 0.001) discard;

    vec4 clip = projectionMatrix * modelViewMatrix * vec4(visiblePoint - vec3(0.5), 1.0);
    gl_FragDepth = clamp(0.5 * (clip.z / clip.w) + 0.5, 0.0, 1.0);
    outputColor = linearToOutputTexel(vec4(sum.rgb / sum.a, sum.a));
  }
`;

export default function CellularCoverageVolume({ volume, plan, floorId, offset, metric, rsrpView, ranges, opacity, quality }) {
  const model = useMemo(() => {
    const area = cellularFloorArea(plan, floorId);
    const [footprint] = buildAreas(plan, DEFAULT_AREA, [floorId]);
    const rooms = plan.rooms.filter((room) => room.floorId === floorId);
    const grid = footprint && coverageVolumeGeometry(volume, area, footprint, rooms);
    if (!grid) return null;
    const heights = new THREE.DataTexture(grid.heights, grid.maskWidth, grid.maskDepth, THREE.RedFormat);
    heights.needsUpdate = true;
    return { ...grid, heightTexture: heights, dimensions: new THREE.Vector3(grid.nx, grid.ny, grid.nz) };
  }, [volume, plan, floorId]);
  const signalTexture = useMemo(() => {
    if (!model) return null;
    const data = coverageVolumeTexture(volume, model, metric, rsrpView, ranges);
    const texture = new THREE.Data3DTexture(data, model.nx, model.ny, model.nz);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }, [volume, model, metric, rsrpView, ranges]);
  const uniforms = useMemo(() => model && ({
    signalVolume: { value: signalTexture },
    footprintHeights: { value: model.heightTexture },
    gridSize: { value: model.dimensions },
    opacity: { value: opacity },
    sampleLimit: { value: quality === "low" ? 64 : 192 },
  }), [model, signalTexture, opacity, quality]);
  useEffect(() => () => model?.heightTexture.dispose(), [model]);
  useEffect(() => () => signalTexture?.dispose(), [signalTexture]);
  if (!model) return null;
  const [x, y, z] = model.center;
  return (
    <mesh position={[x, y + offset, z]} scale={model.size} renderOrder={2}>
      <boxGeometry />
      <shaderMaterial
        glslVersion={THREE.GLSL3}
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
        uniforms={uniforms}
        side={THREE.BackSide}
        transparent
        depthWrite={false}
        toneMapped={false}
      />
    </mesh>
  );
}
