import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

let closeActivePopover = null;

/** Compact, viewport-positioned context for supplementary interface guidance. */
export default function InfoPopover({
  title,
  description,
  children,
  placement = "bottom",
  maxWidth = 280,
  ariaLabel,
  className = "",
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: -1000, left: -1000 });
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelId = useId();

  const dismiss = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (closeActivePopover === dismiss) closeActivePopover = null;
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  const reposition = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const anchor = trigger.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const margin = 8;
    const gap = 8;
    let left = placement === "left" ? anchor.left - bounds.width - gap : placement === "right" ? anchor.right + gap : anchor.left + (anchor.width - bounds.width) / 2;
    let top = placement === "top" ? anchor.top - bounds.height - gap : anchor.bottom + gap;
    if (placement !== "top" && placement !== "bottom" && (left + bounds.width > window.innerWidth - margin || left < margin)) {
      top = anchor.bottom + gap;
      left = anchor.left + (anchor.width - bounds.width) / 2;
    }
    if (top + bounds.height > window.innerHeight - margin && anchor.top - bounds.height - gap >= margin) top = anchor.top - bounds.height - gap;
    if (top < margin) top = Math.min(window.innerHeight - bounds.height - margin, anchor.bottom + gap);
    left = Math.max(margin, Math.min(left, window.innerWidth - bounds.width - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - bounds.height - margin));
    setPosition({ top, left });
  }, [placement]);

  useEffect(() => {
    if (!open) return undefined;
    closeActivePopover?.();
    closeActivePopover = dismiss;
    reposition();
    const onPointerDown = (event) => {
      if (!triggerRef.current?.contains(event.target) && !panelRef.current?.contains(event.target)) dismiss(false);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    if (panelRef.current) observer?.observe(panelRef.current);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      observer?.disconnect();
      if (closeActivePopover === dismiss) closeActivePopover = null;
    };
  }, [open, dismiss, reposition]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`info-popover-trigger inline-flex size-6 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0 text-text transition-colors hover:bg-app focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus ${className}`}
        style={{ color: "var(--color-text)" }}
        aria-label={ariaLabel || (title ? `About ${title}` : "More information")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (open) dismiss(false);
          else {
            closeActivePopover?.();
            setOpen(true);
          }
        }}
      >
        <span aria-hidden="true" className="inline-flex size-4 items-center justify-center rounded-full border border-current text-[11px] font-bold leading-none">i</span>
      </button>
      {open && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={title || ariaLabel || "Additional information"}
          className="fixed z-[10000] max-h-[min(70vh,32rem)] overflow-y-auto rounded-card border border-border-soft bg-panel p-3 text-ui-sm text-text shadow-dialog"
          style={{ top: position.top, left: position.left, width: `min(${typeof maxWidth === "number" ? `${maxWidth}px` : maxWidth}, calc(100vw - 16px))` }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {title && <h3 className="m-0 mb-1 text-ui-sm font-bold text-text">{title}</h3>}
          {description && <div className="whitespace-normal break-words text-ui-xs font-normal leading-snug text-text-secondary">{description}</div>}
          {children}
        </div>,
        document.body,
      )}
    </>
  );
}
