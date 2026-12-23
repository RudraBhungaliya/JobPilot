import { Router } from "express";

import authMiddleware, { optionalAuthMiddleware } from "../auth/auth.middleware.js";
import applicationController from "./application.controller.js";
import humanActionRouter from "../human-action/human-action.routes.js";

const router = Router();

// Scoped checkpoint routes validate either an authenticated session OR a signed checkpoint token
router.post(
    "/:id/resolve-checkpoint",
    optionalAuthMiddleware,
    applicationController.resolveCheckpoint.bind(
        applicationController,
    ),
);

router.get(
    "/pipeline/stats",
    authMiddleware,
    applicationController.getPipelineStats.bind(
        applicationController,
    ),
);

router.get(
    "/:id",
    optionalAuthMiddleware,
    applicationController.getOne.bind(
        applicationController,
    ),
);

router.use(authMiddleware);

router.post(
    "/",
    applicationController.create.bind(
        applicationController,
    ),
);

router.post(
    "/auto-apply",
    applicationController.autoApply.bind(
        applicationController,
    ),
);

router.post(
    "/sync",
    applicationController.syncJobs.bind(
        applicationController,
    ),
);

router.get(
    "/",
    applicationController.getAll.bind(
        applicationController,
    ),
);

router.patch(
    "/:id",
    applicationController.update.bind(
        applicationController,
    ),
);

router.post(
    "/:id/resume",
    applicationController.resume.bind(
        applicationController,
    ),
);

router.post(
    "/discover-and-apply",
    applicationController.discoverAndApply.bind(
        applicationController,
    ),
);

router.post(
    "/:id/submit",
    applicationController.submit.bind(
        applicationController,
    ),
);

router.get("/:id/checkpoint", applicationController.getCheckpoint.bind(applicationController));
router.post("/:id/live-browser", applicationController.openLiveBrowser.bind(applicationController));

router.delete(
    "/:id",
    applicationController.delete.bind(
        applicationController,
    ),
);

/**
 * GET /api/v1/applications/:id/human-actions
 * Returns pending question records for an application.
 */
router.use(
    "/:id/human-actions",
    humanActionRouter,
);

export default router;