import React, { useEffect, useState } from "react";
import { cellularProbe } from "../../infra/cellular/mapCells.js";

import { wifiPredictionProbe } from "../../infra/wifi/predictionProbe.js";

export default function PredictionTooltip({ svg, cells, areas, metric }) {
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const wifi = metric === "rssi" || metric === "snr";
    const probe = wifi ? wifiPredictionProbe(cells, areas, metric) : cellularProbe(cells, areas);
    const hide = () => setHover(null);
    const move = (event) => {
      if (event.buttons || event.ctrlKey || event.pointerType === "touch") {
        hide();
        return;
      }
      const matrix = element.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const value = probe(point.x, point.y);
      if (value === undefined) {
        hide();
        return;
      }
      const bounds = element.parentElement.getBoundingClientRect();
      setHover({
        cells, metric, value: wifi && value ? value.text : value,
        x: event.clientX - bounds.left, y: event.clientY - bounds.top,
        right: event.clientX > bounds.left + bounds.width / 2,
        bottom: event.clientY > bounds.top + bounds.height / 2,
      });
    };
    const hideEvents = ["pointerleave", "pointerdown", "pointercancel", "wheel"];
    element.addEventListener("pointermove", move);
    hideEvents.forEach((event) => element.addEventListener(event, hide, true));
    return () => {
      element.removeEventListener("pointermove", move);
      hideEvents.forEach((event) => element.removeEventListener(event, hide, true));
    };
  }, [svg, cells, areas, metric]);

  if (!hover || hover.cells !== cells || hover.metric !== metric) return null;
  const { x, y, right, bottom, value } = hover;
  return (
    <div
      className="prediction-tooltip"
      role="tooltip"
      style={{
        left: x + (right ? -12 : 12), top: y + (bottom ? -12 : 16),
        transform: `translate(${right ? "-100%" : "0"}, ${bottom ? "-100%" : "0"})`,
      }}
    >
      {typeof value === "string" ? value : Number.isFinite(value)
        ? `Predicted ${metric.toUpperCase()} ${value.toFixed(1)} ${metric === "sinr" ? "dB" : "dBm"}`
        : "No prediction"}
    </div>
  );
}
