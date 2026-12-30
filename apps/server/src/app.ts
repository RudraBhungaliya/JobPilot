import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";

import routes from "./routes/index.js";
import errorMiddleware, { notFoundMiddleware } from "./middleware/error.middleware.js";
import requestLogger from "./middleware/logger.middleware.js";
import { requireDatabase } from "./middleware/database.middleware.js";
import { authRoutes } from "./modules/auth/index.js";
import jobRoutes from "./modules/job/index.js";
import companyRoutes from "./modules/company/index.js";
import resumeRoutes from "./modules/resume/index.js";
import profileRoutes from "./modules/profile/index.js";
import applicationRoutes from "./modules/application/index.js";
import { agentRoutes } from "./modules/agent/index.js";
import { notificationRouter } from "./modules/notification/index.js";
import { auditRouter } from "./modules/audit/index.js";
import { queueRoutes } from "./modules/queue/index.js";
import { loopRoutes, loopExecutionEngine } from "./modules/loop/index.js";
import eventsRouter from "./modules/events/events.routes.js";
import crawlerRoutes from "./modules/crawler/crawler.routes.js";
import sourceBootstrap from "./modules/sources/source.bootstrap.js";
import applyBootstrap from "./modules/application/adapters/apply.bootstrap.js";
import aiRoutes from "./modules/ai/index.js";
import { analyticsRouter } from "./modules/analytics/index.js";
import healthRoutes from "./modules/health/health.routes.js";
import { getEnv } from "./config/env.js";

sourceBootstrap.initialize();
applyBootstrap.initialize();

if (process.env.NODE_ENV !== "test") {
    loopExecutionEngine.startScheduler();
}


const app = express();
// The web app and a reverse proxy on this machine pass on the address of the visitor.
app.set("trust proxy", process.env.TRUST_PROXY || "loopback");
if (process.env.NODE_ENV !== "test") app.use(requestLogger);

const corsOrigins = getEnv().CORS_ORIGINS?.split(",").map((origin) => origin.trim()).filter(Boolean)
    ?? ["http://localhost:3000"];
app.use(cors({ origin: corsOrigins, credentials: true }));
app.use(helmet());
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));

// Almost every answer belongs to one candidate, and a CDN stands in front of the web app.
app.use((_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
});

app.use("/api/v1/health", healthRoutes);
app.use("/health", healthRoutes);
// Everything below reads or writes the database.
app.use("/api/v1", requireDatabase);

app.use("/api/v1", routes);
app.use("/api/v1/auth", authRoutes);
app.use("/api/v1/jobs", jobRoutes);
app.use("/api/v1/companies", companyRoutes);
app.use("/api/v1/resumes", resumeRoutes);
app.use("/api/v1/profile", profileRoutes);
app.use("/api/v1/profiles", profileRoutes);
app.use("/api/v1/applications", applicationRoutes);
app.use("/api/v1/agent", agentRoutes);
app.use("/api/v1/queue", queueRoutes);
app.use("/api/v1/loops", loopRoutes);
app.use("/api/v1/ai", aiRoutes);
app.use("/api/v1/notifications", notificationRouter);
app.use("/api/v1/audit", auditRouter);
app.use("/api/v1/events", eventsRouter);
app.use("/api/v1/crawler", crawlerRoutes);
app.use("/api/v1/analytics", analyticsRouter);


app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Server is running",
    });
});

app.use(notFoundMiddleware);
app.use(errorMiddleware);

export default app;
