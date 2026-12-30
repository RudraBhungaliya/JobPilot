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
import { isDevAuthEnabled } from "./modules/auth/auth.middleware.js";
import queueWorker from "./modules/queue/queue.worker.js";
import emailService from "./modules/notification/email.service.js";
import jobOpeningSync from "./modules/sources/job-opening.sync.js";
import jobCleanup from "./modules/matching/job-cleanup.service.js";
import { isDatabaseConnected } from "@jobpilot/database";
import { DATABASE_DOWN_MESSAGE } from "./middleware/database.middleware.js";
import shutdownService from "./modules/workflow/shutdown.service.js";

const PORT = Number(process.env.PORT || 8000);
const LOOPBACK = ["127.0.0.1", "localhost", "::1"];
let HOST = process.env.HOST || "0.0.0.0";
if (isDevAuthEnabled() && !LOOPBACK.includes(HOST)) {
    // Without a sign-in, everybody on the network would be able to use this account.
    console.warn("DEV_AUTH_ENABLED=true: the server only accepts connections from this computer.");
    HOST = "127.0.0.1";
}

shutdownService.installSignalHandlers();

const server = app.listen(PORT, HOST, (error?: Error) => {
    // Without a port nothing can reach this process, but its workers would still take jobs from the queue.
    if (error) {
        console.error(`Server could not start on port ${PORT}: ${error.message}`);
        process.exit(1);
    }
    console.log(`Server is running on port ${PORT} (http://127.0.0.1:${PORT})`);
    void isDatabaseConnected().then((connected) => {
        if (!connected) console.error(`\n⚠️  ${DATABASE_DOWN_MESSAGE}\n   On a Mac with Homebrew: brew services start postgresql@16\n   JobPilot reconnects by itself.\n`);
    });
    queueWorker.start();
    emailService.startOutboxWorker();
    jobOpeningSync.start();
    jobCleanup.start();
});

export default server;