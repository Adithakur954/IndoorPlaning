import React, { useEffect, useRef, useState } from "react";

// Two-page, in-dialog navigation. The dialog shell remains fixed while the
// incoming and outgoing pages slide through the same clipped viewport.
export default function SlidingDialogPages({
  page,
  direction,
  renderPage,
  onTransitionChange,
  active = true,
}) {
  const [motion, setMotion] = useState(null);
  const [displayPage, setDisplayPage] = useState(page);
  const deck = useRef(null);
  const finishTransition = useRef(null);
  const scrollPositions = useRef(new Map());
  const callback = useRef(onTransitionChange);
  callback.current = onTransitionChange;

  useEffect(() => {
    if (!active) return undefined;
    const frame = requestAnimationFrame(() => {
      const section = deck.current?.querySelector(`[data-page-key="${displayPage}"]`);
      if (section) section.scrollTop = scrollPositions.current.get(displayPage) || 0;
      section?.querySelector("[data-page-focus]")?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [active, displayPage]);

  useEffect(() => {
    if (!active) {
      setMotion(null);
      setDisplayPage(page);
      finishTransition.current = null;
      return undefined;
    }
    if (page === displayPage) return undefined;
    const from = displayPage;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    if (reduced) {
      setMotion(null);
      setDisplayPage(page);
      callback.current?.(false);
      return undefined;
    }
    let frameOne = 0;
    let frameTwo = 0;
    let timer = 0;
    let completed = false;
    const finish = () => {
      if (completed) return;
      completed = true;
      window.clearTimeout(timer);
      setDisplayPage(page);
      setMotion(null);
      callback.current?.(false);
      finishTransition.current = null;
    };
    finishTransition.current = finish;
    callback.current?.(true);
    setMotion({ from, to: page, direction, phase: "start" });
    // Two frames ensure the offscreen page position has been laid out and
    // painted before the active transform begins.
    frameOne = requestAnimationFrame(() => {
      frameTwo = requestAnimationFrame(() => setMotion((value) => value ? { ...value, phase: "active" } : value));
    });
    timer = window.setTimeout(finish, 390);
    return () => {
      cancelAnimationFrame(frameOne);
      cancelAnimationFrame(frameTwo);
      window.clearTimeout(timer);
      if (!completed) callback.current?.(false);
      finishTransition.current = null;
    };
  }, [page, direction, displayPage, active]);

  const keys = motion ? [motion.from, motion.to] : [displayPage];
  const sign = motion?.direction === "forward" ? 1 : -1;
  return (
    <div
      ref={deck}
      className="relative h-full min-h-0 overflow-hidden"
      onTransitionEnd={(event) => {
        if (event.target.matches?.("[data-page-key]") && event.propertyName === "transform") finishTransition.current?.();
      }}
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
            data-page-key={key}
            aria-hidden={
              outgoing && motion?.phase === "active" ? true : undefined
            }
            className="absolute inset-0 overflow-y-auto overscroll-contain"
            style={{
              transform: `translate3d(${offset}%,0,0)`,
              transition: motion?.phase === "active" ? "transform 270ms cubic-bezier(0.22, 0.72, 0.24, 1)" : "none",
              pointerEvents: outgoing ? "none" : undefined,
            }}
            onScroll={(event) => scrollPositions.current.set(key, event.currentTarget.scrollTop)}
          >
            {renderPage(key)}
          </section>
        );
      })}
    </div>
  );
}
