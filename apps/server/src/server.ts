import path from "node:path";
import fs from "node:fs";
import dotenv from "dotenv";

dotenv.config();
const envCandidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
    path.resolve(process.cwd(), "../.env"),
];
for (const cand of envCandidates) {
    if (fs.existsSync(cand)) {
        dotenv.config({ path: cand });
    }
}


import app from "./app.js";
import queueWorker from "./modules/queue/queue.worker.js";
import emailService from "./modules/notification/email.service.js";
import jobOpeningSync from "./modules/sources/job-opening.sync.js";
import jobCleanup from "./modules/matching/job-cleanup.service.js";
import shutdownService from "./modules/workflow/shutdown.service.js";

const PORT = Number(process.env.PORT || 8000);
const HOST = process.env.HOST || "0.0.0.0";

shutdownService.installSignalHandlers();

const server = app.listen(PORT, HOST, (error?: Error) => {
    // Without a port nothing can reach this process, but its workers would still take jobs from the queue.
    if (error) {
        console.error(`Server could not start on port ${PORT}: ${error.message}`);
        process.exit(1);
    }
    console.log(`Server is running on port ${PORT} (http://127.0.0.1:${PORT})`);
    queueWorker.start();
    emailService.startOutboxWorker();
    jobOpeningSync.start();
    jobCleanup.start();
});

export default server;