import type { Request, Response } from "express";

import authService from "./auth.service.js";
import { clearSessionCookie, setSessionCookie } from "./auth.cookies.js";
import { DEV_USER_ID, isDevAuthEnabled } from "./auth.middleware.js";
import type { AuthUser } from "./auth.types.js";
import {
    changePasswordSchema, deleteAccountSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, verifyEmailSchema,
} from "./auth.validators.js";

function signIn(res: Response, session: { user: AuthUser; token: string }) {
    setSessionCookie(res, session.token);
    return res.json({ success: true, user: session.user });
}

class AuthController {
    async register(req: Request, res: Response) {
        const { email, password } = registerSchema.parse(req.body);
        await authService.register(email, password);
        return res.status(201).json({ success: true, message: "Check your inbox and open the link to confirm your address." });
    }

    async login(req: Request, res: Response) {
        const { email, password } = loginSchema.parse(req.body);
        return signIn(res, await authService.login(email, password));
    }

    async verifyEmail(req: Request, res: Response) {
        return signIn(res, await authService.verifyEmail(verifyEmailSchema.parse(req.body).token));
    }

    async resendVerification(req: Request, res: Response) {
        await authService.resendVerification(forgotPasswordSchema.parse(req.body).email);
        return res.json({ success: true, message: "If this address still has to be confirmed, a new link is on its way." });
    }

    async forgotPassword(req: Request, res: Response) {
        await authService.forgotPassword(forgotPasswordSchema.parse(req.body).email);
        return res.json({ success: true, message: "If there is an account with this address, a link is on its way." });
    }

    async resetPassword(req: Request, res: Response) {
        const { token, password } = resetPasswordSchema.parse(req.body);
        return signIn(res, await authService.resetPassword(token, password));
    }

    logout(_req: Request, res: Response) {
        clearSessionCookie(res);
        return res.json({ success: true });
    }

    me(req: Request, res: Response) {
        return res.json({ success: true, user: req.user, localMode: isDevAuthEnabled() && req.user.id === DEV_USER_ID });
    }

    async changePassword(req: Request, res: Response) {
        const { currentPassword, password } = changePasswordSchema.parse(req.body);
        return signIn(res, await authService.changePassword(req.user.id, currentPassword, password));
    }

    async exportData(req: Request, res: Response) {
        res.setHeader("Content-Disposition", 'attachment; filename="jobpilot-data.json"');
        return res.json(await authService.exportData(req.user.id));
    }

    async deleteAccount(req: Request, res: Response) {
        await authService.deleteAccount(req.user.id, deleteAccountSchema.parse(req.body).password);
        clearSessionCookie(res);
        return res.json({ success: true });
    }
}

export default new AuthController();
