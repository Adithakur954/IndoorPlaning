import React, { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { AppIcon } from "../ui/AppIcon.jsx";

// Map-style navigation for the 3D view: a camera rig that lives inside the
// <Canvas> and exposes smooth zoom / rotate / tilt / pan / fit moves.
//
// Plan north is -Z (the "north" wall side is minZ). Orbit angles follow
// THREE.Spherical: theta = azimuth around +Y (0 = camera south of the target
// looking north), phi = angle from straight down (0 = top view).

const TOP_PHI = 0.0001; // straight down, but not degenerate
const DEFAULT_PHI = 0.85; // ~49 deg from vertical: the usual oblique view
const DURATION = 380; // ms per animated move
const ease = (t) => 1 - Math.pow(1 - t, 3);
const TWO_PI = Math.PI * 2;
// shortest signed angle from a to b
const angleDelta = (a, b) => {
  const d = (((b - a) % TWO_PI) + TWO_PI) % TWO_PI;
  return d > Math.PI ? d - TWO_PI : d;
};

function readPose(camera, controls) {
  const target = controls.target.clone();
  const s = new THREE.Spherical().setFromVector3(
    camera.position.clone().sub(target),
  );
  return { target, radius: s.radius, theta: s.theta, phi: s.phi };
}

export function CameraRig({ apiRef, compassRef, box, fitKey, northTheta = 0, zoom = 1, onZoom }) {
  const { camera, controls, invalidate, size } = useThree();
  const anim = useRef(null);
  const previousZoom = useRef(zoom);

  const apply = (pose) => {
    const offset = new THREE.Vector3().setFromSpherical(
      new THREE.Spherical(pose.radius, pose.phi, pose.theta),
    );
    controls.target.copy(pose.target);
    camera.position.copy(pose.target).add(offset);
    camera.lookAt(pose.target);
    controls.update();
  };

  // Start an animated move to `goal` (any subset of the pose).
  const go = (goal, duration = DURATION) => {
    if (!controls) return;
    const from = readPose(camera, controls);
    const to = {
      target: goal.target ? goal.target.clone() : from.target.clone(),
      radius: THREE.MathUtils.clamp(
        goal.radius ?? from.radius,
        controls.minDistance || 0.5,
        controls.maxDistance === Infinity ? 5000 : controls.maxDistance,
      ),
      // keep theta continuous so we rotate the short way round
      theta:
        goal.theta == null
          ? from.theta
          : from.theta + angleDelta(from.theta, goal.theta),
      phi: THREE.MathUtils.clamp(
        goal.phi ?? from.phi,
        TOP_PHI,
        controls.maxPolarAngle,
      ),
    };
    if (duration <= 0 || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      if (anim.current) controls.enableDamping = anim.current.damping;
      anim.current = null;
      apply(to);
      invalidate();
      return;
    }
    // damping would keep nudging the camera after our move; pause it
    if (anim.current == null) anim.current = { damping: controls.enableDamping };
    controls.enableDamping = false;
    anim.current = { ...anim.current, from, to, t0: performance.now(), duration };
    invalidate();
  };

  useFrame(() => {
    const a = anim.current;
    if (!a?.to || !controls) return;
    const k = ease(Math.min(1, (performance.now() - a.t0) / a.duration));
    apply({
      target: a.from.target.clone().lerp(a.to.target, k),
      radius: a.from.radius + (a.to.radius - a.from.radius) * k,
      theta: a.from.theta + (a.to.theta - a.from.theta) * k,
      phi: a.from.phi + (a.to.phi - a.from.phi) * k,
    });
    if (k < 1) invalidate();
    else {
      controls.enableDamping = a.damping;
      anim.current = null;
    }
  });

  const fitPose = (theta = northTheta, phi = DEFAULT_PHI) => {
    if (!box) return null;
    const target = new THREE.Vector3((box.minX + box.maxX) / 2, ((box.minY ?? 0) + (box.maxY ?? 0)) / 2, (box.minZ + box.maxZ) / 2);
    const back = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
    const right = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
    const up = new THREE.Vector3().crossVectors(back, right);
    const vertical = Math.tan(THREE.MathUtils.degToRad(camera.fov || 45) / 2);
    const horizontal = vertical * Math.max(1, size.width) / Math.max(1, size.height);
    let radius = 1;
    for (const x of [box.minX, box.maxX]) for (const y of [box.minY ?? 0, box.maxY ?? 0]) for (const z of [box.minZ, box.maxZ]) {
      const corner = new THREE.Vector3(x, y, z).sub(target);
      const extent = Math.max(Math.abs(corner.dot(right)) / horizontal, Math.abs(corner.dot(up)) / vertical);
      radius = Math.max(radius, corner.dot(back) + extent * 1.12 + 0.75);
    }
    return { target, radius, theta, phi };
  };

  // Frame the floor when the view opens or the floor changes.
  useEffect(() => {
    if (!controls) return;
    const pose = fitPose();
    if (pose) go({ ...pose, radius: pose.radius / Math.max(0.25, zoom) }, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controls, fitKey]);

  // The workspace zoom control is shared with the 2D plan. Apply its relative
  // change to the current camera distance so it also works in 3D and split view.
  useEffect(() => {
    const previous = previousZoom.current;
    previousZoom.current = zoom;
    if (!controls || !Number.isFinite(zoom) || zoom <= 0 || previous === zoom) return;
    const { radius } = readPose(camera, controls);
    go({ radius: radius * previous / zoom }, 180);
    // go reads the current camera and controls; this effect runs only when the
    // shared zoom value changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controls, camera, zoom]);

  // Keep the compass (heading + tilt) in sync with the camera, without
  // re-rendering React.
  useEffect(() => {
    if (!controls || !compassRef) return;
    const sync = () => {
      const el = compassRef.current;
      if (!el) return;
      const { theta, phi } = readPose(camera, controls);
      const angle = theta - northTheta;
      const heading = Math.round(((-THREE.MathUtils.radToDeg(angle) % 360) + 360) % 360) % 360;
      const tilt = Math.round(THREE.MathUtils.radToDeg(phi));
      el.querySelector("svg").style.transform = `rotate(${angle}rad)`;
      el.title = `Facing ${heading}° from north, tilted ${tilt}° from top view. Click to face north.`;
    };
    sync();
    controls.addEventListener("change", sync);
    return () => controls.removeEventListener("change", sync);
  }, [controls, camera, compassRef, northTheta]);

  useEffect(() => {
    if (!controls) return;
    const stop = () => {
      if (anim.current) controls.enableDamping = anim.current.damping;
      anim.current = null;
    };
    controls.addEventListener("start", stop);
    return () => { controls.removeEventListener("start", stop); stop(); };
  }, [controls]);

  // The API the DOM controls call.
  useEffect(() => {
    if (!controls) return;
    apiRef.current = {
      zoom: (factor) => {
        if (onZoom) onZoom(Math.max(0.25, Math.min(4, zoom / factor)));
        else go({ radius: readPose(camera, controls).radius * factor });
      },
      rotate: (deg) =>
        go({ theta: readPose(camera, controls).theta + THREE.MathUtils.degToRad(deg) }),
      tilt: (deg) =>
        go({ phi: readPose(camera, controls).phi + THREE.MathUtils.degToRad(deg) }),
      north: () => go({ theta: northTheta }),
      top: () => go({ phi: TOP_PHI }),
      perspective: () => go({ phi: DEFAULT_PHI }),
      fit: () => {
        const { theta, phi } = readPose(camera, controls);
        const pose = fitPose(theta, phi);
        if (pose) go(pose);
      },
      reset: () => go(fitPose() || { target: new THREE.Vector3(), radius: 35, theta: northTheta, phi: DEFAULT_PHI }),
      // pan relative to the screen: dx right, dy up, in fractions of the view
      pan: (dx, dy) => {
        const { target, radius, theta } = readPose(camera, controls);
        const right = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
        const forward = new THREE.Vector3(-Math.sin(theta), 0, -Math.cos(theta));
        const step = radius * 0.6;
        go({
          target: target
            .add(right.multiplyScalar(dx * step))
            .add(forward.multiplyScalar(dy * step)),
        }, 220);
      },
    };
    return () => {
      apiRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controls, camera, box, size.width, size.height, northTheta, onZoom, zoom]);

  return null;
}

const buttonStyle = "grid size-7 place-items-center rounded-control border-0 bg-transparent p-0 text-text-secondary hover:bg-app hover:text-primary focus-visible:outline-2 focus-visible:outline-primary";

export function NavControls({ apiRef, compassRef, stackMode }) {
  const call = (name, ...args) => apiRef.current?.[name]?.(...args);
  const button = (label, icon, action, ...args) => (
    <button type="button" className={buttonStyle} title={label} aria-label={label} onClick={() => call(action, ...args)}>
      <AppIcon name={icon} size={16} />
    </button>
  );
  return (
    <div className="absolute bottom-3 right-3 z-10 grid gap-1 rounded-card border border-border bg-panel p-1 shadow-popover"
      role="group" aria-label="3D camera navigation" onPointerDown={(event) => event.stopPropagation()}>
      <div className="grid grid-cols-3 place-items-center gap-0.5">
        {button("Rotate anticlockwise", "rotateLeft", "rotate", -15)}
        {button("Pan up", "arrowUp", "pan", 0, 0.2)}
        {button("Rotate clockwise", "rotateRight", "rotate", 15)}
        {button("Pan left", "arrowLeft", "pan", -0.2, 0)}
        <button type="button" ref={compassRef} className={buttonStyle}
          aria-label="Reset north orientation" title="Reset north orientation" onClick={() => call("north")}>
          <svg viewBox="-20 -20 40 40" width="27" height="27" aria-hidden="true">
            <path d="M0 -12 L5 0 L-5 0 Z" fill="#b42318" />
            <path d="M0 13 L5 0 L-5 0 Z" fill="#748780" />
            <text y="-13" textAnchor="middle" fontSize="8" fontWeight="700" fill="#b42318">N</text>
          </svg>
        </button>
        {button("Pan right", "arrowRight", "pan", 0.2, 0)}
        {button("Tilt towards top view", "chevronUp", "tilt", -10)}
        {button("Pan down", "arrowDown", "pan", 0, -0.2)}
        {button("Tilt towards side view", "chevronDown", "tilt", 10)}
      </div>
      <div className="grid grid-cols-3 place-items-center gap-0.5 border-t border-border-soft pt-1">
        {button("Zoom in", "zoomIn", "zoom", 0.8)}
        {button("Zoom out", "zoomOut", "zoom", 1.25)}
        {button(stackMode === "floor" ? "Fit selected floor" : "Fit building", "fit", "fit")}
        {button("Top view", "grid", "top")}
        {button("Perspective 3D view", "projects", "perspective")}
        {button("Reset camera", "undo", "reset")}
      </div>
    </div>
  );
}

// Keyboard shortcuts while the 3D view has focus.
export function navKeyHandler(apiRef) {
  return (e) => {
    const api = apiRef.current;
    if (!api || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    const k = e.key;
    let handled = true;
    if (k === "+" || k === "=") api.zoom(0.8);
    else if (k === "-" || k === "_") api.zoom(1.25);
    else if (k === "n" || k === "N") api.north();
    else if (k === "f" || k === "F") api.fit();
    else if (k.startsWith("Arrow") && e.shiftKey) {
      if (k === "ArrowLeft") api.rotate(-15);
      else if (k === "ArrowRight") api.rotate(15);
      else if (k === "ArrowUp") api.tilt(-10);
      else api.tilt(10);
    } else if (k === "ArrowLeft") api.pan(-0.25, 0);
    else if (k === "ArrowRight") api.pan(0.25, 0);
    else if (k === "ArrowUp") api.pan(0, 0.25);
    else if (k === "ArrowDown") api.pan(0, -0.25);
    else handled = false;
    if (handled) e.preventDefault();
  };
}
