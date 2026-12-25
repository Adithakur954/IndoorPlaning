// In-app replacements for window.confirm / window.alert: the browser's own
// boxes carry the page address as their title ("127.0.0.1:5173 says") and do
// not look like the app. These show the app's Dialog and return a Promise:
//
//   if (!(await askConfirm("Delete this cable?", { confirmLabel: "Delete", danger: true }))) return;
//   await showAlert("Disconnect the cables first.");
//
// The dialog renders into its own small React root, so it works from any
// component or plain function without a provider.
import React from "react";
import { createRoot } from "react-dom/client";
import { Button, Dialog } from "./Controls.jsx";

let root = null;
const queue = [];
let showing = null;

function host() {
  if (root) return root;
  const el = document.createElement("div");
  el.dataset.confirmHost = "";
  document.body.appendChild(el);
  root = createRoot(el);
  return root;
}

function ConfirmBox({ request, onAnswer }) {
  const { message, title, confirmLabel, cancelLabel, danger, alert } = request;
  return (
    <Dialog open title={title} onClose={() => onAnswer(false)} className="max-w-md!"
      footer={<>
        {!alert && <Button onClick={() => onAnswer(false)} data-confirm-cancel>{cancelLabel}</Button>}
        <Button variant={danger ? "danger" : "primary"} onClick={() => onAnswer(true)} data-confirm-ok autoFocus>
          {confirmLabel}
        </Button>
      </>}>
      <p className="m-0 whitespace-pre-line text-ui-base leading-relaxed text-text" data-confirm-message>{message}</p>
    </Dialog>
  );
}

function next() {
  if (showing || !queue.length) return;
  showing = queue.shift();
  const current = showing;
  host().render(<ConfirmBox key={current.id} request={current} onAnswer={(answer) => {
    // answered once: a close event from the closing dialog changes nothing
    if (showing !== current) return;
    const done = current;
    showing = null;
    host().render(null);
    done.resolve(done.alert ? undefined : answer);
    next();
  }} />);
}

let ids = 0;
function ask(message, options, alert) {
  // no page (tests, server render): fall back to the browser's own box if any
  if (typeof document === "undefined") {
    if (alert) { globalThis.alert?.(message); return Promise.resolve(); }
    return Promise.resolve(Boolean(globalThis.confirm?.(message)));
  }
  return new Promise((resolve) => {
    queue.push({
      id: ++ids,
      message: String(message ?? ""),
      title: options.title || (alert ? "Indoor Planner" : "Please confirm"),
      confirmLabel: options.confirmLabel || "OK",
      cancelLabel: options.cancelLabel || "Cancel",
      danger: Boolean(options.danger),
      alert,
      resolve,
    });
    next();
  });
}

/** Ask a yes / no question in the app's dialog: resolves true for OK, false for Cancel / Esc. */
export const askConfirm = (message, options = {}) => ask(message, options, false);

/** Show a message with one OK button: resolves when it is closed. */
export const showAlert = (message, options = {}) => ask(message, options, true);
