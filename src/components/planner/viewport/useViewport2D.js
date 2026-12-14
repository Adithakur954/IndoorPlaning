import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { VIEWPORT_SETTLE_MS, ZOOM_PREVIEW_EVENT } from "./viewportConstants.js";
import {
  clampPan,
  clampZoom,
  fractionsAtWorldPoint,
  normalizeWheelDelta,
  viewportBox,
  viewBoxString,
  zoomAroundFraction,
  zoomFromWheel,
} from "./viewportMath.js";

const samePan = (a, b) => a.x === b.x && a.z === b.z;

/** High-frequency 2D camera control. Camera movement writes only the SVG viewBox;
 * project and React state are synchronized once navigation settles. */
export function useViewport2D({ svgRef, bounds, zoom: propZoom = 1, onZoom, onZoomCommit = onZoom, floorId }) {
  const [pan, setPanState] = useState({ x: 0, z: 0 });
  const viewport = useRef(null);
  if (!viewport.current) viewport.current = { zoom: clampZoom(propZoom), pan: { x: 0, z: 0 } };

  const boundsRef = useRef(bounds);
  const onZoomRef = useRef(onZoom);
  const onZoomCommitRef = useRef(onZoomCommit);
  boundsRef.current = bounds;
  onZoomRef.current = onZoom;
  onZoomCommitRef.current = onZoomCommit;

  const wheelDelta = useRef(0);
  const wheelAnchor = useRef(null);
  const wheelFrame = useRef(0);
  const panFrame = useRef(0);
  const settleTimer = useRef(0);
  const panDrag = useRef(null);
  const previousInputs = useRef({ floorId, zoom: propZoom, ...bounds });

  const applyCamera = useCallback((next, publishZoom = true) => {
    const safeZoom = clampZoom(next.zoom);
    const safePan = clampPan(boundsRef.current, safeZoom, next.pan);
    viewport.current = { zoom: safeZoom, pan: safePan };
    const svg = svgRef.current;
    if (svg) svg.setAttribute("viewBox", viewBoxString(viewportBox(boundsRef.current, safeZoom, safePan)));
    if (publishZoom && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(ZOOM_PREVIEW_EVENT, { detail: { zoom: safeZoom } }));
    }
    return viewport.current;
  }, [svgRef]);

  const flushWheel = useCallback(() => {
    wheelFrame.current = 0;
    const delta = wheelDelta.current;
    const anchor = wheelAnchor.current;
    wheelDelta.current = 0;
    if (!delta || !anchor) return;

    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM?.();
    if (!svg || !matrix) return;

    const current = viewport.current;
    const currentBox = viewportBox(boundsRef.current, current.zoom, current.pan);
    const screenPoint = svg.createSVGPoint();
    screenPoint.x = anchor.x;
    screenPoint.y = anchor.y;
    const worldPoint = screenPoint.matrixTransform(matrix.inverse());
    const fraction = fractionsAtWorldPoint(currentBox, worldPoint.x, worldPoint.y);
    const nextZoom = zoomFromWheel(current.zoom, delta);
    const nextPan = zoomAroundFraction(boundsRef.current, current.zoom, nextZoom, current.pan, fraction);
    applyCamera({ zoom: nextZoom, pan: nextPan });
  }, [applyCamera, svgRef]);

  const commitCamera = useCallback(() => {
    if (wheelFrame.current) {
      cancelAnimationFrame(wheelFrame.current);
      flushWheel();
    }
    clearTimeout(settleTimer.current);
    settleTimer.current = 0;
    // Re-render once after the live viewBox animation so edit handles and hit
    // areas, which depend on screen scale, catch up with the settled camera.
    setPanState(viewport.current.pan);
    onZoomCommitRef.current?.(viewport.current.zoom);
  }, [flushWheel]);

  const handleWheel = useCallback((event) => {
    event.preventDefault();
    const svg = svgRef.current;
    const delta = normalizeWheelDelta(event.deltaY, event.deltaMode, svg?.clientHeight || 800);
    if (!delta) return;
    wheelDelta.current += delta;
    wheelAnchor.current = { x: event.clientX, y: event.clientY };
    if (!wheelFrame.current) wheelFrame.current = requestAnimationFrame(flushWheel);
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(commitCamera, VIEWPORT_SETTLE_MS);
  }, [commitCamera, flushWheel, svgRef]);

  const beginPan = useCallback((event) => {
    if (!(event.button === 1 || (event.ctrlKey && event.button === 0))) return false;
    const svg = svgRef.current;
    const inverse = svg?.getScreenCTM?.()?.inverse();
    if (!inverse) return false;
    event.preventDefault();
    event.stopPropagation();
    panDrag.current = {
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      origin: { ...viewport.current.pan },
      unitXPerPixel: inverse.a,
      unitYPerPixel: inverse.d,
    };
    return true;
  }, [svgRef]);

  const flushPan = useCallback(() => {
    panFrame.current = 0;
    const drag = panDrag.current;
    if (!drag) return;
    const nextPan = clampPan(boundsRef.current, viewport.current.zoom, {
      x: drag.origin.x - (drag.lastX - drag.startX) * drag.unitXPerPixel,
      z: drag.origin.z - (drag.lastY - drag.startY) * drag.unitYPerPixel,
    });
    if (!samePan(nextPan, viewport.current.pan)) {
      applyCamera({ zoom: viewport.current.zoom, pan: nextPan }, false);
    }
  }, [applyCamera]);

  const movePan = useCallback((event) => {
    const drag = panDrag.current;
    if (!drag) return false;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    if (!panFrame.current) panFrame.current = requestAnimationFrame(flushPan);
    return true;
  }, [flushPan]);

  const endPan = useCallback((event) => {
    const drag = panDrag.current;
    if (!drag) return false;
    if (event?.type !== "pointercancel" && Number.isFinite(event?.clientX)) {
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
    }
    if (panFrame.current) cancelAnimationFrame(panFrame.current);
    flushPan();
    panDrag.current = null;
    if (event && svgRef.current?.hasPointerCapture?.(event.pointerId)) {
      svgRef.current.releasePointerCapture(event.pointerId);
    }
    return true;
  }, [flushPan, svgRef]);

  const setPan = useCallback((nextOrUpdate) => {
    const current = viewport.current;
    const next = typeof nextOrUpdate === "function" ? nextOrUpdate(current.pan) : nextOrUpdate;
    const applied = applyCamera({ zoom: current.zoom, pan: next }, false);
    setPanState(applied.pan);
  }, [applyCamera]);

  useLayoutEffect(() => {
    const old = previousInputs.current;
    const boundsChanged = old.minX !== bounds.minX || old.minZ !== bounds.minZ || old.width !== bounds.width || old.height !== bounds.height;
    if (old.floorId !== floorId) {
      wheelDelta.current = 0;
      wheelAnchor.current = null;
      if (wheelFrame.current) cancelAnimationFrame(wheelFrame.current);
      if (panFrame.current) cancelAnimationFrame(panFrame.current);
      clearTimeout(settleTimer.current);
      wheelFrame.current = panFrame.current = settleTimer.current = 0;
      panDrag.current = null;
      const reset = applyCamera({ zoom: 1, pan: { x: 0, z: 0 } });
      setPanState(reset.pan);
      onZoomRef.current?.(1);
    } else if (old.zoom !== propZoom) {
      const current = viewport.current;
      const nextZoom = clampZoom(propZoom);
      if (current.zoom !== nextZoom) {
        const nextPan = nextZoom === 1
          ? { x: 0, z: 0 }
          : zoomAroundFraction(boundsRef.current, current.zoom, nextZoom, current.pan);
        const applied = applyCamera({ zoom: nextZoom, pan: nextPan });
        setPanState(applied.pan);
      }
    } else if (boundsChanged) {
      const current = viewport.current;
      const nextPan = clampPan(boundsRef.current, current.zoom, current.pan);
      const applied = applyCamera({ zoom: current.zoom, pan: nextPan }, false);
      if (!samePan(applied.pan, pan)) setPanState(applied.pan);
    }
    previousInputs.current = { floorId, zoom: propZoom, ...bounds };
  }, [applyCamera, bounds.height, bounds.minX, bounds.minZ, bounds.width, floorId, pan, propZoom]);

  useEffect(() => () => {
    if (wheelFrame.current) cancelAnimationFrame(wheelFrame.current);
    if (panFrame.current) cancelAnimationFrame(panFrame.current);
    clearTimeout(settleTimer.current);
  }, []);

  return {
    zoom: viewport.current.zoom,
    pan: viewport.current.pan,
    viewBox: viewBoxString(viewportBox(bounds, viewport.current.zoom, viewport.current.pan)),
    handleWheel,
    beginPan,
    movePan,
    endPan,
    isPanning: () => Boolean(panDrag.current),
    setPan,
  };
}
