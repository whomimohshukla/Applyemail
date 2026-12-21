import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { z } from "zod";
import {
  authorizationCodeGrant,
  buildAuthorizationUrl,
  calculatePKCECodeChallenge,
  randomNonce,
  randomState
} from "openid-client";
import { env } from "../config/env.js";
import { emailAuthCache, hashEmailCode } from "../models/email-auth.cache.js";
import { getCallbackUrl, getOAuthConfiguration, isOAuthProviderConfigured, type OAuthProvider } from "../config/oauth.js";
import { completeGmailConnection } from "./integrations.controller.js";
import { userModel } from "../models/user.model.js";
import {
  getEmailDeliveryConfigurationError,
  isEmailDeliveryConfigured
} from "../services/email.service.js";
import { queueLoginNotification, queueVerificationEmail, queueWelcomeEmail } from "../services/email-queue.service.js";
import { cached } from "../services/cache.service.js";

const emailCodeRequestSchema = z.object({
  intent: z.enum(["login", "signup"]),
  name: z.string().trim().min(1).max(80).optional(),
  email: z.string().trim().email().max(254)
}).strict();

const emailCodeVerifySchema = z.object({
  email: z.string().trim().email().max(254),
  code: z.string().regex(/^\d{6}$/)
}).strict();

const oauthProviderSchema = z.enum(["google", "linkedin"]);

function toPublicUser(user: { id: string; email: string; name: string }, providers: string[]) {
  return { id: user.id, email: user.email, name: user.name, providers };
}

/**
 * Native apps cannot read `Set-Cookie` from a fetch response. We sign the
 * session id exactly like express-session's cookie signer so the app can send
 * it back as a normal `Cookie` header. Logout, expiry and the Postgres session
 * store keep working unchanged.
 */
function signSessionId(sessionId: string, secret: string) {
  const mac = createHmac("sha256", secret).update(sessionId).digest("base64").replace(/=+$/, "");
  return `s:${sessionId}.${mac}`;
}

function isMobileClient(req: Parameters<RequestHandler>[0]) {
  return (req.header("x-client-platform") ?? "").toLowerCase() === "mobile";
}

async function establishSession(req: Parameters<RequestHandler>[0], userId: string) {
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate((error) => (error ? reject(error) : resolve()));
  });
  req.session.userId = userId;
  await new Promise<void>((resolve, reject) => {
    req.session.save((error) => (error ? reject(error) : resolve()));
  });
}

function notifySuccessfulLogin(email: string, name: string, method: string) {
  if (!isEmailDeliveryConfigured()) {
    console.warn("ApplyEmail login notification was skipped because SMTP is not configured.");
    return;
  }
  void queueLoginNotification(email, name, method).catch((error: unknown) => {
    console.error("Could not queue ApplyEmail login notification email.", error);
  });
}

function notifyWelcome(email: string, name: string) {
  if (!isEmailDeliveryConfigured()) return;
  void queueWelcomeEmail(email, name).catch((error: unknown) => {
    console.error("Could not queue ApplyEmail welcome email.", error);
  });
}

const OAUTH_RETURN_PATHS = new Set(["/login", "/signup", "/settings", "/workspace"]);

function resolveReturnPath(value: unknown, fallback: string) {
  return typeof value === "string" && OAUTH_RETURN_PATHS.has(value) ? value : fallback;
}

/** Send the browser back to a known in-app page with a readable error code. */
function redirectToClient(res: Parameters<RequestHandler>[1], path: string, params: Record<string, string> = {}) {
  const url = new URL(path, env.CLIENT_URL);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  res.redirect(url.href);
}

export const getAuthProviders: RequestHandler = (_req, res) => {
  res.json({
    providers: {
      google: isOAuthProviderConfigured("google"),
      linkedin: isOAuthProviderConfigured("linkedin")
    }
  });
};

