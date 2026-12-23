-- Permanent bounced addresses are remembered per user and blocked from every
-- send path (direct, campaign, quick send, replies and follow-ups).
CREATE TABLE "EmailSuppression" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "code" TEXT,
    "sourceMessageId" TEXT,
    "sourceGmailMessageId" TEXT,
    "bouncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmailSuppression_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailSuppression_userId_email_key" ON "EmailSuppression"("userId", "email");

CREATE INDEX "EmailSuppression_userId_bouncedAt_idx" ON "EmailSuppression"("userId", "bouncedAt");

ALTER TABLE "EmailSuppression" ADD CONSTRAINT "EmailSuppression_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
