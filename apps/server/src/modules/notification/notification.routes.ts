import { Router } from "express";
import authMiddleware from "../auth/auth.middleware.js";
import notificationController from "./notification.controller.js";
import { prisma } from "@jobpilot/database";
import emailService from "./email.service.js";
import { resolveCandidateName, resolveRecipient } from "./email-recipient.js";

const router = Router();

router.use(authMiddleware);

async function getRecipient(userId: string) {
    const user = await prisma.user.findUnique({ where: { id: userId }, include: { profile: true } });
    return { to: resolveRecipient(user), candidateName: resolveCandidateName(user?.profile) };
}

/** Where this user's update emails go, and whether they can currently be sent. */
router.get("/email-status", async (req, res) => {
    const { to } = await getRecipient(req.user.id);
    const recent = await prisma.emailDelivery.findMany({
        where: { userId: req.user.id },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, recipient: true, subject: true, status: true, lastError: true, createdAt: true, sentAt: true },
    });
    return res.json({ success: true, data: { recipient: to, ...emailService.getProviderStatus(), recent } });
});

/** Send a test message to the user's own address, never to one from the request. */
router.post("/test-email", async (req, res) => {
    const { to, candidateName } = await getRecipient(req.user.id);
    if (!to) {
        return res.status(400).json({
            success: false,
            message: "Add an email address to your profile to receive updates.",
        });
    }
    const result = await emailService.sendUpdate({
        to,
        candidateName,
        userId: req.user.id,
        title: "JobPilot email updates are working",
        message: "Application updates and checkpoint alerts will be sent to this address.",
    });
    if (result.delivered) {
        return res.json({ success: true, message: `Test email sent to ${to}.`, data: result });
    }
    const message = result.redirectedTo
        ? `The development sandbox sent this to ${result.redirectedTo} instead of ${to}.`
        : `Could not send to ${to}: ${result.error ?? "unknown error"}`;
    return res.status(502).json({ success: false, message, data: result });
});

router.get("/", notificationController.getNotifications.bind(notificationController));
router.post("/", notificationController.createNotification.bind(notificationController));
router.get("/unread-count", notificationController.getUnreadCount.bind(notificationController));
router.patch("/read-all", notificationController.markAllRead.bind(notificationController));
router.patch("/:id/read", notificationController.markRead.bind(notificationController));
router.get("/:id", notificationController.getNotification.bind(notificationController));
router.delete("/:id", notificationController.delete.bind(notificationController));

export default router;
