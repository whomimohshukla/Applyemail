-- CreateEnum
CREATE TYPE "CompanyLeadOrigin" AS ENUM ('RESEARCH', 'FEED');

-- AlterTable
ALTER TABLE "CompanyLead" ADD COLUMN "origin" "CompanyLeadOrigin" NOT NULL DEFAULT 'RESEARCH';

-- Backfill existing feed-only saves: rows linked to a canonical public
-- company that never received an AI research score or fit reason were saved
-- from the Feed. Existing researched rows keep RESEARCH.
UPDATE "CompanyLead"
SET "origin" = 'FEED'
WHERE "publicCompanyId" IS NOT NULL
  AND "score" IS NULL
  AND "fitReason" IS NULL;

-- CreateIndex
CREATE INDEX "CompanyLead_userId_origin_idx" ON "CompanyLead"("userId", "origin");
