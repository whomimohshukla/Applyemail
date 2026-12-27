import compression from "compression";
import cors from "cors";
import express from "express";
import session from "express-session";
import helmet from "helmet";
import { env } from "./config/env.js";
import { RedisPgSessionStore } from "./config/session-store.js";
import { apiRateLimiter } from "./middleware/rate-limit.js";
import { verifySameOrigin } from "./middleware/verify-origin.js";
import { authRouter } from "./routes/auth.routes.js";
import { researchRouter } from "./routes/research.routes.js";
import { userRouter } from "./routes/user.routes.js";
import { contactsRouter } from "./routes/contacts.routes.js";
import { campaignsRouter } from "./routes/campaigns.routes.js";
import { integrationsRouter } from "./routes/integrations.routes.js";
import { billingRouter } from "./routes/billing.routes.js";
import { assistantRouter } from "./routes/assistant.routes.js";
import { feedRouter } from "./routes/feed.routes.js";

const app = express();

function isLocalDevelopmentOrigin(origin: string) {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  } catch {
    return false;
  }
}

function normalizedOrigin(value: string) {
  try {
    return new URL(value).origin;
  } catch {
    return value;
  }
}

const clientOrigin = normalizedOrigin(env.CLIENT_URL);

// Authorization codes, OAuth state and API keys must never land in logs.
const SENSITIVE_QUERY_KEY = /^(code|state|token|access_token|refresh_token|id_token|api_?key|key|secret|password)$/i;

function redactUrl(rawUrl: string) {
  try {
    const url = new URL(rawUrl, "http://applyemail.local");
    for (const key of [...url.searchParams.keys()]) {
      if (SENSITIVE_QUERY_KEY.test(key)) url.searchParams.set(key, "[redacted]");
    }
    return `${url.pathname}${url.search}`;
  } catch {
    return rawUrl.split("?")[0] ?? rawUrl;
  }
}

app.disable("x-powered-by");
// Escape <, > and & in JSON so a compromised/odd value cannot be used as an
// HTML injection vector if a proxy ever serves JSON as HTML.
app.set("json escape", true);
app.set("trust proxy", env.NODE_ENV === "production" ? 1 : false);
app.use(helmet());
app.use(compression());
app.use(cors({
  origin: (origin, callback) => {
    const allowed = !origin ||
      origin === clientOrigin ||
      (env.NODE_ENV !== "production" && isLocalDevelopmentOrigin(origin));
    callback(null, allowed);
  },
  credentials: true
}));
app.use("/api/v1", apiRateLimiter);
app.use(
  "/api/v1",
  (req, res, next) => {
    const startedAt = Date.now();
    res.on("finish", () => {
      console.log(`[api] ${req.method} ${redactUrl(req.originalUrl)} ${res.statusCode} ${Date.now() - startedAt}ms`);
    });
    next();
  }
);
// JSON bodies carry more than tiny form fields: the paste-a-post flow sends
// the full post text back with the search evidence that shaped it (a long
// job post plus six evidence snippets is easily 20-40 KB). Schemas still cap
// every field, so this ceiling only needs to be comfortably above the largest
// legitimate payload. Resume uploads use their own 8 MB raw parser.
app.use(express.json({ limit: "256kb" }));
app.use(
  session({
    name: "applyemail.sid",
    store: new RedisPgSessionStore(),
    secret: env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    proxy: true,
    cookie: {
      httpOnly: true,
      secure: env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60 * 1000
    }
  })
);
app.use("/api/v1", verifySameOrigin);

app.get("/api/v1/health", (_req, res) => {
  res.json({ status: "ok" });
});
app.use("/api/v1/auth", authRouter);
app.use("/api/v1/research", researchRouter);
app.use("/api/v1/users", userRouter);
app.use("/api/v1/contacts", contactsRouter);
app.use("/api/v1/campaigns", campaignsRouter);
app.use("/api/v1/integrations", integrationsRouter);
app.use("/api/v1/billing", billingRouter);
app.use("/api/v1/assistant", assistantRouter);
app.use("/api/v1/feed", feedRouter);
app.use((_req, res) => {
  res.status(404).json({ error: "Route not found" });
});
app.use((error: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
  console.error(`[api] ${req.method} ${redactUrl(req.originalUrl)} error`, error);
  if (res.headersSent) {
    next(error);
    return;
  }
  if (typeof error === "object" && error !== null && "status" in error && error.status === 413) {
    // Resume uploads have their own 8 MB ceiling; a JSON request that is over
    // the parser limit is almost always an oversized pasted post or resume
    // excerpt, so give an accurate, actionable message instead of the upload
    // wording.
    const isResumeUpload = req.originalUrl.includes("/research/resume");
    res.status(413).json({
      error: isResumeUpload
        ? "Resume files must be 8 MB or smaller."
        : "That request was too large. Shorten the pasted post and try again."
    });
    return;
  }
  // Database/network outages (DNS failures, refused connections) are
  // temporary and retryable; 503 plus a Retry-After hint lets the client show
  // "retry in a moment" instead of a generic "unexpected server error".
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
  if (["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT"].includes(code)) {
    res.setHeader("Retry-After", "5");
    res.status(503).json({ error: "A required service is temporarily unreachable. Please retry in a moment." });
    return;
  }
  // Neon pooler exhaustion/suspension surfaces as a Prisma pool timeout
  // (P2024 / "Timed out fetching a new connection") — also temporary and
  // retryable, not a 500-worthy bug in the request itself.
  const message = typeof error === "object" && error !== null && "message" in error
    ? String((error as { message?: unknown }).message ?? "")
    : "";
  if (code === "P2024" || message.includes("Timed out fetching a new connection") || message.includes("connection pool")) {
    res.setHeader("Retry-After", "10");
    res.status(503).json({ error: "The database is busy or waking up. Please retry in a moment." });
    return;
  }
  res.status(500).json({ error: "An unexpected server error occurred" });
});

export { app };
