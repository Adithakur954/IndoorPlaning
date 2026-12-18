import React, { useEffect, useRef, useState } from "react";

// Two-page, in-dialog navigation. Only the active page and its outgoing page
// exist during the 250 ms transition; the dialog itself never moves.
export default function SlidingDialogPages({
  page,
  direction,
  renderPage,
  onTransitionChange,
}) {
  const [motion, setMotion] = useState(null);
  const [displayPage, setDisplayPage] = useState(page);
  const deck = useRef(null);
  const callback = useRef(onTransitionChange);
  callback.current = onTransitionChange;

  useEffect(() => {
    if (page === displayPage) return undefined;
    const from = displayPage;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduced) {
      setMotion(null);
      setDisplayPage(page);
      callback.current?.(false);
      requestAnimationFrame(() =>
        deck.current?.querySelector("[data-page-focus]")?.focus(),
      );
      return undefined;
    }
    let frame = 0;
    callback.current?.(true);
    setMotion({ from, to: page, direction, phase: "start" });
    frame = requestAnimationFrame(() =>
      setMotion((value) => (value ? { ...value, phase: "active" } : value)),
    );
    const timer = window.setTimeout(() => {
      setDisplayPage(page);
      setMotion(null);
      callback.current?.(false);
      requestAnimationFrame(() =>
        deck.current?.querySelector("[data-page-focus]")?.focus(),
      );
    }, 260);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      callback.current?.(false);
    };
  }, [page, direction, displayPage]);

  const keys = motion ? [motion.from, motion.to] : [displayPage];
  const sign = motion?.direction === "forward" ? 1 : -1;
  return (
    <div
      ref={deck}
      className="relative h-[min(65vh,640px)] min-h-[280px] overflow-hidden"
    >
      {keys.map((key) => {
        const incoming = motion?.to === key;
        const outgoing = motion?.from === key;
        const offset =
          motion?.phase === "start"
            ? incoming
              ? sign * 100
              : 0
            : outgoing
              ? sign * -100
              : 0;
        return (
          <section
            key={key}
            aria-hidden={
              outgoing && motion?.phase === "active" ? true : undefined
            }
            className="absolute inset-0 overflow-y-auto overscroll-contain"
            style={{
              transform: `translate3d(${offset}%,0,0)`,
              opacity: outgoing && motion?.phase === "active" ? 0 : 1,
              transition:
                "transform 250ms cubic-bezier(0.2, 0.75, 0.25, 1), opacity 250ms ease",
              pointerEvents: outgoing ? "none" : undefined,
            }}
          >
            {renderPage(key)}
          </section>
        );
      })}
    </div>
  );
}
