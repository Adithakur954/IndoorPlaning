import React, { useEffect, useMemo, useRef, useState } from "react";
import { Html } from "@react-three/drei";
import { wifiPredictionProbe } from "../../infra/wifi/predictionProbe.js";
import * as THREE from "three";
import { canvasFromHeatmap, heatmapCanvas, interpolateHeatmap, rangesColorFn } from "../../utils/heatmapImage.js";

const OPACITY = 0.7;

// Callers must pass stable `cells`, `rooms` and `ranges` (memoised), or the
// image is rebuilt on every render.
// The Wi-Fi map is drawn in a worker. While a new image is being drawn (a wall
// was edited, a new run came in) the last one stays on screen, so the map never
// goes blank between the two; `holdKey` (the floor) says when the last image no
// longer applies and must not be shown in the meantime.
function useHeatmap(cells, rooms, ranges, pxPerM, asyncWifi, holdKey) {
  const [result, setResult] = useState(null);
  const request = useMemo(() => ({ cells, rooms, ranges, pxPerM }), [cells, rooms, ranges, pxPerM]);
  useEffect(() => {
    if (!asyncWifi || !cells.length || !ranges?.length) return undefined;
    let worker;
    let timer;
    const finish = (image) => setResult({ request, holdKey, heat: canvasFromHeatmap(image, rooms, { blur: false }) });
    const fallback = () => {
      worker?.terminate();
      timer = setTimeout(() => finish(interpolateHeatmap(cells, rangesColorFn(ranges), pxPerM, 2048, true)), 0);
    };
    try {
      worker = new Worker(new URL("../../utils/wifiHeatmapWorker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => { finish(data); worker.terminate(); };
      worker.onerror = fallback;
      worker.postMessage({ cells, ranges, pxPerM });
    } catch {
      fallback();
    }
    return () => {
      worker?.terminate();
      clearTimeout(timer);
    };
  }, [request, asyncWifi]); // eslint-disable-line react-hooks/exhaustive-deps
  const immediate = useMemo(
    () => !asyncWifi && cells.length && ranges?.length ? heatmapCanvas(cells, rooms, ranges, pxPerM) : null,
    [request, asyncWifi],
  );
  if (!asyncWifi) return immediate;
  if (!cells.length || !ranges?.length) return null; // nothing to show (cleared, no AP left)
  return result && result.holdKey === holdKey ? result.heat : null;
}

export function Heatmap2D({ cells, rooms, ranges, opacity = OPACITY, asyncWifi = false, holdKey }) {
  const heat = useHeatmap(cells, rooms, ranges, undefined, asyncWifi, holdKey);
  // the image shown and its object URL; a new one replaces it only once it is
  // encoded, and the old URL is freed after that (never while it is on screen)
  const [blobImage, setBlobImage] = useState(null);
  const lastUrl = useRef(null);
  const legacyUrl = useMemo(() => asyncWifi ? null : heat?.canvas.toDataURL(), [heat, asyncWifi]);
  useEffect(() => {
    if (!asyncWifi || !heat) return undefined;
    let cancelled = false;
    heat.canvas.toBlob((blob) => {
      if (cancelled || !blob) return;
      const url = URL.createObjectURL(blob);
      const old = lastUrl.current;
      lastUrl.current = url;
      setBlobImage({ heat, holdKey, url });
      if (old) setTimeout(() => URL.revokeObjectURL(old), 1000); // after the new image is on screen
    });
    return () => {
      cancelled = true;
    };
  }, [heat, asyncWifi]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => lastUrl.current && URL.revokeObjectURL(lastUrl.current), []);
  const shown = asyncWifi
    ? heat && blobImage?.holdKey === holdKey ? blobImage : null
    : heat && legacyUrl ? { heat, url: legacyUrl } : null;
  if (!shown) return null;
  return (
    <image
      href={shown.url}
      x={shown.heat.x}
      y={shown.heat.z}
      width={shown.heat.widthM}
      height={shown.heat.heightM}
      opacity={opacity}
      preserveAspectRatio="none"
      pointerEvents="none"
    />
  );
}

export function Heatmap3D({
  cells,
  rooms,
  ranges,
  y = 0.015,
  opacity = OPACITY,
  pxPerM,
  maxAnisotropy = 1,
  wifiProbeMetric = null,
  asyncWifi = false,
  holdKey,
}) {
  const heat = useHeatmap(cells, rooms, ranges, pxPerM, asyncWifi, holdKey);
  const [hover, setHover] = useState(null);
  const probe = useMemo(() => wifiProbeMetric ? wifiPredictionProbe(cells, rooms, wifiProbeMetric) : null,
    [cells, rooms, wifiProbeMetric]);
  const onProbeMove = (event) => {
    const pointer = event.nativeEvent || event;
    if (pointer.buttons || pointer.ctrlKey || pointer.pointerType === "touch") {
      setHover(null);
      return;
    }
    const sample = probe(event.point.x, event.point.z);
    setHover((previous) => {
      if (!sample) return null;
      return previous?.sample === sample ? previous : { probe, sample };
    });
  };
  const texture = useMemo(() => {
    if (!heat) return null;
    const t = new THREE.CanvasTexture(heat.canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = maxAnisotropy; // keeps the map sharp at grazing angles
    return t;
  }, [heat, maxAnisotropy]);
  // Free the GPU copy when the map is replaced or removed.
  useEffect(() => () => texture?.dispose(), [texture]);
  if (!heat) return null;
  return (
    // Drawn after the floors and pulled towards the camera in the depth test (polygon offset): it lies only
    // 1.5 cm above the room floors, and on a large building seen from far away the depth buffer cannot tell 1.5 cm
    // apart, so without this the floor and the map took turns at every pixel while the view moved (flicker).
    // The offset scales with the depth precision itself, so it works at any distance; walls still hide it.
    <>
      <mesh
        onPointerMove={probe ? onProbeMove : undefined}
        onPointerOut={probe ? () => setHover(null) : undefined}
        onPointerDown={probe ? () => setHover(null) : undefined}
        onWheel={probe ? () => setHover(null) : undefined}
        position={[heat.x + heat.widthM / 2, y, heat.z + heat.heightM / 2]}
        rotation={[-Math.PI / 2, 0, 0]}
        renderOrder={2}
      >
        <planeGeometry args={[heat.widthM, heat.heightM]} />
        <meshBasicMaterial
          map={texture}
          transparent
          opacity={opacity}
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-16}
          polygonOffsetUnits={-64}
        />
      </mesh>
      {probe && hover?.probe === probe && (
        <Html position={[hover.sample.x, y + 0.16, hover.sample.z]} center style={{ pointerEvents: "none" }}>
          <div className="prediction-tooltip wifi-prediction-tooltip-3d">{hover.sample.text}</div>
        </Html>
      )}
    </>
  );
}
