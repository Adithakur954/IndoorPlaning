import { showAlert } from "./components/ui/confirmDialog.jsx";
import React, { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import ProjectsPage from "./routes/ProjectsPage.jsx";
import PlannerPage from "./routes/PlannerPage.jsx";
import ActivationGate from "./components/ActivationGate.jsx";
import TauriTitlebar from "./components/TauriTitlebar.jsx";
import { WindowTitlebarContext } from "./components/WindowTitlebarContext.jsx";

function ApplicationRoutes() {
  const navigate = useNavigate();
  useEffect(() => {
    window.__stracerReady = true;
    const onOpen = async (event) => {
      if (event.detail?.projectId) navigate(`/projects/${encodeURIComponent(event.detail.projectId)}/design`);
      else if (event.detail?.error) showAlert(event.detail.error);
    };
    window.addEventListener("stracer-project-open", onOpen);
    return () => { window.__stracerReady = false; window.removeEventListener("stracer-project-open", onOpen); };
  }, [navigate]);
  return <Routes>
    <Route path="/" element={<ProjectsPage />} />
    <Route path="/projects/:projectId" element={<Navigate to="design" replace />} />
    <Route path="/projects/:projectId/:section" element={<PlannerPage />} />
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}

export default function App() {
  const [projectName, setProjectName] = useState("");
  const [saveState, setSaveState] = useState("Saved");
  return (
    <WindowTitlebarContext.Provider value={{ projectName, setProjectName, saveState, setSaveState }}>
      <div className="tauri-app-shell">
        <TauriTitlebar />
        <div className="tauri-app-content">
          <ActivationGate>
            <BrowserRouter>
              <ApplicationRoutes />
            </BrowserRouter>
          </ActivationGate>
        </div>
      </div>
    </WindowTitlebarContext.Provider>
  );
}
