import type { TestContext } from "node:test";
import jobGate from "../../modules/matching/job-gate.service.js";
import jobLiveness from "../../modules/sources/job-liveness.service.js";

/**
 * Lets made-up jobs into the queue, for tests about what happens after that.
 * The gate itself is tested in job-gate.test.ts.
 */
export function openGate(t: TestContext): void {
    t.mock.method(jobGate, "evaluate", async () => ({ eligible: true, scorecard: { matchScore: 90 } }) as never);
    t.mock.method(jobGate, "assertQueueable", async () => {});
    t.mock.method(jobLiveness, "check", async () => "open" as const);
}
