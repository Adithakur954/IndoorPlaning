import React, { useEffect, useId, useRef } from "react";
import { AppIcon } from "./AppIcon.jsx";
import InfoPopover from "./InfoPopover.jsx";

const cx = (...names) => names.filter(Boolean).join(" ");

const buttonVariants = {
  primary:
    "border-primary bg-primary text-white hover:border-primary-hover hover:bg-primary-hover",
  secondary: "border-border bg-panel text-secondary hover:bg-app",
  outline: "border-border bg-transparent text-secondary hover:bg-app",
  ghost:
    "border-transparent bg-transparent text-secondary hover:border-border-soft hover:bg-app",
  danger: "border-error bg-panel text-error hover:bg-error-soft",
};

const buttonSizes = {
  default: "min-h-9 px-3 py-2 text-ui-base",
  sm: "min-h-7 px-2 py-1 text-ui-xs",
  icon: "size-8 p-0 text-ui-base",
};

export const Button = React.forwardRef(function Button(
  {
    type = "button",
    variant = "secondary",
    size = "default",
    loading = false,
    className,
    disabled,
    children,
    ...props
  },
  ref,
) {
  return (
    <button
      {...props}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-ui-1 rounded-control border font-semibold transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:pointer-events-none disabled:opacity-50",
        buttonVariants[variant] || buttonVariants.secondary,
        buttonSizes[size] || buttonSizes.default,
        className,
      )}
    >
      {loading && (
        <span
          className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent"
          aria-hidden="true"
        />
      )}
      {children}
    </button>
  );
});

export function IconButton({
  label,
  variant = "ghost",
  className,
  title,
  ...props
}) {
  return (
    <Button
      {...props}
      variant={variant}
      size="icon"
      aria-label={label}
      title={title || label}
      className={className}
    />
  );
}

const controlClass =
  "h-[30px] w-full min-w-0 rounded-control border border-border bg-panel px-2 py-0 text-ui-base font-normal text-text placeholder:text-muted focus-visible:border-focus focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus";

export function Input({ className, ...props }) {
  return <input {...props} className={cx(controlClass, className)} />;
}

export function Select({ className, children, ...props }) {
  return (
    <select {...props} className={cx(controlClass, className)}>
      {children}
    </select>
  );
}

export function Textarea({ className, ...props }) {
  return (
    <textarea
      {...props}
      className={cx(
        "min-h-16 w-full resize-y rounded-control border border-border bg-panel px-2 py-1.5 text-ui-base font-normal text-text placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
        className,
      )}
    />
  );
}

export function Checkbox({ className, ...props }) {
  return (
    <input
      {...props}
      type="checkbox"
      className={cx(
        "size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        className,
      )}
    />
  );
}

const badgeVariants = {
  neutral: "bg-disabled text-text-secondary",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning-strong",
  error: "bg-error-soft text-error-strong",
};

export function Badge({ variant = "neutral", className, children, ...props }) {
  return (
    <span
      {...props}
      className={cx(
        "inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-ui-xs font-semibold leading-tight",
        badgeVariants[variant] || badgeVariants.neutral,
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Card({ className, children, ...props }) {
  return (
    <section
      {...props}
      className={cx(
        "rounded-card border border-border-soft bg-panel",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  className,
  labelledBy,
  onRequestClose,
  stableLayout = false,
}) {
  const ref = useRef(null);
  const openRef = useRef(open);
  const closeRequestRef = useRef(onRequestClose || onClose);
  const closingFromState = useRef(false);
  const returnFocus = useRef(null);
  const generatedId = useId();
  const titleId = labelledBy || `${generatedId}-title`;
  openRef.current = open;
  closeRequestRef.current = onRequestClose || onClose;

  const requestClose = () => closeRequestRef.current?.();
  const restoreFocus = () => {
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target?.isConnected) requestAnimationFrame(() => target.focus?.({ preventScroll: true }));
  };

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (open && !element.open) {
      returnFocus.current = document.activeElement;
      element.showModal();
    } else if (!open && element.open) {
      closingFromState.current = true;
      element.close();
    }
  }, [open]);

  useEffect(() => () => {
    const element = ref.current;
    if (element?.open) {
      closingFromState.current = true;
      element.close();
    }
    restoreFocus();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
      onClose={() => {
        if (closingFromState.current) closingFromState.current = false;
        else if (openRef.current) requestClose();
        restoreFocus();
      }}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      className={cx(
        "fixed left-1/2 top-1/2 m-0 w-[min(720px,calc(100vw-2rem))] max-w-none max-h-[calc(100dvh-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-dialog border border-border-soft bg-panel p-0 text-text shadow-dialog backdrop:bg-overlay",
        stableLayout && "h-[min(760px,calc(100dvh-2rem))] flex-col open:flex",
        className,
      )}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border-soft bg-app px-4 py-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-ui-lg font-bold text-text">
            {title}
          </h2>
          {description && (
            <p className="m-0 mt-1 text-ui-sm text-text-secondary">
              {description}
            </p>
          )}
        </div>
        <IconButton label="Close dialog" onClick={requestClose}>
          <AppIcon name="close" size={16} />
        </IconButton>
      </header>
        <div className={cx(stableLayout ? "min-h-0 flex-1 overflow-hidden p-4" : "max-h-[calc(88vh-7rem)] overflow-auto p-4")} data-dialog-content>
        {children}
      </div>
      {footer && (
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border-soft bg-app px-4 py-3">
          {footer}
        </footer>
      )}
      <div data-dialog-overlay-root className="pointer-events-none absolute inset-0 z-[100] overflow-visible" aria-live="off" />
    </dialog>
  );
}

export function Tooltip({ label, children }) {
  const id = useId();
  return (
    <span className="group relative inline-flex" aria-describedby={id}>
      {children}
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded-control bg-text px-2 py-1 text-ui-xs text-white shadow-popover group-hover:block group-focus-within:block"
      >
        {label}
      </span>
    </span>
  );
}

export function SectionHeader({ title, description, action, className }) {
  return (
    <div className={cx("flex items-center justify-between gap-3", className)}>
      <div className="flex min-w-0 items-center gap-1">
        <h3 className="text-ui-base font-bold text-text">{title}</h3>
        {description && <InfoPopover title={typeof title === "string" ? title : undefined} description={description} />}
      </div>
      {action}
    </div>
  );
}

export function EmptyState({ title, description, action, className }) {
  return (
    <div
      className={cx(
        "grid justify-items-center gap-2 rounded-card border border-dashed border-border bg-app p-5 text-center",
        className,
      )}
    >
      <strong className="text-ui-base text-text">{title}</strong>
      {description && (
        <p className="m-0 max-w-prose text-ui-sm text-text-secondary">
          {description}
        </p>
      )}
      {action}
    </div>
  );
}
