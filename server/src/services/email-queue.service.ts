import { Queue, Worker, type Job } from "bullmq";
import { redis } from "../config/redis.js";
import { logErrorOnce } from "../utils/log-error-once.js";
import { emailAuthCache, hashEmailCode } from "../models/email-auth.cache.js";
import {
  deliverEmailVerificationCode,
  deliverLoginNotification,
  deliverWelcomeEmail
} from "./email.service.js";

type EmailJob =
  | { type: "verification"; email: string; name: string; deliveryId: string }
  | { type: "login-notification"; email: string; name: string; method: string }
  | { type: "welcome"; email: string; name: string };

const queueName = "email";
const prefix = "applyemail";
const queueConnection = redis.duplicate();

const emailQueue = new Queue<EmailJob>(queueName, {
  connection: queueConnection,
  prefix,
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: "exponential", delay: 1_000 },
    removeOnComplete: 1_000,
    removeOnFail: 2_000
  }
});

let worker: Worker<EmailJob> | undefined;

emailQueue.on("error", (error) => {
  logErrorOnce("ApplyEmail email queue error.", error);
});

export async function queueVerificationEmail(email: string, name: string, deliveryId: string) {
  const job = await emailQueue.add("verification", {
    type: "verification",
    email,
    name,
    deliveryId
  });
  return job.id;
}

export async function queueLoginNotification(email: string, name: string, method: string) {
  await emailQueue.add("login-notification", {
    type: "login-notification",
    email,
    name,
    method
  });
}

export async function queueWelcomeEmail(email: string, name: string) {
  await emailQueue.add("welcome", {
    type: "welcome",
    email,
    name
  });
}

async function deliver(job: Job<EmailJob>) {
  if (job.data.type === "verification") {
    const codeKey = `applyemail:verification-email:${job.data.deliveryId}`;
    const code = await redis.get(codeKey);
    if (!code) {
      throw new Error("The queued verification code has expired.");
    }
    if (!await emailAuthCache.isChallengeCurrent(job.data.email, hashEmailCode(job.data.email, code))) {
      await redis.del(codeKey);
      return;
    }
    await deliverEmailVerificationCode(job.data.email, job.data.name, code);
    await redis.del(codeKey);
    return;
  }
  if (job.data.type === "welcome") {
    await deliverWelcomeEmail(job.data.email, job.data.name);
    return;
  }
  await deliverLoginNotification(job.data.email, job.data.name, job.data.method);
}

export async function startEmailWorker() {
  // Redis can begin connecting as soon as the rate-limit store issues a command.
  // PING waits for that connection instead of calling connect() a second time.
  await redis.ping();
  worker = new Worker<EmailJob>(queueName, deliver, {
    connection: redis.duplicate(),
    prefix,
    concurrency: 5
  });
  worker.on("failed", (job, error) => {
    logErrorOnce(`ApplyEmail email job ${job?.id ?? "unknown"} failed.`, error);
    if (job?.data.type === "verification" && job.attemptsMade >= (job.opts.attempts ?? 1)) {
      void redis.del(`applyemail:verification-email:${job.data.deliveryId}`).catch((cleanupError: unknown) => {
        console.error("Could not remove expired ApplyEmail verification delivery data.", cleanupError);
      });
    }
  });
  worker.on("error", (error) => {
    logErrorOnce("ApplyEmail email worker error.", error);
  });
  await worker.waitUntilReady();
}

export async function closeEmailQueue() {
  const closeMainRedis = redis.status === "ready"
    ? redis.quit()
    : Promise.resolve(redis.disconnect());
  await Promise.all([
    worker?.close(),
    emailQueue.close(),
    closeMainRedis
  ]);
}
