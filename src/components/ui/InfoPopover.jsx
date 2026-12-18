import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

let closeActivePopover = null;

export function closeInfoPopover() {
  closeActivePopover?.();
}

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
  const [portalTarget, setPortalTarget] = useState(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const panelId = useId();

  const dismiss = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (closeActivePopover === dismiss) closeActivePopover = null;
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, []);

  const reposition = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = panelRef.current;
    if (!trigger || !panel) return;
    const anchor = trigger.getBoundingClientRect();
    const bounds = panel.getBoundingClientRect();
    const dialog = trigger.closest("dialog[open]");
    const overlay = dialog?.querySelector("[data-dialog-overlay-root]");
    const target = overlay || dialog || document.body;
    const targetRect = target === document.body
      ? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight }
      : target.getBoundingClientRect();
    const margin = 8;
    const gap = 8;
    const minX = targetRect.left + margin;
    const maxX = targetRect.right - margin;
    const minY = targetRect.top + margin;
    const maxY = targetRect.bottom - margin;
    let left = placement === "left" ? anchor.left - bounds.width - gap : placement === "right" ? anchor.right + gap : anchor.left + (anchor.width - bounds.width) / 2;
    let top = placement === "top" ? anchor.top - bounds.height - gap : anchor.bottom + gap;
    if (placement !== "top" && placement !== "bottom" && (left + bounds.width > maxX || left < minX)) {
      top = anchor.bottom + gap;
      left = anchor.left + (anchor.width - bounds.width) / 2;
    }
    if (top + bounds.height > maxY && anchor.top - bounds.height - gap >= minY) top = anchor.top - bounds.height - gap;
    if (top < minY) top = Math.min(maxY - bounds.height, anchor.bottom + gap);
    left = Math.max(minX, Math.min(left, maxX - bounds.width));
    top = Math.max(minY, Math.min(top, maxY - bounds.height));
    if (target === document.body) setPosition({ top, left, dialog: false, width: null });
    else {
      // getBoundingClientRect includes ancestor scrolling and transforms. Convert
      // the resulting viewport point back into the overlay's local CSS pixels.
      const scaleX = targetRect.width ? target.offsetWidth / targetRect.width : 1;
      const scaleY = targetRect.height ? target.offsetHeight / targetRect.height : 1;
      setPosition({ top: (top - targetRect.top) * scaleY, left: (left - targetRect.left) * scaleX, dialog: true, width: Math.max(120, Math.min(maxWidth, targetRect.width - margin * 2)) });
    }
  }, [placement]);

  useEffect(() => {
    if (!open) return undefined;
    closeActivePopover?.();
    closeActivePopover = dismiss;
    reposition();
    const dialog = triggerRef.current?.closest("dialog[open]");
    const onDialogClose = () => dismiss(false);
    dialog?.addEventListener("close", onDialogClose);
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
      dialog?.removeEventListener("close", onDialogClose);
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
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            event.stopPropagation();
            dismiss(true);
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (open) dismiss(false);
          else {
            closeActivePopover?.();
            const dialog = triggerRef.current?.closest("dialog[open]");
            setPortalTarget(dialog?.querySelector("[data-dialog-overlay-root]") || dialog || document.body);
            setOpen(true);
          }
        }}
      >
        <span aria-hidden="true" className="inline-flex size-4 items-center justify-center rounded-full border border-current text-[11px] font-bold leading-none">i</span>
      </button>
      {open && portalTarget && createPortal(
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={title || ariaLabel || "Additional information"}
          className={`${position.dialog ? "absolute pointer-events-auto" : "fixed"} z-[10000] max-h-[min(70vh,32rem)] overflow-y-auto rounded-card border border-border-soft bg-panel p-3 text-ui-sm text-text shadow-dialog`}
          style={{ top: position.top, left: position.left, width: position.dialog ? `${position.width}px` : `min(${typeof maxWidth === "number" ? `${maxWidth}px` : maxWidth}, calc(100vw - 16px))`, maxHeight: position.dialog ? "min(70vh,32rem,calc(100% - 16px))" : undefined }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {title && <h3 className="m-0 mb-1 text-ui-sm font-bold text-text">{title}</h3>}
          {description && <div className="whitespace-normal break-words text-ui-xs font-normal leading-snug text-text-secondary">{description}</div>}
          {children}
        </div>,
        portalTarget,
      )}
    </>
  );
}
