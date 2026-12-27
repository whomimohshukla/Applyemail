-- Public Company Feed: a shared, privacy-safe company discovery layer.
-- User workspace data stays in private tables; only public company facts,
-- public source links and aggregated community verification counts are read
-- by feed endpoints.

-- CreateEnum
CREATE TYPE "PublicCompanyStatus" AS ENUM ('PUBLIC', 'HIDDEN', 'MERGED');

-- CreateEnum
CREATE TYPE "PublicSignalType" AS ENUM ('HIRING', 'SEED_FUNDING', 'REMOTE', 'NEW_COMPANY', 'EXPANSION');

-- CreateEnum
CREATE TYPE "PublicSourceKind" AS ENUM ('YC', 'JOBS_FEED', 'CAREERS_PAGE', 'SEC_EDGAR', 'FUNDING_NEWS', 'RESEARCHED', 'WEB_SEARCH', 'COMPANY_SITE');

-- CreateEnum
CREATE TYPE "CompanyVerificationType" AS ENUM ('COMPANY_INFO', 'HIRING', 'FUNDING');

-- AlterTable
ALTER TABLE "User" ADD COLUMN "publicFeedOptOut" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CompanyLead" ADD COLUMN "publicCompanyId" TEXT;

-- CreateTable
CREATE TABLE "PublicCompany" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "domain" TEXT,
    "website" TEXT,
    "logoUrl" TEXT,
    "description" TEXT,
    "industry" TEXT,
    "location" TEXT,
    "teamSize" INTEGER,
    "remoteFriendly" BOOLEAN NOT NULL DEFAULT false,
    "status" "PublicCompanyStatus" NOT NULL DEFAULT 'PUBLIC',
    "sourceCount" INTEGER NOT NULL DEFAULT 0,
    "lastVerifiedAt" TIMESTAMP(3),
    "lastSignalAt" TIMESTAMP(3),
    "newestAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicCompany_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicCompanySignal" (
    "id" TEXT NOT NULL,
    "publicCompanyId" TEXT NOT NULL,
    "type" "PublicSignalType" NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "sourceUrl" TEXT NOT NULL,
    "sourceName" TEXT,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "confidence" INTEGER NOT NULL DEFAULT 80,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicCompanySignal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicCompanySource" (
    "id" TEXT NOT NULL,
    "publicCompanyId" TEXT NOT NULL,
    "kind" "PublicSourceKind" NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "lastCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicCompanySource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyVerification" (
    "id" TEXT NOT NULL,
    "publicCompanyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "CompanyVerificationType" NOT NULL DEFAULT 'COMPANY_INFO',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyVerification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PublicCompany_slug_key" ON "PublicCompany"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "PublicCompany_domain_key" ON "PublicCompany"("domain");

-- CreateIndex
CREATE INDEX "PublicCompany_status_newestAt_idx" ON "PublicCompany"("status", "newestAt");

-- CreateIndex
CREATE INDEX "PublicCompany_status_industry_idx" ON "PublicCompany"("status", "industry");

-- CreateIndex
CREATE INDEX "PublicCompany_status_remoteFriendly_idx" ON "PublicCompany"("status", "remoteFriendly");

-- CreateIndex
CREATE INDEX "PublicCompany_normalizedName_idx" ON "PublicCompany"("normalizedName");

-- CreateIndex
CREATE UNIQUE INDEX "PublicCompanySignal_publicCompanyId_dedupeKey_key" ON "PublicCompanySignal"("publicCompanyId", "dedupeKey");

-- CreateIndex
CREATE INDEX "PublicCompanySignal_type_expiresAt_idx" ON "PublicCompanySignal"("type", "expiresAt");

-- CreateIndex
CREATE INDEX "PublicCompanySignal_publicCompanyId_observedAt_idx" ON "PublicCompanySignal"("publicCompanyId", "observedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PublicCompanySource_publicCompanyId_sourceKey_key" ON "PublicCompanySource"("publicCompanyId", "sourceKey");

-- CreateIndex
CREATE INDEX "PublicCompanySource_kind_lastCheckedAt_idx" ON "PublicCompanySource"("kind", "lastCheckedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyVerification_publicCompanyId_userId_type_key" ON "CompanyVerification"("publicCompanyId", "userId", "type");

-- CreateIndex
CREATE INDEX "CompanyVerification_publicCompanyId_createdAt_idx" ON "CompanyVerification"("publicCompanyId", "createdAt");

-- CreateIndex
CREATE INDEX "CompanyVerification_userId_idx" ON "CompanyVerification"("userId");

-- CreateIndex
CREATE INDEX "CompanyLead_publicCompanyId_idx" ON "CompanyLead"("publicCompanyId");

-- AddForeignKey
ALTER TABLE "CompanyLead" ADD CONSTRAINT "CompanyLead_publicCompanyId_fkey" FOREIGN KEY ("publicCompanyId") REFERENCES "PublicCompany"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicCompanySignal" ADD CONSTRAINT "PublicCompanySignal_publicCompanyId_fkey" FOREIGN KEY ("publicCompanyId") REFERENCES "PublicCompany"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublicCompanySource" ADD CONSTRAINT "PublicCompanySource_publicCompanyId_fkey" FOREIGN KEY ("publicCompanyId") REFERENCES "PublicCompany"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyVerification" ADD CONSTRAINT "CompanyVerification_publicCompanyId_fkey" FOREIGN KEY ("publicCompanyId") REFERENCES "PublicCompany"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyVerification" ADD CONSTRAINT "CompanyVerification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
