import * as THREE from "three";

// Each ring sits on a recorded vertex. No spline overshoot or rounded shaft
// offsets: a documented offset remains a sequence of straight sections.
export function shaftTubeGeometry(points, radius = 0.16) {
  const vertices = [];
  for (const p of points) {
    const v = new THREE.Vector3(p.x, p.y, p.z);
    if (!vertices.length || v.distanceToSquared(vertices.at(-1)) > 1e-12)
      vertices.push(v);
  }
  if (vertices.length < 2) return new THREE.BufferGeometry();
  class Polyline extends THREE.Curve {
    getPoint(t, target = new THREE.Vector3()) {
      const scaled = Math.max(0, Math.min(1, t)) * (vertices.length - 1);
      const i = Math.min(vertices.length - 2, Math.floor(scaled));
      return target.copy(vertices[i]).lerp(vertices[i + 1], scaled - i);
    }
  }
  return new THREE.TubeGeometry(
    new Polyline(),
    vertices.length - 1,
    radius,
    8,
    false,
  );
}
