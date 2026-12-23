import { prisma } from "../config/database.js";
import { bumpCacheVersion } from "./cache.service.js";

/**
 * Complete a RUNNING campaign once every recipient has settled and no
 * message remains queued or in flight.
 *
 * Called after sends, failures, bounces and replies. Without this a
 * campaign whose last recipient failed to send would stay RUNNING with
 * zero pending recipients forever.
 */
export async function maybeCompleteCampaign(campaignId: string): Promise<boolean> {
  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, userId: true, status: true },
  });
  if (!campaign || campaign.status !== "RUNNING") return false;

  const [pendingContacts, queuedMessages] = await Promise.all([
    prisma.campaignContact.count({
      where: {
        campaignId,
        status: { in: ["PENDING", "SCHEDULED"] },
      },
    }),
    prisma.outreachMessage.count({
      where: {
        campaignId,
        status: { in: ["PENDING_APPROVAL", "APPROVED", "SCHEDULED", "SENDING"] },
      },
    }),
  ]);
  if (pendingContacts > 0 || queuedMessages > 0) return false;

  // Conditional update so a concurrent pause/cancel is never overwritten.
  const completed = await prisma.campaign.updateMany({
    where: { id: campaignId, status: "RUNNING" },
    data: { status: "COMPLETED", completedAt: new Date() },
  });
  if (completed.count > 0) {
    void bumpCacheVersion("campaigns", campaign.userId);
  }
  return completed.count > 0;
}
