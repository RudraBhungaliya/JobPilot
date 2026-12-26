import bcrypt from "bcrypt";
import { prisma, type User } from "@jobpilot/database";

import { getEnv } from "../../config/env.js";
import { AppError } from "../../core/errors/AppError.js";
import logger from "../../core/logger/logger.js";
import emailService from "../notification/email.service.js";
import { getWebUrl } from "../notification/email-recipient.js";
import resumeService from "../resume/resume.service.js";
import authRepository from "./auth.repository.js";
import { InvalidCredentialsError, UserAlreadyExistsError } from "./auth.errors.js";
import { generateAccessToken, generateEmailToken, verifyEmailToken, type EmailTokenPurpose } from "./auth.tokens.js";
import type { AuthUser } from "./auth.types.js";

const normalize = (email: string) => email.trim().toLowerCase();
const toPublic = ({ id, email, role }: User): AuthUser => ({ id, email, role });
const toSession = (user: User) => ({
    user: toPublic(user),
    token: generateAccessToken({ userId: user.id, email: user.email, role: user.role, sessionVersion: user.sessionVersion }),
});

/** Compared when no account matches, so the answer takes as long as for a wrong password. */
let unusedHash: Promise<string> | null = null;

class AuthService {
    private hash(password: string) {
        return bcrypt.hash(password, Math.max(getEnv().BCRYPT_ROUNDS, 10));
    }

    async register(emailInput: string, password: string): Promise<void> {
        const email = normalize(emailInput);
        if (await authRepository.findUserByEmail(email)) throw new UserAlreadyExistsError();
        const user = await authRepository.createUser({ email, password: await this.hash(password) }).catch((error) => {
            // The same address was registered twice at the same moment.
            throw error?.code === "P2002" ? new UserAlreadyExistsError() : error;
        });
        await this.sendLink(user, "verify_email");
    }

    async login(emailInput: string, password: string) {
        const user = await authRepository.findUserByEmail(normalize(emailInput));
        unusedHash ??= this.hash("no account has this password");
        const matches = await bcrypt.compare(password, user?.password.startsWith("$2") ? user.password : await unusedHash);
        if (!user || !matches || !user.password.startsWith("$2")) throw new InvalidCredentialsError();
        if (!user.emailVerifiedAt) throw new AppError("Confirm your email address first. Open the link that we sent you.", 403, "EMAIL_NOT_VERIFIED");
        return toSession(user);
    }

    /** Says nothing about whether the account exists. */
    async resendVerification(email: string): Promise<void> {
        const user = await authRepository.findUserByEmail(normalize(email));
        if (user && !user.emailVerifiedAt) await this.sendLink(user, "verify_email");
    }

    async forgotPassword(email: string): Promise<void> {
        const user = await authRepository.findUserByEmail(normalize(email));
        if (user) await this.sendLink(user, "reset_password");
    }

    async verifyEmail(token: string) {
        const user = await this.openLink("verify_email", token);
        return toSession(await prisma.user.update({ where: { id: user.id }, data: { emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }));
    }

    /** The link proves that the address is theirs, so it also confirms it. */
    async resetPassword(token: string, password: string) {
        const user = await this.openLink("reset_password", token);
        return toSession(await this.setPassword(user, password));
    }

    async changePassword(userId: string, currentPassword: string, password: string) {
        return toSession(await this.setPassword(await this.confirmPassword(userId, currentPassword), password));
    }

    /** Everything the customer entered or JobPilot collected for them, without secrets. */
    async exportData(userId: string) {
        return prisma.user.findUniqueOrThrow({
            where: { id: userId },
            select: {
                id: true, email: true, createdAt: true, emailVerifiedAt: true,
                profile: { include: { experiences: true, educations: true, profileProjects: true, certifications: true, languages: true, skills: true, profileLinks: true } },
                resumes: true, loops: true, companies: true, jobs: true, notifications: true, humanActions: true, auditLogs: true,
                applications: { include: { statusTransitions: true } },
            },
        });
    }

    async deleteAccount(userId: string, password: string): Promise<void> {
        await this.confirmPassword(userId, password);
        const resumes = await prisma.resume.findMany({ where: { userId }, select: { id: true } });
        // Removes the uploaded files too. The database removes everything else together with the account.
        for (const { id } of resumes) await resumeService.deleteResume(id);
        await prisma.user.delete({ where: { id: userId } });
    }

    private async confirmPassword(userId: string, password: string): Promise<User> {
        const user = await authRepository.findUserById(userId);
        if (!user?.password.startsWith("$2") || !(await bcrypt.compare(password, user.password))) throw new AppError("That is not your current password.", 400, "WRONG_PASSWORD");
        return user;
    }

    private async setPassword(user: User, password: string): Promise<User> {
        return prisma.user.update({
            where: { id: user.id },
            data: { password: await this.hash(password), sessionVersion: { increment: 1 }, emailVerifiedAt: user.emailVerifiedAt ?? new Date() },
        });
    }

    private async openLink(purpose: EmailTokenPurpose, token: string): Promise<User> {
        const invalid = new AppError("This link has expired or was already used. Ask for a new one.", 400, "INVALID_LINK");
        let payload;
        try { payload = verifyEmailToken(purpose, token); } catch { throw invalid; }
        const user = await authRepository.findUserById(payload.userId);
        if (!user || user.email !== payload.email || user.sessionVersion !== payload.sessionVersion) throw invalid;
        return user;
    }

    private async sendLink(user: User, purpose: EmailTokenPurpose): Promise<void> {
        const token = generateEmailToken(purpose, { userId: user.id, email: user.email, sessionVersion: user.sessionVersion });
        const verify = purpose === "verify_email";
        // After the "#", so that the token does not end up in server logs.
        const url = `${getWebUrl()}/${verify ? "verify-email" : "reset-password"}#token=${token}`;
        const result = await emailService.sendUpdate({
            to: user.email,
            candidateName: "there",
            userId: user.id,
            title: verify ? "Confirm your email address" : "Choose a new password",
            message: verify
                ? "Confirm that this is your address to start using JobPilot. The link works for 24 hours. If you did not sign up, ignore this email."
                : "Somebody asked to reset the password of your JobPilot account. The link works for 30 minutes. If it was not you, ignore this email: your password stays the same.",
            action: { label: verify ? "Confirm email address" : "Choose a new password", url },
        });
        if (result.delivered) return;
        logger.warn({ userId: user.id, purpose, error: result.error }, "An account email was not delivered");
        // Without working email, a developer still has to be able to continue.
        if (process.env.NODE_ENV === "development") console.log(`\nOpen this link instead of the email for ${user.email}:\n${url}\n`);
    }
}

export default new AuthService();
