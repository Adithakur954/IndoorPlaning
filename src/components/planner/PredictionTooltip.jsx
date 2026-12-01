import React, { useEffect, useState } from "react";
import { cellularCellLookup } from "../../infra/cellular/mapCells.js";
import { inside } from "../../utils/geometry.js";

export default function PredictionTooltip({ svg, cells, areas, metric }) {
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const cellAt = cellularCellLookup(cells);
    const excluded = areas.filter((area) => area.receiverGrid === "excluded");
    const hide = () => setHover(null);
    const move = (event) => {
      if (event.buttons || event.ctrlKey || event.pointerType === "touch") {
        hide();
        return;
      }
      const matrix = element.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      if (!areas.some((area) => inside(point.x, point.y, area)) ||
        excluded.some((area) => inside(point.x, point.y, area))) {
        hide();
        return;
      }
      const cell = cellAt(point.x, point.y);
      const bounds = element.parentElement.getBoundingClientRect();
      setHover({
        cells, metric, value: cell?.dbm ?? null,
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
      {Number.isFinite(value)
        ? `Predicted ${metric.toUpperCase()} ${value.toFixed(1)} ${metric === "sinr" ? "dB" : "dBm"}`
        : "No prediction"}
    </div>
  );
}
