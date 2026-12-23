-- CreateTable
CREATE TABLE "JobOpening" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "boardKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "department" TEXT,
    "employmentType" TEXT,
    "url" TEXT NOT NULL,
    "applyUrl" TEXT,
    "location" TEXT NOT NULL,
    "allLocations" TEXT NOT NULL,
    "workMode" TEXT,
    "isRemote" BOOLEAN NOT NULL DEFAULT false,
    "isIndia" BOOLEAN NOT NULL DEFAULT false,
    "indiaCompatible" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "salaryText" TEXT,
    "publishedAt" TIMESTAMP(3),
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "JobOpening_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobBoard" (
    "key" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "openingCount" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "lastSyncedAt" TIMESTAMP(3),
    "nextSyncAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobBoard_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "JobOpening_boardKey_idx" ON "JobOpening"("boardKey");

-- CreateIndex
CREATE INDEX "JobOpening_url_idx" ON "JobOpening"("url");

-- CreateIndex
CREATE INDEX "JobOpening_closedAt_indiaCompatible_publishedAt_idx" ON "JobOpening"("closedAt", "indiaCompatible", "publishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "JobOpening_source_externalId_key" ON "JobOpening"("source", "externalId");

-- CreateIndex
CREATE INDEX "JobBoard_nextSyncAt_idx" ON "JobBoard"("nextSyncAt");


-- Full-text search. The 'simple' configuration is used on purpose: English
-- stemming would treat "internal" and "intern" as the same word.
CREATE INDEX "JobOpening_title_search_idx" ON "JobOpening"
  USING GIN (to_tsvector('simple', "title" || ' ' || "company" || ' ' || coalesce("department", '')));
CREATE INDEX "JobOpening_description_search_idx" ON "JobOpening"
  USING GIN (to_tsvector('simple', "description"));
