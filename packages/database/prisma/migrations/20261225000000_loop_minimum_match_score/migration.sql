-- The match score a job needs before this loop may queue it.
ALTER TABLE "JobSearchLoop" ADD COLUMN "minimumMatchScore" INTEGER NOT NULL DEFAULT 70;
