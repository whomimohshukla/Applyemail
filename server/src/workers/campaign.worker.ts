import { Queue, Worker } from "bullmq";
import { redis } from "../config/redis.js";
import { logErrorOnce } from "../utils/log-error-once.js";
import { processScheduledEmails, processFollowUps } from "../services/campaign.service.js";
import { syncBouncesForAllAccounts } from "../services/bounce.service.js";

/**
 * Campaign Worker
 * 
 * Background job processor for:
 * - Scheduled email sending
 * - Follow-up processing
 * - Campaign status updates
 */

const CAMPAIGN_QUEUE_NAME = "applyemail-campaigns";

// Lazy-initialized queue and worker
let campaignQueue: Queue | null = null;
let campaignWorker: Worker | null = null;

function getQueue() {
  if (!campaignQueue) {
    campaignQueue = new Queue(CAMPAIGN_QUEUE_NAME, {
      connection: redis,
      defaultJobOptions: {
        removeOnComplete: 100,
        removeOnFail: 500,
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 5000,
        },
      },
    });
  }
  return campaignQueue;
}

function getWorker() {
  if (!campaignWorker) {
    campaignWorker = new Worker(
      CAMPAIGN_QUEUE_NAME,
      async (job) => {
        console.log(`Processing campaign job: ${job.name}`, job.data);

        switch (job.name) {
          case "process-scheduled-emails":
            await processScheduledEmails();
            break;

          case "process-follow-ups":
            await processFollowUps();
            break;

          case "sync-bounces":
            await syncBouncesForAllAccounts();
            break;

          default:
            console.warn(`Unknown job type: ${job.name}`);
        }
      },
      {
        connection: redis,
        concurrency: 3,
      }
    );

    // Event handlers
    campaignWorker.on("completed", (job) => {
      console.log(`Campaign job ${job.id} completed`);
    });

    campaignWorker.on("failed", (job, err) => {
      logErrorOnce(`Campaign job ${job?.id} failed:`, err);
    });

    campaignWorker.on("error", (err) => {
      logErrorOnce("Campaign worker error:", err);
    });
  }
  return campaignWorker;
}

/**
 * Schedule recurring campaign processing
 */
export async function startCampaignWorker() {
  console.log("Starting campaign worker...");

  try {
    const queue = getQueue();
    getWorker(); // Initialize worker
    
    // Process scheduled emails every 2 minutes using repeatable jobs.
    // BullMQ's `every` is in milliseconds.
    await queue.upsertJobScheduler("process-scheduled-emails-recurring", {
      every: 120_000,
    }, { name: "process-scheduled-emails", data: {} });

    // Process due follow-ups every 10 minutes
    await queue.upsertJobScheduler("process-follow-ups-recurring", {
      every: 600_000,
    }, { name: "process-follow-ups", data: {} });

    // Scan Gmail for bounce / Delivery Status Notification messages every
    // 5 minutes so bounced addresses are suppressed and follow-ups cancelled
    // even when the user isn't opening the app.
    await queue.upsertJobScheduler("sync-bounces-recurring", {
      every: 300_000,
    }, { name: "sync-bounces", data: {} });

    console.log("Campaign worker started successfully");
  } catch (error) {
    console.error("Failed to start campaign worker:", error);
    throw error;
  }
}

/**
 * Stop campaign worker gracefully
 */
export async function stopCampaignWorker() {
  console.log("Stopping campaign worker...");
  
  if (campaignWorker) {
    await campaignWorker.close();
  }
  if (campaignQueue) {
    await campaignQueue.close();
  }
  
  console.log("Campaign worker stopped");
}

/**
 * Manually trigger email processing (for testing)
 */
export async function triggerEmailProcessing() {
  await getQueue().add("process-scheduled-emails", {});
}

/**
 * Manually trigger follow-up processing (for testing)
 */
export async function triggerFollowUpProcessing() {
  await getQueue().add("process-follow-ups", {});
}

/**
 * Manually trigger bounce synchronization (for testing)
 */
export async function triggerBounceSync() {
  await getQueue().add("sync-bounces", {});
}

// Export queue getter for external use
export { getQueue as getCampaignQueue };
