/**
 * Runs the tests against a database of their own. They create and delete users,
 * jobs and applications, which must never happen in the database you work with.
 *
 *   pnpm test                     every test
 *   pnpm test src/__tests__/x.ts  only these files
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: [path.join(root, ".env"), path.join(root, "../../.env")], quiet: true });

const url = new URL(process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5432/jobpilot?schema=public");
if (!process.env.TEST_DATABASE_URL && !/_tests?$/.test(url.pathname)) url.pathname += "_test";

const profiles = mkdtempSync(path.join(tmpdir(), "jobpilot-test-browser-"));
process.on("exit", () => rmSync(profiles, { recursive: true, force: true }));

const env = {
    ...process.env,
    BROWSER_PROFILE_DIR: profiles,
    DATABASE_URL: url.href,
    NODE_ENV: "test",
    RESEND_API_KEY: "",
    SMTP_HOST: "",
    // Tests bring their own answers and never use a paid service.
    GEMINI_API_KEY: "",
    OPENAI_API_KEY: "",
    JSEARCH_API_KEY: "",
    JWT_SECRET: "jobpilot-test-only-secret-not-for-production",
    REQUIRE_SUBMISSION_APPROVAL: "false",
    DEV_AUTH_ENABLED: "true",
};
const run = (command, args, cwd) => spawnSync(command, args, { cwd, env, stdio: "inherit" }).status ?? 1;

console.log(`Test database: ${url.pathname.slice(1)}`);
// Creates the database when it does not exist yet.
if (run("pnpm", ["exec", "prisma", "migrate", "deploy"], path.join(root, "../../packages/database")) !== 0) {
    console.error("The test database could not be prepared. Is PostgreSQL running?");
    process.exit(1);
}

const given = process.argv.slice(2);
const files = given.length > 0 ? given : readdirSync(path.join(root, "src/__tests__")).filter((name) => name.endsWith(".test.ts")).map((name) => `src/__tests__/${name}`);
process.exit(run(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=1", ...files], root));
