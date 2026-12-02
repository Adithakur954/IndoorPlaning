import React, { useEffect } from "react";
import { BrowserRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import ProjectsPage from "./routes/ProjectsPage.jsx";
import PlannerPage from "./routes/PlannerPage.jsx";
import ActivationGate from "./components/ActivationGate.jsx";

function ApplicationRoutes() {
  const navigate = useNavigate();
  useEffect(() => {
    window.__stracerReady = true;
    const onOpen = (event) => {
      if (event.detail?.projectId) navigate(`/projects/${encodeURIComponent(event.detail.projectId)}/design`);
      else if (event.detail?.error) window.alert(event.detail.error);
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
  return (
    <ActivationGate>
      <BrowserRouter>
        <ApplicationRoutes />
      </BrowserRouter>
    </ActivationGate>
  );
}
