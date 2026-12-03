// The values users added to the BTS radio unit drop-downs (operator,
// manufacturer, model, technology, band, frequency, bandwidth, connector,
// MIMO), saved in the project database and shared by every project.
//   GET    /                       all lists
//   POST   /:kind   { value }      add (a duplicate is ignored)
//   PUT    /:kind   { from, to }   rename one added value
//   DELETE /:kind   { value }      delete one added value
// Each change answers with all lists. Saved projects keep their own values.
import { Router } from "express";
import { projectStore } from "../repositories/projectRepository.js";

export const radioUnitOptionsRouter = Router();

const send = (res, action) => {
  try {
    return res.json(action());
  } catch (error) {
    return res.status(400).json({ error: error.message || "Invalid option" });
  }
};

radioUnitOptionsRouter.get("/", (_req, res) => res.json(projectStore().listRadioUnitOptions()));
radioUnitOptionsRouter.post("/:kind", (req, res) => send(res, () => projectStore().addRadioUnitOption(req.params.kind, req.body?.value)));
radioUnitOptionsRouter.put("/:kind", (req, res) =>
  send(res, () => projectStore().renameRadioUnitOption(req.params.kind, req.body?.from, req.body?.to)));
radioUnitOptionsRouter.delete("/:kind", (req, res) => {
  const store = projectStore();
  if (!store.deleteRadioUnitOption(req.params.kind, req.body?.value)) return res.status(404).json({ error: "That option is not in the saved list." });
  return res.json(store.listRadioUnitOptions());
});
