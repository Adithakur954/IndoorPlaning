import { Router } from "express";
import { projectStore } from "../repositories/projectRepository.js";

export const equipmentRouter = Router();

equipmentRouter.get("/", (_req, res) => res.json(projectStore().listEquipment()));
equipmentRouter.get("/:id", (req, res) => {
  const item = projectStore().getEquipment(req.params.id);
  return item ? res.json(item) : res.status(404).json({ error: "Equipment not found" });
});
equipmentRouter.put("/:id", (req, res) => {
  try {
    const item = projectStore().saveEquipment({ id: req.params.id, category: req.body?.category, spec: req.body?.spec, expectedRevision: req.body?.expectedRevision });
    return res.json(item);
  } catch (error) {
    if (/changed since it was loaded/i.test(error.message)) return res.status(409).json({ error: error.message });
    return res.status(400).json({ error: error.message || "Invalid equipment record" });
  }
});
equipmentRouter.delete("/:id", (req, res) => {
  try {
    const deleted = projectStore().deleteEquipment(req.params.id, req.body?.expectedRevision);
    return res.status(deleted ? 204 : 404).end();
  } catch (error) {
    if (/changed since it was loaded/i.test(error.message)) return res.status(409).json({ error: error.message });
    return res.status(400).json({ error: error.message || "Invalid equipment request" });
  }
});
