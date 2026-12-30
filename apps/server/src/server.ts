// Must stay the first import.
import "./config/load-env-files.js";
import app from "./app.js";
import logger from "./core/logger/logger.js";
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

// A page that closes at the wrong moment must not end the applications of everybody else.
process.on("unhandledRejection", (reason) => {
    logger.error("Unhandled rejection", { err: reason instanceof Error ? reason : new Error(String(reason)) });
});
// After this the state of the process is unknown, so it finishes its work and is started again.
process.on("uncaughtException", (err) => {
    logger.error("Uncaught exception", { err });
    void shutdownService.shutdown().finally(() => process.exit(1));
});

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

// Longer than the proxy in front keeps a connection. Otherwise it sends requests into connections that have just closed.
server.keepAliveTimeout = 75_000;
server.headersTimeout = 80_000;

export default server;
