import { Router } from "express";

import { expensiveLimit } from "../../middleware/rate-limit.middleware.js";
import authMiddleware from "../auth/auth.middleware.js";
import crawlerController from "./crawler.controller.js";

const router = Router();

router.use(authMiddleware, expensiveLimit);

router.post(
    "/crawl",
    crawlerController.crawl.bind(
        crawlerController,
    ),
);

export default router;