export const startOAuth: RequestHandler<{ provider: string }> = async (req, res, next) => {
  try {
    const parsedProvider = oauthProviderSchema.safeParse(req.params.provider);
    if (!parsedProvider.success) {
      res.status(404).json({ error: "Sign-in provider not found" });
      return;
    }
    const provider: OAuthProvider = parsedProvider.data;

    const returnTo = resolveReturnPath(req.query.returnTo, req.session.userId ? "/settings" : "/login");
    const linkUserId = req.query.link === "1" && req.session.userId ? req.session.userId : undefined;

    if (!isOAuthProviderConfigured(provider)) {
      redirectToClient(res, returnTo, { error: `${provider}_not_configured`, provider });
      return;
    }

    // A normal sign-in must not inherit a pending Gmail connection.
    delete req.session.gmailAuthUserId;
    delete req.session.gmailAuthState;
    delete req.session.gmailAuthStartedAt;
    delete req.session.gmailReturnTo;

    const configuration = await getOAuthConfiguration(provider);
    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = await calculatePKCECodeChallenge(codeVerifier);
    const state = randomState();
    const nonce = randomNonce();

    req.session.oauth = { provider, state, nonce, codeVerifier, returnTo, linkUserId };
    const url = buildAuthorizationUrl(configuration, {
      redirect_uri: getCallbackUrl(provider),
      scope: "openid profile email",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      nonce
    });

    res.redirect(url.href);
  } catch (error) {
    next(error);
  }
};

export const finishOAuth: RequestHandler<{ provider: string }> = async (req, res, next) => {
  try {
    const parsedProvider = oauthProviderSchema.safeParse(req.params.provider);
    if (!parsedProvider.success) {
      res.status(404).send("Sign-in provider not found.");
      return;
    }
    const provider: OAuthProvider = parsedProvider.data;

    // Gmail reuses this callback because it is the redirect URI already
    // registered on the Google OAuth client. Hand the request to the Gmail
    // connector instead of treating it as a sign-in.
    if (provider === "google" && req.session.gmailAuthUserId) {
      const startedAt = req.session.gmailAuthStartedAt;
      if (typeof startedAt === "number" && Date.now() - startedAt < 15 * 60 * 1000) {
        await completeGmailConnection(req, res, next);
        return;
      }
      delete req.session.gmailAuthUserId;
      delete req.session.gmailAuthState;
      delete req.session.gmailAuthStartedAt;
    }

    const oauth = req.session.oauth;
    if (!oauth || oauth.provider !== provider) {
      redirectToClient(res, "/login", { error: "signin_expired", provider });
      return;
    }
    delete req.session.oauth;
    const returnTo = oauth.returnTo ?? "/login";

    // The provider can send back an error instead of a code (user cancelled,
    // bad redirect URI, disabled app…). Show it in the app, not a stack trace.
    if (typeof req.query.error === "string") {
      redirectToClient(res, returnTo, { error: `${provider}_cancelled`, provider });
      return;
    }

    let tokens;
    try {
      const configuration = await getOAuthConfiguration(provider);
      tokens = await authorizationCodeGrant(
        configuration,
        new URL(req.originalUrl, env.API_URL),
        {
          pkceCodeVerifier: oauth.codeVerifier,
          expectedState: oauth.state,
          expectedNonce: oauth.nonce
        }
      );
    } catch (error) {
      // Never leak provider internals to the browser, but keep the real cause
      // in the server log so a bad client id/secret is easy to spot.
      console.error(`${provider} OAuth token exchange failed.`, error);
      redirectToClient(res, returnTo, { error: `${provider}_signin_failed`, provider });
      return;
    }

    const claims = tokens.claims();
    if (!claims) {
      redirectToClient(res, returnTo, { error: `${provider}_missing_claims`, provider });
      return;
    }
    const email = claims.email;
    if (
      typeof claims.sub !== "string" ||
      typeof email !== "string" ||
      claims.email_verified !== true
    ) {
      redirectToClient(res, returnTo, { error: `${provider}_email_unavailable`, provider });
      return;
    }

    // Settings → connect a provider to the account that is already signed in.
    if (oauth.linkUserId) {
      const linked = await userModel.linkIdentity(oauth.linkUserId, provider, claims.sub);
      redirectToClient(
        res,
        "/settings",
        linked === "conflict"
          ? { error: `${provider}_already_linked` }
          : { linked: provider }
      );
      return;
    }

    const claimName = claims.name;
    const givenName = claims.given_name;
    const familyName = claims.family_name;
    const name =
      (typeof claimName === "string" && claimName.trim()) ||
      [givenName, familyName].filter((part): part is string => typeof part === "string").join(" ").trim() ||
      email;

    const { user, created } = await userModel.findOrCreateFromOAuth({
      provider,
      providerAccountId: claims.sub,
      email: email.toLowerCase(),
      name
    });

    await establishSession(req, user.id);
    notifySuccessfulLogin(user.email, user.name, provider === "google" ? "Google" : "LinkedIn");
    if (created) notifyWelcome(user.email, user.name);
    redirectToClient(res, "/");
  } catch (error) {
    next(error);
  }
};

