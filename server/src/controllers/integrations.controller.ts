import type { RequestHandler } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { 
  getGmailAuthUrl, 
  getGmailTokens, 
  getGmailRedirectUri,
  isGmailReconnectRequired,
  refreshGmailToken,
  GmailError 
} from "../services/gmail.service.js";
import { prisma, sessionPool } from "../config/database.js";
import { env } from "../config/env.js";
import { cacheDel, cached } from "../services/cache.service.js";
import { ContactOutError, probeContactOutKey, runContactOutDiagnostic } from "../services/contactout.service.js";
import { saveMobileGmailAuth, takeMobileGmailAuth } from "../models/gmail-mobile.cache.js";

function safeReturnTo(value: unknown) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return null;
  return trimmed.slice(0, 500);
}

async function saveSession(req: Parameters<RequestHandler>[0]) {
  await new Promise<void>((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

function isMobileClient(req: Parameters<RequestHandler>[0]) {
  return (req.header("x-client-platform") ?? "").toLowerCase() === "mobile";
}

function mobileGmailRedirect(status: "success" | "error", reason?: string) {
  const query = status === "success" ? "status=success" : `status=error&reason=${encodeURIComponent(reason ?? "unknown")}`;
  return `applyemail://gmail-connected?${query}`;
}

async function clearGmailSession(req: Parameters<RequestHandler>[0]) {
  delete req.session.gmailAuthUserId;
  delete req.session.gmailReturnTo;
  delete req.session.gmailAuthState;
  delete req.session.gmailAuthStartedAt;
  await saveSession(req);
}

/**
 * Initiate Gmail OAuth flow
 */
export const initiateGmailAuth: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    // Store user ID in session for callback. Mobile states carry an "m."
    // prefix so the callback can answer the app even if Redis expired.
    const mobile = isMobileClient(req);
    req.session.gmailAuthUserId = userId;
    req.session.gmailAuthState = `${mobile ? "m." : ""}${randomBytes(24).toString("base64url")}`;
    req.session.gmailAuthStartedAt = Date.now();
    delete req.session.oauth;
    const returnTo = safeReturnTo(req.query.returnTo);
    if (returnTo) {
      req.session.gmailReturnTo = returnTo;
    } else {
      delete req.session.gmailReturnTo;
    }
    if (mobile) {
      await saveMobileGmailAuth(req.session.gmailAuthState, { userId });
    }
    await saveSession(req);

    const authUrl = getGmailAuthUrl(req.session.gmailAuthState);

    res.json({
      success: true,
      authUrl,
      mobile,
    });
  } catch (error) {
    if (error instanceof GmailError) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};

/**
 * Finish a Gmail OAuth connection. Shared by the dedicated integrations
 * callback and the Google sign-in callback (the redirect URI registered on
 * the existing Google OAuth client).
 */
export const completeGmailConnection: RequestHandler = async (req, res) => {
  try {
    const { code, error, state } = req.query;

    // Native browsers have a different cookie jar, so the app's pending state
    // is stored in Redis and looked up by the OAuth state instead.
    const isMobileState = typeof state === "string" && state.startsWith("m.");
    const mobileAuth = typeof state === "string" ? await takeMobileGmailAuth(state) : null;
    const redirectFailure = async (reason: string) => {
      await clearGmailSession(req);
      res.redirect(isMobileState ? mobileGmailRedirect("error", reason) : `${env.CLIENT_URL}/settings?error=${reason}`);
    };

    const expectedState = req.session.gmailAuthState;
    if (expectedState && state !== expectedState) {
      await redirectFailure("gmail_state_mismatch");
      return;
    }

    if (error) {
      const reason = typeof error === "string" ? error : "unknown";
      await redirectFailure(`gmail_auth_failed&reason=${encodeURIComponent(reason)}`);
      return;
    }

    if (!code || typeof code !== "string") {
      await redirectFailure("invalid_code");
      return;
    }

    const userId = req.session.gmailAuthUserId ?? mobileAuth?.userId;
    if (!userId) {
      res.redirect(isMobileState ? mobileGmailRedirect("error", "session_expired") : `${env.CLIENT_URL}/settings?error=session_expired`);
      return;
    }

    // Exchange code for tokens
    const tokens = await getGmailTokens(code);

    // Save or update email account
    const existing = await prisma.emailAccount.findUnique({
      where: { userId },
    });

    if (existing) {
      await prisma.emailAccount.update({
        where: { userId },
        data: {
          provider: "gmail",
          email: tokens.email,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          tokenExpiry: new Date(tokens.expiryDate),
          scope: [
            "https://www.googleapis.com/auth/gmail.send",
            "https://www.googleapis.com/auth/gmail.modify",
            "https://www.googleapis.com/auth/gmail.readonly",
          ],
          isActive: true,
        },
      });
    } else {
      await prisma.emailAccount.create({
        data: {
          userId,
          provider: "gmail",
          email: tokens.email,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          tokenExpiry: new Date(tokens.expiryDate),
          scope: [
            "https://www.googleapis.com/auth/gmail.send",
            "https://www.googleapis.com/auth/gmail.modify",
            "https://www.googleapis.com/auth/gmail.readonly",
          ],
          isActive: true,
        },
      });
    }

    // Clear session data
    const returnTo = req.session.gmailReturnTo;
    await clearGmailSession(req);

    if (isMobileState) {
      res.redirect(mobileGmailRedirect("success"));
      return;
    }
    res.redirect(returnTo ? `${env.CLIENT_URL}${returnTo}` : `${env.CLIENT_URL}/settings?success=gmail_connected`);
  } catch (error) {
    console.error("Gmail callback error:", error);
    const state = req.query.state;
    const mobile = typeof state === "string" && state.startsWith("m.");
    res.redirect(mobile ? mobileGmailRedirect("error", "gmail_connection_failed") : `${env.CLIENT_URL}/settings?error=gmail_connection_failed`);
  }
};

/**
 * Handle Gmail OAuth callback (dedicated integrations route)
 */
export const handleGmailCallback: RequestHandler = completeGmailConnection;

/**
 * Get connected email account
 */
export const getEmailAccount: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const emailAccount = await prisma.emailAccount.findUnique({
      where: { userId },
      select: {
        id: true,
        provider: true,
        email: true,
        isActive: true,
        tokenExpiry: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    // The OAuth client and redirect URI are public identifiers, not secrets.
    // Showing them in Settings makes it easy to compare the app with the
    // Google Cloud project that owns the test-user list.
    const oauth = {
      clientId: env.GOOGLE_CLIENT_ID ?? null,
      redirectUri: getGmailRedirectUri()
    };

    if (!emailAccount || !emailAccount.isActive) {
      // isActive=false means disconnected, or that Google revoked the
      // refresh token (invalid_grant) and we marked the account dead — the
      // UI should offer Connect Gmail again in both cases.
      res.json({ connected: false, oauth });
      return;
    }

    // Check if token is expired
    const isExpired = emailAccount.tokenExpiry 
      ? new Date() > emailAccount.tokenExpiry 
      : false;

    res.json({
      connected: true,
      account: {
        ...emailAccount,
        needsRefresh: isExpired,
      },
      oauth,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Disconnect email account
 */
export const disconnectEmailAccount: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    await prisma.emailAccount.update({
      where: { userId },
      data: { isActive: false },
    });

    res.json({
      success: true,
      message: "Email account disconnected",
    });
  } catch (error) {
    next(error);
  }
};

const contactOutKeyCacheKey = (userId: string) => `integrations:contactout-key:${userId}`;

/**
 * Settings loads this key alongside several other requests. Use the small
 * session connection pool and a short cache instead of the Prisma pool, which
 * long research/campaign queries can saturate (P2024) and break the page.
 */
async function loadContactOutKey(userId: string): Promise<string | null> {
  try {
    const { rows } = await sessionPool.query<{ apiKey: string }>(
      `SELECT "apiKey" FROM "ApiCredit"
       WHERE "userId" = $1 AND provider = 'contactout' AND "isActive" = true
       ORDER BY "createdAt" DESC LIMIT 1`,
      [userId]
    );
    return rows[0]?.apiKey ?? null;
  } catch {
    const key = await prisma.apiCredit.findFirst({
      where: { userId, provider: "contactout", isActive: true },
      orderBy: { createdAt: "desc" }
    });
    return key?.apiKey ?? null;
  }
}

/**
 * Get the user's saved ContactOut API key
 */
export const getContactOutKey: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId!;
    const apiKey = await cached(contactOutKeyCacheKey(userId), 300, () => loadContactOutKey(userId));
    res.json({ apiKey });
  } catch (error) {
    next(error);
  }
};

/**
 * Save or replace the user's ContactOut API key
 */
export const saveContactOutKey: RequestHandler = async (req, res, next) => {
  try {
    const input = z.object({ apiKey: z.string().trim().min(8).max(500) }).safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Enter a valid ContactOut API key." });
      return;
    }
    const userId = req.session.userId!;

    let sandbox = false;
    try {
      sandbox = (await probeContactOutKey(input.data.apiKey)).sandbox;
    } catch (probeError) {
      if (probeError instanceof ContactOutError && probeError.code === "INVALID_API_KEY") {
        res.status(400).json({ error: probeError.message });
        return;
      }
      // Network or endpoint errors should not block saving a key the user
      // copied in; the next lookup will surface the real problem.
    }

    const existing = await prisma.apiCredit.findFirst({
      where: { userId, provider: "contactout" },
      orderBy: { createdAt: "desc" }
    });
    const existingMetadata =
      existing && existing.metadata && typeof existing.metadata === "object" && !Array.isArray(existing.metadata)
        ? (existing.metadata as Record<string, unknown>)
        : {};
    const metadata = {
      ...existingMetadata,
      sandbox,
      checkedAt: new Date().toISOString()
    };

    if (existing) {
      await prisma.apiCredit.update({
        where: { id: existing.id },
        data: { apiKey: input.data.apiKey, isActive: true, metadata }
      });
    } else {
      await prisma.apiCredit.create({
        data: {
          userId,
          provider: "contactout",
          apiKey: input.data.apiKey,
          credits: 0,
          creditsUsed: 0,
          isActive: true,
          metadata
        }
      });
    }
    await cacheDel(contactOutKeyCacheKey(userId));
    res.json({
      success: true,
      sandbox,
      message: sandbox
        ? "Key saved, but ContactOut reports it is a sandbox/demo key that only returns sample data. Request full access at contactout.com/meeting."
        : "ContactOut API key saved."
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Run a single ContactOut endpoint with the saved key and return the complete
 * payload. Used by the in-app test lab so company data, LinkedIn profiles,
 * people search, and contact/email lookups can all be verified end to end.
 */
export const testContactOut: RequestHandler = async (req, res, next) => {
  try {
    const input = z
      .object({
        action: z.enum([
          "usage",
          "company",
          "linkedin",
          "people",
          "decision-makers",
          "contact",
          "verify"
        ]),
        domain: z.string().trim().max(300).optional(),
        companyName: z.string().trim().max(300).optional(),
        companyDomain: z.string().trim().max(300).optional(),
        jobTitles: z.array(z.string().trim().min(1).max(120)).max(10).optional(),
        location: z.string().trim().max(200).optional(),
        linkedinUrl: z.string().trim().max(500).optional(),
        firstName: z.string().trim().max(120).optional(),
        lastName: z.string().trim().max(120).optional(),
        email: z.string().trim().max(320).optional(),
        pageSize: z.coerce.number().int().min(1).max(25).optional()
      })
      .safeParse(req.body);

    if (!input.success) {
      res.status(400).json({ error: "Choose a ContactOut test and fill in the required fields." });
      return;
    }

    const userId = req.session.userId!;
    const key = await prisma.apiCredit.findFirst({
      where: { userId, provider: "contactout", isActive: true },
      orderBy: { createdAt: "desc" }
    });

    if (!key?.apiKey) {
      res.status(400).json({ error: "Add a ContactOut API key before running a test." });
      return;
    }

    const result = await runContactOutDiagnostic(key.apiKey, input.data);
    res.json(result);
  } catch (error) {
    if (error instanceof ContactOutError) {
      res.status(error.code === "NETWORK_ERROR" ? 502 : 400).json({
        error: error.message,
        code: error.code
      });
      return;
    }
    next(error);
  }
};

/**
 * Refresh email account tokens
 */
export const refreshEmailTokens: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    const emailAccount = await prisma.emailAccount.findUnique({
      where: { userId },
    });

    if (!emailAccount || !emailAccount.refreshToken) {
      res.status(404).json({ error: "Email account not found or cannot refresh" });
      return;
    }

    const tokens = await refreshGmailToken(emailAccount.refreshToken);

    await prisma.emailAccount.update({
      where: { userId },
      data: {
        accessToken: tokens.accessToken,
        tokenExpiry: new Date(tokens.expiryDate),
      },
    });

    res.json({
      success: true,
      message: "Tokens refreshed successfully",
    });
  } catch (error) {
    if (isGmailReconnectRequired(error) && req.session.userId) {
      await prisma.emailAccount.update({
        where: { userId: req.session.userId },
        data: { isActive: false }
      }).catch(() => undefined);
    }
    if (error instanceof GmailError) {
      res.status(400).json({ error: error.message });
      return;
    }
    next(error);
  }
};
