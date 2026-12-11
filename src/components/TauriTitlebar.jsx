import React from "react";
import toolLogoSvg from "../assets/tool-logo.svg?raw";
import { AppIcon } from "./ui/AppIcon.jsx";
import { useWindowTitlebar } from "./WindowTitlebarContext.jsx";

const logo = `data:image/svg+xml;utf8,${encodeURIComponent(toolLogoSvg.replace('height="1024"', 'height="620"').replace('viewBox="0 0 512 512"', 'viewBox="0 0 512 620"'))}`;

function invoke(action) {
  const run = window.__TAURI__?.core?.invoke;
  if (typeof run === "function") void run("window_action", { action }).catch(() => {});
}

export default function TauriTitlebar() {
  const { projectName, setProjectName, saveState } = useWindowTitlebar();

  const startDragging = (event) => {
    if (event.button !== 0 || event.target.closest("button, input, a, [role='button']")) return;
    invoke("start-dragging");
  };

  return (
    <header className="tauri-titlebar" data-tauri-drag-region onPointerDown={startDragging}>
      <div className="tauri-titlebar-project" data-tauri-drag-region>
        {projectName ? (
          <>
            <label htmlFor="tauri-project-name">Project</label>
            <input
              id="tauri-project-name"
              value={projectName}
              onChange={(event) => setProjectName(event.target.value)}
              aria-label="Project name"
              title="Project name"
            />
            <span className={`tauri-save-state${saveState === "Saving…" ? " saving" : ""}`} role="status">
              <i aria-hidden="true" />{saveState}
            </span>
          </>
        ) : <span className="tauri-titlebar-section">Projects</span>}
      </div>
      <div className="tauri-titlebar-brand" data-tauri-drag-region>
        <img src={logo} alt="" draggable="false" />
        <strong>Indoor Planner</strong>
      </div>
      <div className="tauri-window-controls">
        <button type="button" aria-label="Minimize window" title="Minimize" onClick={() => invoke("minimize")}><AppIcon name="minus" size={14} /></button>
        <button type="button" aria-label="Maximize or restore window" title="Maximize or restore" onClick={() => invoke("toggle-maximize")}><AppIcon name="fit" size={12} /></button>
        <button type="button" className="tauri-window-close" aria-label="Close window" title="Close" onClick={() => invoke("close")}><AppIcon name="close" size={14} /></button>
      </div>
    </header>
  );
}