export const sendEmailCode: RequestHandler = async (req, res, next) => {
  try {
    const input = emailCodeRequestSchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Enter a valid email address and the requested account details." });
      return;
    }
    if (input.data.intent === "signup" && !input.data.name) {
      res.status(400).json({ error: "Enter your name to create an account." });
      return;
    }
    if (!isEmailDeliveryConfigured()) {
      res.status(503).json({ error: `Email sign-in is not configured. ${getEmailDeliveryConfigurationError() ?? "Check SMTP settings in server/.env."}` });
      return;
    }

    const email = input.data.email.toLowerCase();
    const name = input.data.name?.trim() || email;
    const code = randomInt(100_000, 1_000_000).toString();
    const codeHash = hashEmailCode(email, code);
    const deliveryId = randomUUID();
    const created = await emailAuthCache.createChallenge({
      email,
      name,
      intent: input.data.intent,
      codeHash,
      deliveryId,
      code
    });

    if (!created) {
      res.status(429).json({ error: "Please wait a minute before requesting another code." });
      return;
    }

    try {
      await queueVerificationEmail(email, name, deliveryId);
    } catch (error) {
      await emailAuthCache.deleteChallenge(email, codeHash, deliveryId);
      console.error("Could not send ApplyEmail verification email.", error);
      res.status(503).json({ error: "We could not send your verification email. Check the email settings and try again." });
      return;
    }

    res.status(202).json({ message: "Your verification code is queued for delivery." });
  } catch (error) {
    next(error);
  }
};

export const verifyEmailCode: RequestHandler = async (req, res, next) => {
  try {
    const input = emailCodeVerifySchema.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ error: "Enter the email address and six-digit code." });
      return;
    }

    const email = input.data.email.toLowerCase();
    const submittedHash = hashEmailCode(email, input.data.code);
    const verification = await emailAuthCache.consumeChallenge(email, submittedHash);
    if (verification.status !== "verified") {
      res.status(400).json({ error: "That code is invalid or has expired. Request a new one and try again." });
      return;
    }

    const result = verification.intent === "signup"
      ? await userModel.findOrCreateFromVerifiedEmail(email, verification.name)
      : { user: await userModel.findByEmail(email), created: false };
    if (!result.user) {
      res.status(400).json({ error: "That code is invalid or has expired. Request a new one and try again." });
      return;
    }

    await establishSession(req, result.user.id);
    notifySuccessfulLogin(result.user.email, result.user.name, "Email");
    if (result.created) notifyWelcome(result.user.email, result.user.name);
    res.json({
      user: toPublicUser(result.user, ["email"]),
      ...(isMobileClient(req)
        ? { sessionCookie: `applyemail.sid=${signSessionId(req.sessionID, env.SESSION_SECRET)}` }
        : {})
    });
  } catch (error) {
    next(error);
  }
};

export const getCurrentUser: RequestHandler = async (req, res, next) => {
  try {
    if (!req.session.userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const userId = req.session.userId;
    // /auth/me runs on every app boot (and several pages refetch it), so the
    // public profile is cached briefly. Name changes invalidate it in the
    // profile-update handler.
    const payload = await cached(`me:${userId}`, 300, async () => {
      const found = await userModel.findById(userId);
      if (!found) return null;
      return { user: toPublicUser(found, found.identities.map((identity) => identity.provider)) };
    });
    if (!payload) {
      req.session.userId = undefined;
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    res.json(payload);
  } catch (error) {
    next(error);
  }
};

export const logout: RequestHandler = (req, res, next) => {
  req.session.destroy((error) => {
    if (error) {
      next(error);
      return;
    }
    res.clearCookie("applyemail.sid");
    res.status(204).end();
  });
};
