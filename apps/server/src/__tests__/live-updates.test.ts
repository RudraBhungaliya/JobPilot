import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { prisma } from "@jobpilot/database";
import app from "../app.js";
import { generateAccessToken } from "../modules/auth/auth.tokens.js";
import applicationService from "../modules/application/application.service.js";
import { AutoApplyService } from "../modules/application/auto-apply.service.js";

test("Changes reach the browser at once, and a withdrawn application leaves the queue", async (t) => {
    const user = await prisma.user.create({ data: { email: `live-${Date.now()}@example.com`, password: "x" } });
    const company = await prisma.company.create({ data: { userId: user.id, name: "Example" } });
    const job = await prisma.job.create({ data: { userId: user.id, companyId: company.id, title: "Engineer", location: "Pune", url: "https://boards.greenhouse.io/example/jobs/1" } });
    const resume = await prisma.resume.create({ data: { userId: user.id, title: "R", originalName: "r.pdf", fileUrl: "/r.pdf" } });
    const { id } = await prisma.application.create({ data: { userId: user.id, jobId: job.id, resumeId: resume.id, status: "WAITING_FOR_USER" } });
    const queue = await prisma.applicationQueue.create({ data: { userId: user.id, applicationId: id, status: "WAITING_FOR_USER" } });
    const server = app.listen(0);
    t.after(async () => { server.closeAllConnections(); server.close(); await prisma.user.delete({ where: { id: user.id } }); });

    // Browsers always accept gzip, which must not delay the events.
    const received = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("No event arrived.")), 5_000);
        let text = "";
        http.get({ port: (server.address() as AddressInfo).port, path: "/api/v1/events", headers: { "accept-encoding": "gzip, deflate, br", authorization: `Bearer ${generateAccessToken({ userId: user.id, email: user.email, role: user.role } as any)}` } }, (response) => {
            assert.equal(response.headers["content-encoding"], undefined);
            response.on("data", (chunk) => {
                text += chunk;
                if (text.includes('"connected"') && !text.includes("WITHDRAWN")) void applicationService.updateApplication(id, { status: "WITHDRAWN" }).catch(reject);
                if (text.includes("WITHDRAWN")) { clearTimeout(timer); resolve(text); }
            });
            response.on("error", () => {});
        }).on("error", () => {});
    });
    assert.match(received, /application\.status_changed/);

    assert.equal((await prisma.applicationQueue.findUniqueOrThrow({ where: { id: queue.id } })).status, "CANCELLED");
    // Even an entry that a worker already holds goes no further.
    await prisma.applicationQueue.update({ where: { id: queue.id }, data: { status: "PROCESSING" } });
    assert.equal(await new AutoApplyService().execute({ id: queue.id, applicationId: id, userId: user.id }), false);
    assert.equal((await prisma.applicationQueue.findUniqueOrThrow({ where: { id: queue.id } })).status, "CANCELLED");
    assert.equal((await prisma.application.findUniqueOrThrow({ where: { id } })).status, "WITHDRAWN");
});
