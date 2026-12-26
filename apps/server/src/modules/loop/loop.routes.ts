import { Router } from "express";
import authMiddleware, { requireAdmin } from "../auth/auth.middleware.js";
import loopController from "./loop.controller.js";

const router = Router();

router.use(authMiddleware);

router.post("/", loopController.create);
router.get("/", loopController.getAll);
// Runs the loops of every customer, so it is not for customers.
router.post("/execute-due", requireAdmin, loopController.runDue);
router.get("/engine/status", loopController.getEngineStatus);
router.get("/:id", loopController.getById);
router.patch("/:id", loopController.update);
router.delete("/:id", loopController.delete);
router.post("/:id/run", loopController.run);
router.post("/:id/pause", loopController.pause);
router.post("/:id/resume", loopController.resume);
router.post("/:id/match", loopController.matchJobs);
router.get("/:id/matches", loopController.getMatches);
router.post("/:id/sync", loopController.syncPipeline);
router.get("/:id/pipeline", loopController.getPipelineStats);

export default router;

