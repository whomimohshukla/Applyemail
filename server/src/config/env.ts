import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  // Bind address. Production EC2 sets 127.0.0.1 so only Nginx can reach the
  // API; the security group never exposes port 4000 to the internet.
  HOST: z.string().default("0.0.0.0"),
  CLIENT_URL: z.string().url().default("http://localhost:5173"),
  API_URL: z.string().url().default("http://localhost:4000"),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().url().default("redis://127.0.0.1:6383/0"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters"),
  OPENAI_API_KEY: z.string().trim().optional(),
  GEMINI_API_KEY: z.string().trim().optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().trim().optional(),
  TAVILY_API_KEY: z.string().trim().optional(),
  STEEL_API_KEY: z.string().trim().optional(),
  TINYFISH_API_KEY: z.string().trim().optional(),
  CONTACTOUT_API_KEY: z.string().trim().optional(),
  PREMIUM_PRICE_USD: z.coerce.number().positive().default(19),
  // Comma-separated emails that bypass plan limits and see unlimited searches.
  ADMIN_EMAILS: z.string().optional(),
  RAZORPAY_KEY_ID: z.string().trim().optional(),
  RAZORPAY_KEY_SECRET: z.string().trim().optional(),
  STRIPE_SECRET_KEY: z.string().trim().optional(),
  STRIPE_PRICE_ID: z.string().trim().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().trim().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GMAIL_REDIRECT_URI: z.string().url().optional(),
  LINKEDIN_CLIENT_ID: z.string().optional(),
  LINKEDIN_CLIENT_SECRET: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_REQUIRE_TLS: z.enum(["true", "false"]).optional().transform((value) =>
    value === undefined ? undefined : value === "true"
  ),
  SMTP_FROM: z.string().optional(),
  // Public Company Feed on-demand refresh. Every feed key is optional so the
  // existing deployment continues to boot unchanged. There is no automatic
  // schedule; refreshes only run when a user requests one.
  FEED_ENABLED: z.enum(["true", "false"]).default("true").transform((value) => value === "true"),
  FEED_REFRESH_COOLDOWN_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  FEED_USER_AGENT: z.string().trim().min(8).max(240).default("ApplyEmailBot/1.0 (+https://applyemail.vercel.app)"),
  FEED_SEC_USER_AGENT: z.string().trim().min(8).max(240).optional(),
  FEED_YC_PAGES: z.coerce.number().int().min(1).max(25).default(6),
  FEED_REMOTIVE_LIMIT: z.coerce.number().int().min(0).max(100).default(100),
  FEED_ARBEITNOW_LIMIT: z.coerce.number().int().min(0).max(100).default(100),
  FEED_SEC_LIMIT: z.coerce.number().int().min(0).max(40).default(20),
  FEED_CAREERS_URLS: z.string().trim().max(4000).optional()
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  const issues = parsedEnv.error.issues
    .map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`)
    .join("\n");

  throw new Error(
    `Server environment configuration is invalid:\n${issues}\n` +
    "Create server/.env from server/.env.example and fill in the required local settings."
  );
}

// Production must never run with development defaults. Catching these at
// boot is far cheaper than discovering them after a deploy: a weak session
// secret or an http:// cookie config silently breaks auth or leaks sessions.
if (parsedEnv.data.NODE_ENV === "production") {
  const problems: string[] = [];
  const { SESSION_SECRET, CLIENT_URL, API_URL } = parsedEnv.data;
  if (SESSION_SECRET.length < 32 || SESSION_SECRET === "replace-with-a-long-random-secret") {
    problems.push("SESSION_SECRET must be a random value of at least 32 characters.");
  }
  for (const [name, value] of [["CLIENT_URL", CLIENT_URL], ["API_URL", API_URL]] as const) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      problems.push(`${name} must be a valid absolute URL.`);
      continue;
    }
    if (url.protocol !== "https:") {
      problems.push(`${name} must use https:// in production so session cookies stay Secure.`);
    }
    if (["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
      problems.push(`${name} cannot point at localhost in production.`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Refusing to start in production:\n  - ${problems.join("\n  - ")}`);
  }
}

export const env = parsedEnv.data;

export function getGeminiApiKey() {
  return env.GEMINI_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY;
}
