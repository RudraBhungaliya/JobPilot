import { Router } from "express";

import { emailLimits, loginLimits, passwordLimit } from "../../middleware/rate-limit.middleware.js";
import authController from "./auth.controller.js";
import authMiddleware from "./auth.middleware.js";

const router = Router();

router.post("/register", ...emailLimits, authController.register);
router.post("/login", ...loginLimits, authController.login);
router.post("/logout", authController.logout);
router.post("/verify-email", authController.verifyEmail);
router.post("/resend-verification", ...emailLimits, authController.resendVerification);
router.post("/forgot-password", ...emailLimits, authController.forgotPassword);
router.post("/reset-password", authController.resetPassword);

router.get("/me", authMiddleware, authController.me);
router.post("/change-password", authMiddleware, passwordLimit, authController.changePassword);
router.get("/export", authMiddleware, authController.exportData);
router.post("/delete-account", authMiddleware, passwordLimit, authController.deleteAccount);

export default router;
