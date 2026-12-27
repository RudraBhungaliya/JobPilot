CREATE TYPE "SubmissionProofSource" AS ENUM ('EMPLOYER', 'EMPLOYER_ON_FILE', 'CANDIDATE');

CREATE TABLE "SubmissionProof" (
    "applicationId" TEXT NOT NULL,
    "source" "SubmissionProofSource" NOT NULL,
    "text" TEXT NOT NULL,
    "url" TEXT,
    "screenshot" BYTEA,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubmissionProof_pkey" PRIMARY KEY ("applicationId")
);

ALTER TABLE "SubmissionProof" ADD CONSTRAINT "SubmissionProof_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep what was recorded for applications sent before this table existed. Nothing is added to it.
INSERT INTO "SubmissionProof" ("applicationId", "source", "text", "url", "createdAt")
SELECT DISTINCT ON (t."applicationId") t."applicationId",
    (CASE WHEN t."metadata"->>'method' = 'CANDIDATE' THEN 'CANDIDATE' WHEN t."metadata"->>'alreadyApplied' = 'true' THEN 'EMPLOYER_ON_FILE' ELSE 'EMPLOYER' END)::"SubmissionProofSource",
    COALESCE(substring(t."metadata"->'metadata'->>'reason' from 'Confirmation text detected: "(.*)"'), t."metadata"->'metadata'->>'reason', t."metadata"->>'submissionEvidence'),
    t."metadata"->'metadata'->>'confirmationUrl', t."createdAt"
FROM "ApplicationStatusTransition" t
WHERE t."newStatus" IN ('SUBMITTED', 'APPLIED')
  AND COALESCE(t."metadata"->'metadata'->>'reason', t."metadata"->>'submissionEvidence') IS NOT NULL
ORDER BY t."applicationId", t."createdAt";
