import net from "node:net";
import { app } from "./app.js";
import { env } from "./config/env.js";
import { prisma, sessionPool, startDatabaseKeepAlive, stopDatabaseKeepAlive, warmDatabase } from "./config/database.js";
import { closeEmailQueue, startEmailWorker } from "./services/email-queue.service.js";
import { startCampaignWorker, stopCampaignWorker } from "./workers/campaign.worker.js";
import { startFeedWorker, stopFeedWorker } from "./workers/feed.worker.js";

// On networks where the IPv6 route is broken (common on home/ISP setups),
// Node's Happy Eyeballs (autoSelectFamily) keeps trying the dead IPv6
// address first and every outbound connection — Google OAuth discovery,
// the Neon pooler, provider APIs — stalls until its connect timeout and
// surfaces as a 500. Prefer the first resolved address (IPv4 here) instead;
// hosts that only have IPv6 still work via normal sequential fallback.
net.setDefaultAutoSelectFamily(false);

let server: ReturnType<typeof app.listen> | undefined;
let shuttingDown = false;

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  if (server) {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  }
  stopDatabaseKeepAlive();
  await Promise.all([
    closeEmailQueue(),
    stopCampaignWorker(),
    stopFeedWorker(),
    prisma.$disconnect(),
    sessionPool.end()
  ]);
}

process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));
process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));

// Prime pooled database connections in the background while the listener
// comes up, and keep them alive so the first page load does not pay remote
// TLS/pooler handshakes.
void warmDatabase()
  .catch(() => undefined)
  .then(() => {
    if (!shuttingDown) startDatabaseKeepAlive();
  });

void Promise.all([/*startEmailWorker(), startCampaignWorker()*/])
  .then(() => {
    if (shuttingDown) return;
    server = app.listen(env.PORT, env.HOST, () => {
      console.log(`ApplyEmail API listening on http://${env.HOST}:${env.PORT}`);
      // Start workers after server is up (non-blocking)
      setTimeout(() => {
        startEmailWorker().catch(err => console.error("Email worker failed:", err));
        startCampaignWorker().catch(err => console.error("Campaign worker failed:", err));
        startFeedWorker().catch(err => console.error("Feed worker failed:", err));
      }, 1000);
    });
  })
  .catch((error: unknown) => {
    console.error("Could not start ApplyEmail:", error);
    if (error instanceof Error) {
      console.error("Error details:", error.message);
      console.error("Stack:", error.stack);
    }
  });
