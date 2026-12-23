import notificationRepository from "./notification.repository.js";
import { eventEmitter } from "../../core/events/index.js";
import { prisma } from "@jobpilot/database";
import logger from "../../core/logger/logger.js";
import emailProvider from "./providers/email.provider.js";
import emailService from "./email.service.js";
import { resolveCandidateName, resolveRecipient } from "./email-recipient.js";

import type {
    CreateNotificationDTO,
    NotificationListDTO,
} from "./notification.validators.js";

/** Application events have their own emails; these types have no other sender. */
const EMAILED_TYPES = new Set(["AGENT_COMPLETED", "AGENT_FAILED", "SYSTEM"]);
const UPDATE_DEDUPE_MS = 6 * 60 * 60 * 1000;

class NotificationService {
    async create(
        userId: string,
        data: CreateNotificationDTO,
        options: { email?: boolean } = {},
    ) {
        const notification =
            await notificationRepository.create({
                userId,
                ...data,
            });

        // Push real-time SSE event to all connected clients for this user
        eventEmitter.emit({
            type: "notification.created",
            userId,
            notificationId: notification.id,
            notificationType: notification.type,
            title: notification.title,
            message: notification.message,
            timestamp:
                notification.createdAt.toISOString(),
        });

        if (options.email !== false && EMAILED_TYPES.has(data.type)) {
            await this.emailUpdate(userId, data);
        }

        return notification;
    }

    private async emailUpdate(userId: string, data: CreateNotificationDTO) {
        try {
            const user = await prisma.user.findUnique({
                where: { id: userId },
                include: { profile: true },
            });
            const to = resolveRecipient(user);
            if (!to) return;
            await emailService.sendUpdate({
                to,
                userId,
                candidateName: resolveCandidateName(user?.profile),
                title: data.title,
                message: data.message,
                // A loop or agent failing the same way repeatedly sends one email.
                idempotencyKey: `update:${userId}:${data.type}:${data.title}:${data.message}`.slice(0, 500),
                dedupeWindowMs: UPDATE_DEDUPE_MS,
            });
        } catch (err) {
            logger.warn("Update email failed", { userId, error: String(err) });
        }
    }

    async sendEmailNotification(
        to: string,
        subject: string,
        html: string,
        text?: string,
        idempotencyKey?: string,
    ) {
        return emailProvider.send({
            to,
            subject,
            html,
            text,
            idempotencyKey,
        });
    }

    async getNotifications(
        userId: string,
        options: NotificationListDTO,
    ) {
        return notificationRepository.findByUser(
            userId,
            options,
        );
    }

    async getNotification(
        userId: string,
        id: string,
    ) {
        return notificationRepository.findById(
            id,
            userId,
        );
    }

    async markRead(
        userId: string,
        id: string,
    ) {
        return notificationRepository.markRead(
            id,
            userId,
        );
    }

    async markAllRead(
        userId: string,
    ) {
        return notificationRepository.markAllRead(
            userId,
        );
    }

    async getUnreadCount(
        userId: string,
    ) {
        return notificationRepository.countUnread(
            userId,
        );
    }

    async delete(
        userId: string,
        id: string,
    ) {
        return notificationRepository.delete(
            id,
            userId,
        );
    }
}

export default new NotificationService();