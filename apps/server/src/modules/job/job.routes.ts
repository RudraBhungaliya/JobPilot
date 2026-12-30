import { Router } from "express";
import { expensiveLimit, searchLimit } from "../../middleware/rate-limit.middleware.js";
import authMiddlewares, { optionalAuthMiddleware } from "../auth/auth.middleware.js";
import jobController from "./job.controller.js";

const router = Router();

// Discovery and live ATS read public company career boards.
// Keep them unauthenticated so the web client can show real-time feeds without sign-in block.
router.get(
    "/live",
    optionalAuthMiddleware,
    searchLimit,
    jobController.liveJobs.bind(jobController)
);
router.get("/sources", authMiddlewares, jobController.sourceStatus.bind(jobController));
router.get(
    "/discover",
    authMiddlewares,
    jobController.discover.bind(jobController)
);

router.post("/", authMiddlewares, jobController.create.bind(jobController));
router.post("/ingest", authMiddlewares, expensiveLimit, jobController.ingest.bind(jobController));
router.get("/", authMiddlewares, jobController.getAll.bind(jobController));
router.get("/:id", authMiddlewares, jobController.getOne.bind(jobController));
router.patch("/:id", authMiddlewares, jobController.update.bind(jobController));
router.delete("/:id", authMiddlewares, jobController.delete.bind(jobController));

export default router;
