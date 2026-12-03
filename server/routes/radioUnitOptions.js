// The choices users added to the radio unit form (operator, technology, band,
// frequency), saved in the project database and shared by every project.
import { Router } from "express";
import { projectStore } from "../repositories/projectRepository.js";

export const radioUnitOptionsRouter = Router();

radioUnitOptionsRouter.get("/", (_req, res) => res.json(projectStore().listRadioUnitOptions()));
radioUnitOptionsRouter.post("/:kind", (req, res) => {
  try {
    return res.json(projectStore().addRadioUnitOption(req.params.kind, req.body?.value));
  } catch (error) {
    return res.status(400).json({ error: error.message || "Invalid option" });
  }
});
radioUnitOptionsRouter.delete("/:kind", (req, res) => {
  const deleted = projectStore().deleteRadioUnitOption(req.params.kind, req.body?.value);
  return res.status(deleted ? 204 : 404).end();
});
