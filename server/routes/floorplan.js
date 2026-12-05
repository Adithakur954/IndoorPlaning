import { Router } from "express";
import {
  cancelJob,
  cleanOldJobs,
  createPageUpload,
  createUpload,
  ensureDevice,
  getDevice,
  jobFile,
  setDevice,
  jobStatus,
  removeJob,
  startJob,
} from "../services/floorplanService.js";

export const floorplanRouter = Router();
cleanOldJobs().catch(() => {});
// the model's device is chosen once (when nothing is saved yet), in the background at start
if (!process.env.NODE_TEST_CONTEXT) ensureDevice();

const fail = (res, error) =>
  res
    .status(error.status || 500)
    .json({ error: error.message || "Floor-plan service error" });

// the device the learned model runs on (GPU or CPU), chosen once and saved
floorplanRouter.get("/device", async (_req, res) => {
  try {
    res.json(await getDevice());
  } catch (error) {
    fail(res, error);
  }
});
floorplanRouter.post("/device", async (req, res) => {
  try {
    res.json(await setDevice(req.body?.device));
  } catch (error) {
    fail(res, error);
  }
});

// 1. upload the image or PDF; the reply carries a preview for scale calibration
floorplanRouter.post("/uploads", async (req, res) => {
  try {
    res.json(await createUpload(req.body || {}));
  } catch (error) {
    fail(res, error);
  }
});

// 1b. one page of a multi-page PDF (or a quarter turn of a sheet) as a drawing of its own
floorplanRouter.post("/uploads/:id/pages", async (req, res) => {
  try {
    res.json(await createPageUpload(req.params.id, req.body || {}));
  } catch (error) {
    fail(res, error);
  }
});

// 2. start reconstruction with the chosen scale and options
floorplanRouter.post("/jobs/:id/run", async (req, res) => {
  try {
    res.json(await startJob(req.params.id, req.body || {}));
  } catch (error) {
    fail(res, error);
  }
});

floorplanRouter.get("/jobs/:id", async (req, res) => {
  try {
    res.json(await jobStatus(req.params.id));
  } catch (error) {
    fail(res, error);
  }
});

floorplanRouter.get("/jobs/:id/files/:name", (req, res) => {
  const file = jobFile(req.params.id, req.params.name);
  return file
    ? res.sendFile(file)
    : res.status(404).json({ error: "File not found" });
});

floorplanRouter.post("/jobs/:id/cancel", async (req, res) => {
  try {
    res.json(await cancelJob(req.params.id));
  } catch (error) {
    fail(res, error);
  }
});

floorplanRouter.delete("/jobs/:id", async (req, res) => {
  res.json({ removed: await removeJob(req.params.id) });
});
