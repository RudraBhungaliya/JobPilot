-- When the candidate was last seen signed in at the employer's site. Empty when the session has no account.
ALTER TABLE "BrowserSession" ADD COLUMN "signedInAt" TIMESTAMP(3);
