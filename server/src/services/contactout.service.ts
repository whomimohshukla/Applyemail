/**
 * ContactOut API integration.
 *
 * ContactOut responds in two different shapes depending on the endpoint/API
 * version in use:
 *
 *   Legacy /v1/search:
 *     { status: 200, profile: { emails: [{ value, confidenceLevel }] } }
 *
 *   Current API:
 *     { status_code: 200, profile: { work_email: [...], email: [...] } }
 *
 * Both are normalised below so an existing key keeps working.
 */

const CONTACTOUT_BASE_URL = "https://api.contactout.com";
const CONTACTOUT_TIMEOUT_MS = 20_000;
const EMAIL_PATTERN = /^[^\s@*]+@[^\s@*]+\.[^\s@*]+$/;

type JsonObject = Record<string, unknown>;

export interface ContactSearchParams {
  linkedinUrl?: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  companyDomain?: string;
}

export interface ContactResult {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  fullName: string | null;
  position: string | null;
  company: string | null;
  linkedinUrl: string | null;
  phoneNumber: string | null;
  photoUrl: string | null;
  githubUrl: string | null;
  twitterUrl: string | null;
  facebookUrl: string | null;
  websiteUrl: string | null;
  location: string | null;
  confidence: number;
  creditsUsed: number;
  creditsRemaining: number;
  verified: boolean;
  source: string;
  /** Everything else ContactOut returned for this person. */
  details: ContactOutProfileDetails | null;
}

export class ContactOutError extends Error {
  constructor(
    public readonly code:
      | "INVALID_API_KEY"
      | "SANDBOX_KEY"
      | "INSUFFICIENT_CREDITS"
      | "NOT_FOUND"
      | "RATE_LIMITED"
      | "NETWORK_ERROR"
      | "INVALID_RESPONSE",
    message: string
  ) {
    super(message);
    this.name = "ContactOutError";
  }
}

interface ContactOutHttpResult {
  httpStatus: number;
  json: unknown;
  sandbox: boolean;
}

interface EmailCandidate {
  email: string;
  confidence: number;
  guessed: boolean;
  restricted: boolean;
  work: boolean;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asEmail(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  return EMAIL_PATTERN.test(text) ? text : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    const text = asString(value);
    if (text) return text;
  }
  return null;
}

function confidenceScore(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.min(100, value));
  }
  const text = asString(value)?.toLowerCase() ?? "";
  if (!text) return 0;
  if (text.includes("very high")) return 95;
  if (text.includes("high")) return 90;
  if (text.includes("medium") || text.includes("moderate")) return 60;
  if (text.includes("low")) return 30;
  const parsed = Number(text.replace("%", ""));
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
}

function collectEmailCandidates(
  value: unknown,
  output: EmailCandidate[],
  work: boolean,
  depth = 0
) {
  if (depth > 4 || value === null || value === undefined) return;

  if (typeof value === "string") {
    const email = asEmail(value);
    if (email) {
      output.push({ email, confidence: 0, guessed: false, restricted: false, work });
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) collectEmailCandidates(item, output, work, depth + 1);
    return;
  }

  if (!isJsonObject(value)) return;

  const direct = asEmail(value.value) ?? asEmail(value.email) ?? asEmail(value.address);
  if (direct) {
    output.push({
      email: direct,
      confidence: confidenceScore(value.confidenceLevel ?? value.confidence),
      guessed: value.isGuess === true,
      restricted: value.isRestricted === true,
      work
    });
    return;
  }

  for (const nested of Object.values(value)) {
    if (isJsonObject(nested) || Array.isArray(nested)) {
      collectEmailCandidates(nested, output, work, depth + 1);
    }
  }
}

function extractEmails(response: JsonObject): EmailCandidate[] {
  const data = isJsonObject(response.data) ? response.data : null;
  const candidates: EmailCandidate[] = [];
  const seen = new Set<string>();

  const push = (value: unknown, work: boolean) => {
    const found: EmailCandidate[] = [];
    collectEmailCandidates(value, found, work);
    for (const candidate of found) {
      const key = candidate.email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(candidate);
    }
  };

  for (const profile of profileCandidates(response)) {
    const contactInfo = isJsonObject(profile.contact_info) ? profile.contact_info : null;
    const workEmailStatus = isJsonObject(contactInfo?.work_email_status)
      ? contactInfo.work_email_status
      : isJsonObject(profile.work_email_status)
        ? profile.work_email_status
        : null;

    // Work emails first, then generic/profile emails, then personal emails.
    push(profile.work_email, true);
    push(profile.workEmail, true);
    push(profile.work_emails, true);
    push(contactInfo?.work_emails, true);
    push(workEmailStatus ? Object.keys(workEmailStatus) : null, true);

    push(profile.emails, false);
    push(profile.email, false);
    push(profile.personal_email, false);
    push(profile.personalEmail, false);
    push(contactInfo?.emails, false);
    push(contactInfo?.personal_emails, false);
  }

  push(data?.emails, false);
  push(data?.email, false);
  push(response.emails, false);
  push(response.email, false);

  return candidates.sort((a, b) => {
    if (a.work !== b.work) return a.work ? -1 : 1;
    if (a.guessed !== b.guessed) return a.guessed ? 1 : -1;
    if (a.restricted !== b.restricted) return a.restricted ? 1 : -1;
    return b.confidence - a.confidence;
  });
}

function phoneFromValue(value: unknown): string | null {
  if (typeof value === "string") return asString(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      const phone = phoneFromValue(item);
      if (phone) return phone;
    }
    return null;
  }
  if (isJsonObject(value)) {
    return firstString(value.value, value.number, value.phone, value.phoneNumber);
  }
  return null;
}

function extractPhone(response: JsonObject): string | null {
  const data = isJsonObject(response.data) ? response.data : null;

  const direct =
    phoneFromValue(response.phone) ??
    phoneFromValue(response.phones) ??
    phoneFromValue(response.phoneNumbers) ??
    phoneFromValue(data?.phone) ??
    phoneFromValue(data?.phoneNumbers);
  if (direct) return direct;

  for (const profile of profileCandidates(response)) {
    const contactInfo = isJsonObject(profile.contact_info) ? profile.contact_info : null;
    const phone =
      phoneFromValue(profile.phone) ??
      phoneFromValue(profile.phones) ??
      phoneFromValue(contactInfo?.phones);
    if (phone) return phone;
  }
  return null;
}

function extractCompany(value: unknown): string | null {
  if (isJsonObject(value)) {
    return firstString(value.name, value.company_name, value.companyName, value.title);
  }
  return asString(value);
}

function firstUrl(...values: unknown[]): string | null {
  for (const value of values) {
    if (isJsonObject(value)) {
      const nested = firstUrl(value.url, value.href, value.link, value.value);
      if (nested) return nested;
      continue;
    }
    if (Array.isArray(value)) {
      const nested = firstUrl(...value);
      if (nested) return nested;
      continue;
    }
    const text = asString(value);
    if (text && /^https?:\/\//i.test(text)) return text;
  }
  return null;
}

function extractLocation(response: JsonObject): string | null {
  const data = isJsonObject(response.data) ? response.data : null;

  for (const profile of profileCandidates(response)) {
    const direct = firstString(profile.location, profile.location_name, profile.city);
    if (direct) return direct;

    const parts = [
      firstString(profile.city),
      firstString(profile.state),
      firstString(profile.country)
    ].filter((part): part is string => Boolean(part));
    if (parts.length > 0) return [...new Set(parts)].join(", ");
  }

  const fallback = firstString(data?.location, data?.location_name, data?.city, response.location);
  if (fallback) return fallback;

  const parts = [
    firstString(data?.city),
    firstString(data?.state),
    firstString(data?.country)
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? [...new Set(parts)].join(", ") : null;
}

function extractPhotoUrl(response: JsonObject): string | null {
  const data = isJsonObject(response.data) ? response.data : null;

  for (const profile of profileCandidates(response)) {
    const photo = firstUrl(
      profile.profile_picture_url,
      profile.profile_picture,
      profile.profilePicture,
      profile.profile_pic,
      profile.photo,
      profile.photo_url,
      profile.photoUrl,
      profile.image,
      profile.image_url,
      profile.avatar,
      profile.picture
    );
    if (photo) return photo;
  }

  return firstUrl(data?.profile_picture, data?.photo, data?.image, data?.avatar, response.photo, response.avatar);
}

function extractSocialUrls(response: JsonObject) {
  const data = isJsonObject(response.data) ? response.data : null;
  let githubUrl: string | null = null;
  let twitterUrl: string | null = null;
  let facebookUrl: string | null = null;
  let websiteUrl: string | null = null;

  for (const profile of profileCandidates(response)) {
    const social = isJsonObject(profile.social) ? profile.social : null;
    githubUrl = githubUrl ?? firstUrl(profile.github, profile.github_url, profile.githubUrl, social?.github);
    twitterUrl = twitterUrl ?? firstUrl(profile.twitter, profile.twitter_url, profile.twitterUrl, profile.x, social?.twitter);
    facebookUrl = facebookUrl ?? firstUrl(profile.facebook, profile.facebook_url, profile.facebookUrl, social?.facebook);
    websiteUrl = websiteUrl ?? firstUrl(profile.website, profile.website_url, profile.blog, profile.portfolio, social?.website);
  }

  githubUrl = githubUrl ?? firstUrl(data?.github, data?.github_url);
  twitterUrl = twitterUrl ?? firstUrl(data?.twitter, data?.twitter_url);
  facebookUrl = facebookUrl ?? firstUrl(data?.facebook, data?.facebook_url);
  websiteUrl = websiteUrl ?? firstUrl(data?.website, data?.website_url);

  return { githubUrl, twitterUrl, facebookUrl, websiteUrl };
}

function responseStatus(response: JsonObject, httpStatus: number): number {
  return asNumber(response.status_code) ?? asNumber(response.status) ?? httpStatus;
}

function responseMessage(response: JsonObject): string | null {
  for (const value of [response.message, response.error, response.detail]) {
    const text = asString(value);
    if (text) return text;
    if (isJsonObject(value)) {
      const nested = firstString(value.message, value.error, value.detail);
      if (nested) return nested;
    }
    if (Array.isArray(value)) {
      const parts = value.map((item) => asString(item)).filter((item): item is string => Boolean(item));
      if (parts.length > 0) return parts.join("; ");
    }
  }
  return null;
}

function buildLegacyBody(params: ContactSearchParams): JsonObject {
  if (params.linkedinUrl) return { linkedin_url: params.linkedinUrl };

  const body: JsonObject = {};
  const fullName = [params.firstName, params.lastName].filter(Boolean).join(" ").trim();
  if (params.firstName) body.first_name = params.firstName;
  if (params.lastName) body.last_name = params.lastName;
  if (fullName) body.full_name = fullName;
  if (params.companyName) {
    body.company = params.companyName;
    body.company_name = params.companyName;
  }
  if (params.companyDomain) {
    body.domain = params.companyDomain;
    body.company_domain = params.companyDomain;
  }
  return body;
}

function buildEnrichBody(params: ContactSearchParams): JsonObject {
  const body: JsonObject = { include: ["work_email", "personal_email", "phone"] };

  if (params.linkedinUrl) {
    body.linkedin_url = params.linkedinUrl;
  } else {
    const fullName = [params.firstName, params.lastName].filter(Boolean).join(" ").trim();
    if (fullName) body.full_name = fullName;
    if (params.firstName) body.first_name = params.firstName;
    if (params.lastName) body.last_name = params.lastName;
    if (params.companyName) body.company = [params.companyName];
    if (params.companyDomain) body.company_domain = [params.companyDomain];
  }

  return body;
}

type ContactOutAttempt =
  | { method: "POST"; path: string; body: JsonObject }
  | { method: "GET"; path: string; query?: Record<string, string> };

function buildAttemptUrl(attempt: ContactOutAttempt): string {
  const url = new URL(`${CONTACTOUT_BASE_URL}${attempt.path}`);
  if (attempt.method === "GET" && attempt.query) {
    for (const [key, value] of Object.entries(attempt.query)) {
      if (value.trim() !== "") url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

async function requestContactOut(
  apiKey: string,
  attempt: ContactOutAttempt
): Promise<ContactOutHttpResult> {
  let response: Response;
  try {
    response = await fetch(buildAttemptUrl(attempt), {
      method: attempt.method,
      headers: {
        ...(attempt.method === "POST" ? { "Content-Type": "application/json" } : {}),
        Accept: "application/json",
        token: apiKey,
        // The legacy endpoint documents the Bearer header; the current API
        // documents `token`. Sending both keeps old keys working.
        ...(attempt.path.startsWith("/v1/search") ? { Authorization: `Bearer ${apiKey}` } : {})
      },
      ...(attempt.method === "POST" ? { body: JSON.stringify(attempt.body) } : {}),
      signal: AbortSignal.timeout(CONTACTOUT_TIMEOUT_MS)
    });
  } catch {
    throw new ContactOutError("NETWORK_ERROR", "Failed to connect to ContactOut.");
  }

  const rawText = await response.text();
  let json: unknown = null;
  if (rawText.trim() !== "") {
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
  }

  const sandboxMessage =
    isJsonObject(json) && typeof json.message === "string"
      ? /sample response|book a call with our sales team/i.test(json.message)
      : false;

  return {
    httpStatus: response.status,
    json,
    sandbox: response.headers.get("x-co-sandbox") === "1" || sandboxMessage
  };
}

function assertContactParams(params: ContactSearchParams) {
  const hasLinkedIn = Boolean(params.linkedinUrl?.trim());
  const hasName = Boolean(params.firstName?.trim() || params.lastName?.trim());
  const hasCompany = Boolean(params.companyName?.trim() || params.companyDomain?.trim());

  if (!hasLinkedIn && !(hasName && hasCompany)) {
    throw new ContactOutError(
      "INVALID_RESPONSE",
      "A LinkedIn URL or a name plus company is required to look up a contact."
    );
  }
}

function parseContactResponse(json: unknown, httpStatus: number, creditsUsed: number): ContactResult {
  if (!isJsonObject(json)) {
    throw new ContactOutError(
      "INVALID_RESPONSE",
      "ContactOut returned an unreadable response. Try again in a moment."
    );
  }

  const status = responseStatus(json, httpStatus);
  const message = responseMessage(json);

  // ContactOut returns a docs-style sample profile plus a "book a call" note
  // for sandbox keys. Never persist that as a real person.
  if (message && /sample response|book a call with our sales team/i.test(message)) {
    throw new ContactOutError(
      "SANDBOX_KEY",
      "This ContactOut key is a sandbox/demo key, so ContactOut only returns sample data. Request full API access at contactout.com/meeting."
    );
  }

  if (httpStatus === 401 || httpStatus === 403 || status === 401 || status === 403) {
    if (/no access to endpoint/i.test(message ?? "")) {
      // The key is valid but this account cannot use this particular route.
      // Surface it as a route failure so the caller can try another endpoint.
      throw new ContactOutError(
        "INVALID_RESPONSE",
        message ?? "ContactOut did not grant access to this endpoint."
      );
    }
    if (/credit/i.test(message ?? "")) {
      throw new ContactOutError(
        "INSUFFICIENT_CREDITS",
        message ?? "ContactOut has no credits left for this lookup."
      );
    }
    throw new ContactOutError(
      "INVALID_API_KEY",
      message ?? "ContactOut rejected the saved API key."
    );
  }

  if (httpStatus === 402 || status === 402) {
    throw new ContactOutError(
      "INSUFFICIENT_CREDITS",
      message ?? "ContactOut has no credits left for this lookup."
    );
  }

  if (httpStatus === 429 || status === 429) {
    throw new ContactOutError(
      "RATE_LIMITED",
      message ?? "ContactOut is rate limiting requests. Try again shortly."
    );
  }

  if (httpStatus >= 400 || status >= 400) {
    if (httpStatus === 404 || status === 404) {
      throw new ContactOutError(
        "NOT_FOUND",
        message ?? "ContactOut could not find this person."
      );
    }
    throw new ContactOutError(
      "INVALID_RESPONSE",
      message ?? `ContactOut returned an error (${status}).`
    );
  }

  if (json.success === false) {
    throw new ContactOutError(
      "NOT_FOUND",
      message ?? "ContactOut could not find this person."
    );
  }

  const profileEntries = isJsonObject(json.profiles)
    ? Object.entries(json.profiles).filter((entry): entry is [string, JsonObject] => isJsonObject(entry[1]))
    : [];
  const profileEntry =
    profileEntries.find(([, value]) => isJsonObject(value.contact_info) && Object.keys(value.contact_info).length > 0) ??
    profileEntries[0] ??
    null;
  const profile = isJsonObject(json.profile) ? json.profile : profileEntry?.[1] ?? null;
  const data = isJsonObject(json.data) ? json.data : null;
  const details = profile ? parseProfileDetails(profile) : null;
  const emails = extractEmails(json);
  const email = emails[0] ?? null;
  const phoneNumber = extractPhone(json);

  const fullName = firstString(
    profile?.full_name,
    profile?.fullName,
    profile?.name,
    details?.fullName,
    data?.fullName,
    data?.full_name,
    json.fullName,
    json.full_name
  );

  const nameParts = fullName?.split(/\s+/).filter(Boolean) ?? [];
  const firstName =
    firstString(profile?.first_name, profile?.firstName, data?.firstName, json.firstName) ??
    (nameParts[0] ?? null);
  const lastName =
    firstString(profile?.last_name, profile?.lastName, data?.lastName, json.lastName) ??
    (nameParts.length > 1 ? nameParts.slice(1).join(" ") : null);

  const position = firstString(
    profile?.headline,
    profile?.position,
    profile?.title,
    details?.headline,
    data?.position,
    data?.headline,
    data?.title,
    json.position,
    json.headline
  );

  const company =
    extractCompany(profile?.company) ??
    details?.company?.name ??
    extractCompany(data?.company) ??
    extractCompany(json.company);

  const profileKeyUrl = profileEntry && /^https?:\/\//i.test(profileEntry[0]) ? profileEntry[0] : null;
  const linkedinUrl = firstString(
    profile?.linkedinUrl,
    profile?.linkedin_url,
    profile?.url,
    profile?.linkedin,
    profileKeyUrl,
    data?.linkedinUrl,
    data?.linkedin_url,
    json.linkedinUrl,
    json.linkedin_url
  );

  const profileConfidence = confidenceScore(
    profile?.confidenceLevel ?? data?.confidenceLevel ?? data?.confidence ?? json.confidence
  );
  const confidence = email?.confidence || profileConfidence;

  const workEmailStatus = details && Object.keys(details.workEmailStatus).length > 0
    ? details.workEmailStatus
    : profile && isJsonObject(profile.work_email_status)
      ? profile.work_email_status
      : null;
  const statusForEmail = workEmailStatus && email ? asString(workEmailStatus[email.email]) : null;
  const verifiedStatus = statusForEmail ? /^(verified|valid|deliverable)/i.test(statusForEmail) : false;
  const verified =
    verifiedStatus ||
    json.emailVerified === true ||
    confidence >= 70;
  const effectiveConfidence = verifiedStatus
    ? Math.max(confidence, 90)
    : statusForEmail
      ? Math.max(confidence, 60)
      : confidence;

  const hasProfile = Boolean(
    (profile && Object.keys(profile).length > 0) ||
    profileEntries.length > 0 ||
    (data && Object.keys(data).length > 0)
  );

  if (!email && !phoneNumber && !hasProfile) {
    throw new ContactOutError(
      "NOT_FOUND",
      message ?? "ContactOut could not find this person."
    );
  }

  const fullNameFromParts =
    fullName ??
    (firstName || lastName ? [firstName, lastName].filter(Boolean).join(" ") : null);

  const creditsRemaining =
    asNumber(json.credits_remaining) ??
    asNumber(json.credit) ??
    asNumber(isJsonObject(json.userCredits) ? json.userCredits.email : null) ??
    0;

  const photoUrl = extractPhotoUrl(json);
  const { githubUrl, twitterUrl, facebookUrl, websiteUrl } = extractSocialUrls(json);
  const location = extractLocation(json);

  return {
    email: email?.email ?? null,
    firstName,
    lastName,
    fullName: fullNameFromParts,
    position,
    company,
    linkedinUrl,
    phoneNumber,
    photoUrl,
    githubUrl,
    twitterUrl,
    facebookUrl,
    websiteUrl,
    location,
    confidence: effectiveConfidence,
    creditsUsed,
    creditsRemaining,
    verified,
    source: "contactout",
    details
  };
}

/**
 * Find contact information using ContactOut.
 *
 * When a LinkedIn URL is available we use the Contact Info API
 * (`GET /v1/people/linkedin`) first, which returns work emails and performs
 * real-time verification. We then fall back to the LinkedIn Profile API, the
 * People Enrich API, and finally the legacy search route so older keys keep
 * working.
 */
export async function findContact(
  apiKey: string,
  params: ContactSearchParams
): Promise<ContactResult> {
  if (!apiKey || apiKey.trim() === "") {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is required.");
  }

  assertContactParams(params);

  const linkedinUrl = params.linkedinUrl?.trim();
  const attempts: ContactOutAttempt[] = [
    ...(linkedinUrl
      ? [
          {
            method: "GET" as const,
            path: "/v1/people/linkedin",
            query: { profile: linkedinUrl, email_type: "work" }
          },
          {
            method: "GET" as const,
            path: "/v1/people/linkedin",
            query: { profile: linkedinUrl }
          },
          {
            method: "GET" as const,
            path: "/v1/linkedin/enrich",
            query: { profile: linkedinUrl }
          }
        ]
      : []),
    { method: "POST", path: "/v1/people/enrich", body: buildEnrichBody(params) },
    { method: "POST", path: "/v1/search", body: buildLegacyBody(params) }
  ];

  let lastError: ContactOutError | null = null;
  let bestPartial: ContactResult | null = null;

  for (const attempt of attempts) {
    let result: ContactOutHttpResult;
    try {
      result = await requestContactOut(apiKey, attempt);
    } catch (error) {
      if (error instanceof ContactOutError && error.code === "NETWORK_ERROR") {
        throw error;
      }
      lastError = new ContactOutError(
        "INVALID_RESPONSE",
        error instanceof Error ? error.message : "ContactOut request failed."
      );
      continue;
    }

    if (result.sandbox) {
      throw new ContactOutError(
        "SANDBOX_KEY",
        "This ContactOut key is a sandbox/demo key, so ContactOut only returns sample data. Request full API access at contactout.com/meeting."
      );
    }

    try {
      // A successful lookup costs search credits (plus email/phone credits
      // charged by ContactOut). We record a single lookup credit.
      const parsed = parseContactResponse(result.json, result.httpStatus, 1);
      if (parsed.email) return parsed;
      if (!bestPartial || contactResultScore(parsed) > contactResultScore(bestPartial)) {
        bestPartial = parsed;
      }
    } catch (error) {
      if (!(error instanceof ContactOutError)) throw error;
      lastError = error;

      // Do not hide auth, credit or rate-limit errors behind more requests.
      if (
        error.code === "INVALID_API_KEY" ||
        error.code === "INSUFFICIENT_CREDITS" ||
        error.code === "RATE_LIMITED" ||
        error.code === "SANDBOX_KEY"
      ) {
        break;
      }
    }
  }

  if (bestPartial) return bestPartial;
  throw lastError ?? new ContactOutError("NOT_FOUND", "ContactOut could not find this person.");
}

function contactResultScore(result: ContactResult): number {
  let score = 0;
  if (result.email) score += 10;
  if (result.position) score += 3;
  if (result.company) score += 2;
  if (result.fullName) score += 2;
  if (result.location) score += 1;
  if (result.phoneNumber) score += 1;
  if (result.linkedinUrl) score += 1;
  return score;
}

/**
 * Probe a ContactOut key to confirm it is valid and check whether it is a
 * sandbox/demo key. Uses the lightweight usage-stats endpoint so it does not
 * consume lookup credits.
 */
export async function probeContactOutKey(
  apiKey: string
): Promise<{ sandbox: boolean }> {
  if (!apiKey || apiKey.trim() === "") {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is required.");
  }

  let response: Response;
  try {
    response = await fetch(`${CONTACTOUT_BASE_URL}/v1/stats`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        token: apiKey
      },
      signal: AbortSignal.timeout(8_000)
    });
  } catch {
    throw new ContactOutError("NETWORK_ERROR", "Failed to connect to ContactOut.");
  }

  if (response.status === 401) {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut rejected this API key.");
  }

  if (!response.ok) {
    // 403 can mean "out of credits" or "no access to this endpoint" even for a
    // valid key, so do not block saving it. The first real lookup will surface
    // the specific problem.
    return { sandbox: false };
  }

  const rawText = await response.text();
  let message = "";
  try {
    const parsed: unknown = rawText ? JSON.parse(rawText) : null;
    if (isJsonObject(parsed)) {
      message = firstString(parsed.message) ?? "";
    }
  } catch {
    message = "";
  }

  const sandbox =
    response.headers.get("x-co-sandbox") === "1" ||
    /sample response|book a call with our sales team/i.test(message);

  return { sandbox };
}

const SANDBOX_KEY_MESSAGE =
  "This ContactOut key is a sandbox/demo key, so ContactOut only returns sample data. Request full API access at contactout.com/meeting.";

function throwIfSandbox(result: ContactOutHttpResult) {
  if (result.sandbox) {
    throw new ContactOutError("SANDBOX_KEY", SANDBOX_KEY_MESSAGE);
  }
}

function assertContactOutOk(json: unknown, httpStatus: number): JsonObject {
  if (!isJsonObject(json)) {
    throw new ContactOutError(
      "INVALID_RESPONSE",
      "ContactOut returned an unreadable response. Try again in a moment."
    );
  }

  const status = responseStatus(json, httpStatus);
  const message = responseMessage(json);

  if (message && /sample response|book a call with our sales team/i.test(message)) {
    throw new ContactOutError("SANDBOX_KEY", SANDBOX_KEY_MESSAGE);
  }

  if (httpStatus === 401 || httpStatus === 403 || status === 401 || status === 403) {
    if (/no access to endpoint/i.test(message ?? "")) {
      throw new ContactOutError(
        "INVALID_RESPONSE",
        message ?? "ContactOut did not grant access to this endpoint."
      );
    }
    if (/credit/i.test(message ?? "")) {
      throw new ContactOutError(
        "INSUFFICIENT_CREDITS",
        message ?? "ContactOut has no credits left for this request."
      );
    }
    throw new ContactOutError(
      "INVALID_API_KEY",
      message ?? "ContactOut rejected the saved API key."
    );
  }

  if (httpStatus === 402 || status === 402) {
    throw new ContactOutError(
      "INSUFFICIENT_CREDITS",
      message ?? "ContactOut has no credits left for this request."
    );
  }

  if (httpStatus === 429 || status === 429) {
    throw new ContactOutError(
      "RATE_LIMITED",
      message ?? "ContactOut is rate limiting requests. Try again shortly."
    );
  }

  if (httpStatus >= 400 || status >= 400) {
    if (httpStatus === 404 || status === 404) {
      throw new ContactOutError("NOT_FOUND", message ?? "ContactOut could not find that record.");
    }
    throw new ContactOutError(
      "INVALID_RESPONSE",
      message ?? `ContactOut returned an error (${status}).`
    );
  }

  if (json.success === false) {
    throw new ContactOutError("NOT_FOUND", message ?? "ContactOut could not find that record.");
  }

  return json;
}

function normalizeDomain(value: string): string {
  const text = value.trim().toLowerCase();
  if (!text) return "";
  try {
    const withProtocol = /^https?:\/\//i.test(text) ? text : `https://${text}`;
    return new URL(withProtocol).hostname.replace(/^www\./i, "");
  } catch {
    return text.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0] ?? "";
  }
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => asString(item))
    .filter((item): item is string => Boolean(item));
}

function firstStringArray(value: unknown): string | null {
  return asStringArray(value)[0] ?? null;
}

function socialProfileUrl(value: unknown, host: string): string | null {
  const first = Array.isArray(value) ? value.find((item) => asString(item)) : value;
  const text = asString(first);
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  return `https://${host}/${text.replace(/^@/, "")}`;
}

export interface ContactOutExperience {
  title: string | null;
  company: string | null;
  location: string | null;
  startDate: string | null;
  endDate: string | null;
  current: boolean;
  description: string | null;
  linkedinUrl: string | null;
  domain: string | null;
}

export interface ContactOutEducation {
  school: string | null;
  degree: string | null;
  field: string | null;
  startYear: string | null;
  endYear: string | null;
}

function mapExperience(value: unknown): ContactOutExperience[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item): ContactOutExperience[] => {
      if (typeof item === "string") {
        const text = item.trim();
        return text ? [{ title: text, company: null, location: null, startDate: null, endDate: null, current: false, description: null, linkedinUrl: null, domain: null }] : [];
      }
      if (!isJsonObject(item)) return [];
      return [{
        title: firstString(item.title),
        company: firstString(item.company_name, item.companyName),
        location: firstString(item.locality, item.location),
        startDate: firstString(item.start_date),
        endDate: firstString(item.end_date),
        current: item.is_current === true,
        description: firstString(item.summary, item.description),
        linkedinUrl: firstString(item.linkedin_url),
        domain: firstString(item.domain)
      }];
    })
    .filter((item) => item.title || item.company);
}

function mapEducation(value: unknown): ContactOutEducation[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((item): ContactOutEducation[] => {
      if (typeof item === "string") {
        const text = item.trim();
        return text ? [{ school: text, degree: null, field: null, startYear: null, endYear: null }] : [];
      }
      if (!isJsonObject(item)) return [];
      return [{
        school: firstString(item.school_name, item.school),
        degree: firstString(item.degree),
        field: firstString(item.field_of_study),
        startYear: firstString(item.start_date_year),
        endYear: firstString(item.end_date_year)
      }];
    })
    .filter((item) => item.school || item.degree);
}

export interface ContactOutCompanyDetails {
  name: string | null;
  url: string | null;
  domain: string | null;
  emailDomain: string | null;
  overview: string | null;
  type: string | null;
  size: number | null;
  country: string | null;
  revenue: number | null;
  foundedAt: number | null;
  industry: string | null;
  headquarter: string | null;
  website: string | null;
  logoUrl: string | null;
  specialties: string[];
  locations: string[];
}

export interface ContactOutLanguage {
  name: string | null;
  proficiency: string | null;
}

export interface ContactOutCertification {
  name: string | null;
  authority: string | null;
  license: string | null;
  startYear: number | null;
  endYear: number | null;
}

export interface ContactOutProject {
  title: string | null;
  description: string | null;
  startYear: number | null;
  endYear: number | null;
}

export interface ContactOutPublication {
  title: string | null;
  url: string | null;
  description: string | null;
  publisher: string | null;
  authors: string[];
  year: number | null;
}

export interface ContactOutVolunteering {
  role: string | null;
  companyName: string | null;
  companyUrl: string | null;
  cause: string | null;
  startYear: number | null;
  endYear: number | null;
}

export interface ContactOutProfileDetails {
  fullName: string | null;
  headline: string | null;
  summary: string | null;
  location: string | null;
  country: string | null;
  industry: string | null;
  jobFunction: string | null;
  seniority: string | null;
  workStatus: string | null;
  followers: number | null;
  updatedAt: string | null;
  photoUrl: string | null;
  company: ContactOutCompanyDetails | null;
  skills: string[];
  languages: ContactOutLanguage[];
  certifications: ContactOutCertification[];
  projects: ContactOutProject[];
  publications: ContactOutPublication[];
  volunteering: ContactOutVolunteering[];
  experience: ContactOutExperience[];
  education: ContactOutEducation[];
  emails: string[];
  workEmails: string[];
  personalEmails: string[];
  phones: string[];
  workEmailStatus: Record<string, string>;
  contactAvailability: {
    personalEmail: boolean | null;
    workEmail: boolean | null;
    phone: boolean | null;
  };
}

function boolOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

function parseCompanyDetails(company: JsonObject | null): ContactOutCompanyDetails | null {
  if (!company || Object.keys(company).length === 0) return null;
  return {
    name: firstString(company.name),
    url: firstString(company.url),
    domain: firstString(company.domain),
    emailDomain: firstString(company.email_domain),
    overview: firstString(company.overview, company.description),
    type: firstString(company.type),
    size: asNumber(company.size),
    country: firstString(company.country),
    revenue: asNumber(company.revenue),
    foundedAt: asNumber(company.founded_at),
    industry: firstString(company.industry),
    headquarter: firstString(company.headquarter, company.headquarters),
    website: firstString(company.website),
    logoUrl: firstString(company.logo_url),
    specialties: asStringArray(company.specialties),
    locations: asStringArray(company.locations)
  };
}

/** Normalise every profile field ContactOut returns, not just the email. */
function parseProfileDetails(profile: JsonObject): ContactOutProfileDetails {
  const contact = isJsonObject(profile.contact_info) ? profile.contact_info : null;
  const company = isJsonObject(profile.company) ? profile.company : null;
  const availability = isJsonObject(profile.contact_availability) ? profile.contact_availability : null;
  const workEmailStatus = contact && isJsonObject(contact.work_email_status)
    ? contact.work_email_status
    : isJsonObject(profile.work_email_status)
      ? profile.work_email_status
      : null;
  const phones = Array.isArray(contact?.phones)
    ? contact.phones.map((item) => phoneFromValue(item)).filter((item): item is string => Boolean(item))
    : [];

  return {
    fullName: firstString(profile.full_name, profile.fullName, profile.name),
    headline: firstString(profile.headline, profile.title),
    summary: firstString(profile.summary),
    location: firstString(profile.location),
    country: firstString(profile.country),
    industry: firstString(profile.industry),
    jobFunction: firstString(profile.job_function),
    seniority: firstString(profile.seniority),
    workStatus: firstString(profile.work_status),
    followers: asNumber(profile.followers),
    updatedAt: firstString(profile.updated_at),
    photoUrl: firstString(profile.profile_picture_url, profile.profile_picture, profile.photo_url, profile.photoUrl),
    company: parseCompanyDetails(company),
    skills: asStringArray(profile.skills),
    languages: Array.isArray(profile.languages)
      ? profile.languages.filter(isJsonObject).map((item) => ({
          name: firstString(item.name),
          proficiency: firstString(item.proficiency)
        }))
      : [],
    certifications: Array.isArray(profile.certifications)
      ? profile.certifications.filter(isJsonObject).map((item) => ({
          name: firstString(item.name),
          authority: firstString(item.authority),
          license: firstString(item.license),
          startYear: asNumber(item.start_date_year),
          endYear: asNumber(item.end_date_year)
        }))
      : [],
    projects: Array.isArray(profile.projects)
      ? profile.projects.filter(isJsonObject).map((item) => ({
          title: firstString(item.title),
          description: firstString(item.description),
          startYear: asNumber(item.start_date_year),
          endYear: asNumber(item.end_date_year)
        }))
      : [],
    publications: Array.isArray(profile.publications)
      ? profile.publications.filter(isJsonObject).map((item) => ({
          title: firstString(item.title),
          url: firstString(item.url),
          description: firstString(item.description),
          publisher: firstString(item.publisher),
          authors: asStringArray(item.authors),
          year: asNumber(item.published_on_year)
        }))
      : [],
    volunteering: Array.isArray(profile.volunteering_experiences)
      ? profile.volunteering_experiences.filter(isJsonObject).map((item) => ({
          role: firstString(item.role),
          companyName: firstString(item.company_name),
          companyUrl: firstString(item.company_url),
          cause: firstString(item.cause),
          startYear: asNumber(item.start_date_year),
          endYear: asNumber(item.end_date_year)
        }))
      : [],
    experience: mapExperience(profile.experience),
    education: mapEducation(profile.education),
    emails: asStringArray(contact?.emails),
    workEmails: asStringArray(contact?.work_emails),
    personalEmails: asStringArray(contact?.personal_emails),
    phones,
    workEmailStatus: workEmailStatus
      ? Object.fromEntries(Object.entries(workEmailStatus).flatMap(([email, status]) => {
          const text = asString(status);
          return text ? [[email, text]] : [];
        }))
      : {},
    contactAvailability: {
      personalEmail: boolOrNull(availability?.personal_email),
      workEmail: boolOrNull(availability?.work_email),
      phone: boolOrNull(availability?.phone)
    }
  };
}

/** ContactOut can nest the person under `profile` or a `profiles` map. */
function profileCandidates(response: JsonObject): JsonObject[] {
  const candidates: JsonObject[] = [];
  if (isJsonObject(response.profile)) candidates.push(response.profile);
  if (isJsonObject(response.profiles)) {
    for (const value of Object.values(response.profiles)) {
      if (isJsonObject(value)) candidates.push(value);
    }
  }
  return candidates;
}

export interface ContactOutCompanyProfile {
  name: string | null;
  domain: string | null;
  emailDomain: string | null;
  website: string | null;
  description: string | null;
  industry: string | null;
  location: string | null;
  country: string | null;
  teamSize: number | null;
  foundedYear: number | null;
  logoUrl: string | null;
  linkedinUrl: string | null;
  specialties: string[];
  technologies: string[];
  fundingTotalUsd: number | null;
  fundingStatus: string | null;
}

function parseCompanyProfile(entry: JsonObject, fallbackDomain: string): ContactOutCompanyProfile {
  const funding = isJsonObject(entry.funding) ? entry.funding : null;
  return {
    name: firstString(entry.name, entry.company_name),
    domain: firstString(entry.domain, entry.email_domain) ?? fallbackDomain,
    emailDomain: firstString(entry.email_domain),
    website: firstString(entry.website),
    description: firstString(entry.description, entry.overview),
    industry: firstString(entry.industry),
    location: firstString(entry.headquarter, entry.location),
    country: firstString(entry.country),
    teamSize: asNumber(entry.size) ?? asNumber(entry.employees),
    foundedYear: asNumber(entry.founded_at),
    logoUrl: firstString(entry.logo_url),
    linkedinUrl: firstString(entry.li_vanity, entry.linkedin_url),
    specialties: asStringArray(entry.specialties),
    technologies: asStringArray(entry.technologies),
    fundingTotalUsd: funding ? asNumber(funding.total_funding_usd) : null,
    fundingStatus: funding ? firstString(funding.funding_status) : null
  };
}

const companyProfileCache = new Map<string, { expiresAt: number; value: ContactOutCompanyProfile }>();
const COMPANY_CACHE_MS = 10 * 60 * 1_000;

/**
 * Company data by domain, via POST /v1/domain/enrich. Cached in memory for ten
 * minutes so opening a lead repeatedly does not spend search credits.
 */
export async function enrichCompanyFromDomain(
  apiKey: string,
  domain: string
): Promise<ContactOutCompanyProfile> {
  const normalized = normalizeDomain(domain);
  if (!normalized) {
    throw new ContactOutError("INVALID_RESPONSE", "A company domain is required.");
  }

  const cached = companyProfileCache.get(normalized);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const result = await requestContactOut(apiKey, {
    method: "POST",
    path: "/v1/domain/enrich",
    body: { domains: [normalized] }
  });
  throwIfSandbox(result);
  const json = assertContactOutOk(result.json, result.httpStatus);
  const companies = isJsonObject(json.companies) ? json.companies : null;
  const entry = companies && isJsonObject(companies[normalized]) ? companies[normalized] : null;
  if (!entry || Object.keys(entry).length === 0) {
    throw new ContactOutError("NOT_FOUND", "ContactOut has no company data for this domain.");
  }

  const value = parseCompanyProfile(entry, normalized);
  companyProfileCache.set(normalized, { value, expiresAt: Date.now() + COMPANY_CACHE_MS });
  return value;
}

export interface ContactOutLinkedInProfile {
  linkedinUrl: string | null;
  fullName: string | null;
  headline: string | null;
  company: string | null;
  companyDomain: string | null;
  location: string | null;
  country: string | null;
  summary: string | null;
  photoUrl: string | null;
  githubUrl: string | null;
  twitterUrl: string | null;
  websiteUrl: string | null;
  skills: string[];
  experience: ContactOutExperience[];
  education: ContactOutEducation[];
}

function parseLinkedInProfile(profile: JsonObject, fallbackUrl: string): ContactOutLinkedInProfile {
  const company = isJsonObject(profile.company) ? profile.company : null;

  return {
    linkedinUrl: firstString(profile.url, profile.linkedin_url, profile.linkedinUrl) ?? fallbackUrl,
    fullName: firstString(profile.full_name, profile.fullName, profile.name),
    headline: firstString(profile.headline, profile.title),
    company: company ? firstString(company.name) : firstString(profile.company_name),
    companyDomain: company ? firstString(company.domain, company.email_domain) : null,
    location: firstString(profile.location),
    country: firstString(profile.country),
    summary: firstString(profile.summary),
    photoUrl: firstString(
      profile.profile_picture_url,
      profile.profile_picture,
      profile.photo_url,
      profile.photoUrl
    ),
    githubUrl: socialProfileUrl(profile.github, "github.com"),
    twitterUrl: socialProfileUrl(profile.twitter, "twitter.com"),
    websiteUrl: firstString(profile.website, profile.website_url),
    skills: asStringArray(profile.skills),
    experience: mapExperience(profile.experience),
    education: mapEducation(profile.education)
  };
}

/**
 * Full LinkedIn profile data via GET /v1/linkedin/enrich.
 */
export async function enrichLinkedInProfile(
  apiKey: string,
  linkedinUrl: string
): Promise<ContactOutLinkedInProfile> {
  const result = await requestContactOut(apiKey, {
    method: "GET",
    path: "/v1/linkedin/enrich",
    query: { profile: linkedinUrl }
  });
  throwIfSandbox(result);
  const json = assertContactOutOk(result.json, result.httpStatus);
  const profile = isJsonObject(json.profile) ? json.profile : null;
  if (!profile || Object.keys(profile).length === 0) {
    throw new ContactOutError("NOT_FOUND", "ContactOut could not find this LinkedIn profile.");
  }
  return parseLinkedInProfile(profile, linkedinUrl);
}

export interface ContactOutPerson {
  linkedinUrl: string | null;
  fullName: string | null;
  position: string | null;
  headline: string | null;
  company: string | null;
  companyDomain: string | null;
  location: string | null;
  photoUrl: string | null;
  email: string | null;
  workEmails: string[];
  personalEmails: string[];
  phoneNumbers: string[];
  confidence: number;
  verified: boolean;
  skills: string[];
  experience: ContactOutExperience[];
  details: ContactOutProfileDetails | null;
}

function parsePeopleProfiles(json: JsonObject): ContactOutPerson[] {
  const profiles = isJsonObject(json.profiles) ? json.profiles : null;
  if (!profiles) return [];

  const people: ContactOutPerson[] = [];
  for (const [key, value] of Object.entries(profiles)) {
    if (!isJsonObject(value)) continue;

    const contact = isJsonObject(value.contact_info) ? value.contact_info : null;
    const company = isJsonObject(value.company) ? value.company : null;
    const workEmails = asStringArray(contact?.work_emails);
    const personalEmails = asStringArray(contact?.personal_emails);
    const allEmails = asStringArray(contact?.emails);
    const email = workEmails[0] ?? allEmails[0] ?? personalEmails[0] ?? null;
    const statusMap =
      contact && isJsonObject(contact.work_email_status) ? contact.work_email_status : null;
    const status = statusMap && email ? asString(statusMap[email]) : null;
    const verified = status ? /^(verified|valid|deliverable)/i.test(status) : false;
    const vanity = firstString(value.li_vanity);
    const linkedinUrl = /^https?:\/\//i.test(key)
      ? key
      : vanity
        ? `https://www.linkedin.com/in/${vanity}`
        : null;

    people.push({
      linkedinUrl,
      fullName: firstString(value.full_name, value.fullName),
      position: firstString(value.title),
      headline: firstString(value.headline),
      company: company ? firstString(company.name) : firstString(value.company_name),
      companyDomain: company ? firstString(company.domain, company.email_domain) : null,
      location: firstString(value.location, value.country),
      photoUrl: firstString(value.profile_picture_url, value.profile_picture),
      email,
      workEmails,
      personalEmails,
      phoneNumbers: asStringArray(contact?.phones),
      confidence: verified ? 90 : email ? 60 : 0,
      verified,
      skills: asStringArray(value.skills),
      experience: mapExperience(value.experience),
      details: parseProfileDetails(value)
    });
  }
  return people;
}

export interface ContactOutPeopleSearchParams {
  companyName?: string | null;
  companyDomain?: string | null;
  jobTitles?: string[];
  seniority?: string[];
  location?: string[];
  pageSize?: number;
  page?: number;
  revealInfo?: boolean;
}

/**
 * People Search API: POST /v1/people/search.
 */
export async function searchPeople(
  apiKey: string,
  params: ContactOutPeopleSearchParams
): Promise<ContactOutPerson[]> {
  const requestedPage = Number.isFinite(params.page) ? Math.trunc(params.page ?? 1) : 1;
  const body: JsonObject = {
    page: Math.min(50, Math.max(1, requestedPage)),
    page_size: Math.min(Math.max(params.pageSize ?? 10, 1), 25),
    include_related_job_titles: true,
    reveal_info: params.revealInfo === true,
    detailed_experience: true,
    detailed_education: true
  };

  if (params.companyName?.trim()) body.company = [params.companyName.trim()];
  if (params.companyDomain?.trim()) body.domain = [normalizeDomain(params.companyDomain)];
  if (params.jobTitles?.length) body.job_title = params.jobTitles;
  if (params.seniority?.length) body.seniority = params.seniority;
  if (params.location?.length) body.location = params.location;

  const result = await requestContactOut(apiKey, {
    method: "POST",
    path: "/v1/people/search",
    body
  });
  throwIfSandbox(result);
  const json = assertContactOutOk(result.json, result.httpStatus);
  return parsePeopleProfiles(json);
}

/**
 * Decision Makers API: GET /v1/people/decision-makers.
 */
export async function findDecisionMakers(
  apiKey: string,
  params: {
    domain?: string | null;
    linkedinCompanyUrl?: string | null;
    name?: string | null;
    revealInfo?: boolean;
    page?: number;
  }
): Promise<ContactOutPerson[]> {
  const query: Record<string, string> = {
    reveal_info: params.revealInfo === true ? "true" : "false"
  };
  if (params.domain?.trim()) query.domain = normalizeDomain(params.domain);
  if (params.linkedinCompanyUrl?.trim()) query.linkedin_url = params.linkedinCompanyUrl.trim();
  if (params.name?.trim()) query.name = params.name.trim();
  if (params.page) query.page = String(params.page);

  if (!query.domain && !query.linkedin_url && !query.name) {
    throw new ContactOutError(
      "INVALID_RESPONSE",
      "A company domain, LinkedIn URL, or name is required to find decision makers."
    );
  }

  const result = await requestContactOut(apiKey, {
    method: "GET",
    path: "/v1/people/decision-makers",
    query
  });
  throwIfSandbox(result);
  const json = assertContactOutOk(result.json, result.httpStatus);
  return parsePeopleProfiles(json);
}

export interface ContactOutUsage {
  sandbox: boolean;
  emailQuota: number | null;
  emailRemaining: number | null;
  emailUsed: number | null;
  phoneQuota: number | null;
  phoneRemaining: number | null;
  searchQuota: number | null;
  searchRemaining: number | null;
  verifierQuota: number | null;
  verifierRemaining: number | null;
}

/**
 * API Usage Stats: GET /v1/stats. Returns sandbox: true instead of throwing so
 * the UI can show why lookups are not returning real data.
 */
export async function getUsageStats(apiKey: string): Promise<ContactOutUsage> {
  const result = await requestContactOut(apiKey, { method: "GET", path: "/v1/stats" });

  if (result.sandbox) {
    return {
      sandbox: true,
      emailQuota: null,
      emailRemaining: null,
      emailUsed: null,
      phoneQuota: null,
      phoneRemaining: null,
      searchQuota: null,
      searchRemaining: null,
      verifierQuota: null,
      verifierRemaining: null
    };
  }

  const json = assertContactOutOk(result.json, result.httpStatus);
  const usage = isJsonObject(json.usage) ? json.usage : null;

  return {
    sandbox: false,
    emailQuota: usage ? asNumber(usage.quota) : null,
    emailRemaining: usage ? asNumber(usage.remaining) : null,
    emailUsed: usage ? asNumber(usage.count) : null,
    phoneQuota: usage ? asNumber(usage.phone_quota) : null,
    phoneRemaining: usage ? asNumber(usage.phone_remaining) : null,
    searchQuota: usage ? asNumber(usage.search_quota) : null,
    searchRemaining: usage ? asNumber(usage.search_remaining) : null,
    verifierQuota: usage ? asNumber(usage.verifier_quota) : null,
    verifierRemaining: usage ? asNumber(usage.verifier_remaining) : null
  };
}

/**
 * Verify an email address using ContactOut.
 */
export async function verifyEmail(
  apiKey: string,
  email: string
): Promise<{ valid: boolean; confidence: number; creditsUsed: number }> {
  if (!apiKey || apiKey.trim() === "") {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is required.");
  }

  let response: Response;
  try {
    response = await fetch(`${CONTACTOUT_BASE_URL}/v1/email/verifier`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        token: apiKey
      },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new ContactOutError("NETWORK_ERROR", "Failed to connect to ContactOut.");
  }

  if (response.status === 401 || response.status === 403) {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is invalid or expired.");
  }

  if (response.status === 402) {
    throw new ContactOutError("INSUFFICIENT_CREDITS", "ContactOut has no credits left.");
  }

  if (response.status === 429) {
    throw new ContactOutError("RATE_LIMITED", "ContactOut rate limit exceeded.");
  }

  if (!response.ok) {
    throw new ContactOutError(
      "INVALID_RESPONSE",
      `ContactOut API returned status ${response.status}.`
    );
  }

  const data: unknown = await response.json().catch(() => null);
  if (!isJsonObject(data)) {
    throw new ContactOutError("INVALID_RESPONSE", "ContactOut returned an unreadable response.");
  }

  return {
    valid:
      data.valid === true ||
      data.status === "valid" ||
      data.result === "deliverable" ||
      data.status_code === 200,
    confidence: asNumber(data.confidence) ?? 0,
    creditsUsed: asNumber(data.credits_used) ?? 1
  };
}

/**
 * Get available credits for an API key.
 */
export async function getCredits(apiKey: string): Promise<number> {
  if (!apiKey || apiKey.trim() === "") {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is required.");
  }

  let response: Response;
  try {
    response = await fetch(`${CONTACTOUT_BASE_URL}/v1/credits`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        token: apiKey
      },
      signal: AbortSignal.timeout(5_000)
    });
  } catch {
    throw new ContactOutError("NETWORK_ERROR", "Failed to connect to ContactOut.");
  }

  if (response.status === 401 || response.status === 403) {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is invalid or expired.");
  }

  if (!response.ok) {
    throw new ContactOutError(
      "INVALID_RESPONSE",
      `ContactOut API returned status ${response.status}.`
    );
  }

  const data: unknown = await response.json().catch(() => null);
  if (!isJsonObject(data)) return 0;

  return (
    asNumber(data.credits_remaining) ??
    asNumber(data.credit) ??
    asNumber(data.credits) ??
    0
  );
}

export async function batchFindContacts(
  apiKey: string,
  searches: ContactSearchParams[]
): Promise<ContactResult[]> {
  const results: ContactResult[] = [];

  for (const search of searches) {
    try {
      results.push(await findContact(apiKey, search));
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    } catch (error) {
      if (error instanceof ContactOutError && error.code === "NOT_FOUND") continue;
      throw error;
    }
  }

  return results;
}

/* ------------------------------------------------------------------------- */
/* Diagnostics / test lab                                                      */
/* ------------------------------------------------------------------------- */

export type ContactOutDiagnosticAction =
  | "usage"
  | "company"
  | "linkedin"
  | "people"
  | "decision-makers"
  | "contact"
  | "verify";

export interface ContactOutDiagnosticInput {
  action: ContactOutDiagnosticAction;
  domain?: string;
  companyName?: string;
  companyDomain?: string;
  jobTitles?: string[];
  location?: string;
  linkedinUrl?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  pageSize?: number;
}

export interface ContactOutDiagnosticResult {
  action: ContactOutDiagnosticAction;
  request: {
    method: string;
    path: string;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
  };
  httpStatus: number;
  sandbox: boolean;
  ok: boolean;
  message: string | null;
  normalized: unknown;
  normalizedError: string | null;
  raw: unknown;
}

function safeNormalize(fn: () => unknown): { value: unknown; error: string | null } {
  try {
    return { value: fn(), error: null };
  } catch (error) {
    return { value: null, error: error instanceof Error ? error.message : "Could not parse response." };
  }
}

/**
 * Best-effort contact parse that still returns the fields from sandbox/sample
 * responses so the test lab can show what ContactOut sent.
 */
function contactPreviewFromResponse(json: unknown): ContactResult | null {
  if (!isJsonObject(json)) return null;
  const profile = isJsonObject(json.profile) ? json.profile : {};
  const emails = extractEmails(json);
  const best = emails.find((candidate) => candidate.work && !candidate.guessed) ?? emails[0] ?? null;
  const firstName = firstString(profile.first_name, profile.firstName);
  const lastName = firstString(profile.last_name, profile.lastName);
  const fullName =
    firstString(profile.full_name, profile.fullName, profile.name) ??
    ([firstName, lastName].filter(Boolean).join(" ") || null);
  const socials = extractSocialUrls(json);

  return {
    email: best?.email ?? null,
    firstName,
    lastName,
    fullName,
    position: firstString(profile.title, profile.headline, profile.position),
    company:
      extractCompany(profile.company) ??
      firstString(profile.company_name, profile.companyName),
    linkedinUrl: firstString(profile.url, profile.linkedin_url, profile.linkedinUrl),
    phoneNumber: extractPhone(json),
    photoUrl: extractPhotoUrl(json),
    githubUrl: socials.githubUrl,
    twitterUrl: socials.twitterUrl,
    facebookUrl: socials.facebookUrl,
    websiteUrl: socials.websiteUrl,
    location: extractLocation(json),
    confidence: best?.confidence ?? 0,
    creditsUsed: 0,
    creditsRemaining: 0,
    verified: best ? best.confidence >= 80 && !best.guessed : false,
    source: "contactout",
    details: profileCandidates(json)[0] ? parseProfileDetails(profileCandidates(json)[0]!) : null
  };
}

/**
 * Run a single ContactOut endpoint and return the complete payload without
 * hiding sandbox responses. This powers the in-app test lab so every field the
 * provider returns can be inspected, including sample data from demo keys.
 */
export async function runContactOutDiagnostic(
  apiKey: string,
  input: ContactOutDiagnosticInput
): Promise<ContactOutDiagnosticResult> {
  if (!apiKey || apiKey.trim() === "") {
    throw new ContactOutError("INVALID_API_KEY", "ContactOut API key is required.");
  }

  let attempt: ContactOutAttempt;
  const linkedinUrl = input.linkedinUrl?.trim() || "";

  switch (input.action) {
    case "usage":
      attempt = { method: "GET", path: "/v1/stats" };
      break;
    case "company": {
      const domain = normalizeDomain(input.domain ?? "");
      if (!domain) {
        throw new ContactOutError("INVALID_RESPONSE", "A company domain is required.");
      }
      attempt = { method: "POST", path: "/v1/domain/enrich", body: { domains: [domain] } };
      break;
    }
    case "linkedin":
      if (!linkedinUrl) {
        throw new ContactOutError("INVALID_RESPONSE", "A LinkedIn profile URL is required.");
      }
      attempt = { method: "GET", path: "/v1/linkedin/enrich", query: { profile: linkedinUrl } };
      break;
    case "people": {
      if (!input.companyName?.trim() && !input.companyDomain?.trim()) {
        throw new ContactOutError(
          "INVALID_RESPONSE",
          "A company name or domain is required for people search."
        );
      }
      const body: Record<string, unknown> = {
        page: 1,
        page_size: Math.min(Math.max(input.pageSize ?? 10, 1), 25),
        include_related_job_titles: true,
        reveal_info: true,
        detailed_experience: true,
        detailed_education: true
      };
      if (input.companyName?.trim()) body.company = [input.companyName.trim()];
      if (input.companyDomain?.trim()) body.domain = [normalizeDomain(input.companyDomain)];
      if (input.jobTitles?.length) body.job_title = input.jobTitles;
      if (input.location?.trim()) body.location = [input.location.trim()];
      attempt = { method: "POST", path: "/v1/people/search", body };
      break;
    }
    case "decision-makers": {
      const query: Record<string, string> = { reveal_info: "true" };
      if (input.domain?.trim()) query.domain = normalizeDomain(input.domain);
      if (input.companyName?.trim()) query.name = input.companyName.trim();
      if (!query.domain && !query.name && !linkedinUrl) {
        throw new ContactOutError(
          "INVALID_RESPONSE",
          "A company domain, name, or LinkedIn company URL is required."
        );
      }
      if (linkedinUrl) query.linkedin_url = linkedinUrl;
      attempt = { method: "GET", path: "/v1/people/decision-makers", query };
      break;
    }
    case "contact":
      if (linkedinUrl) {
        attempt = {
          method: "GET",
          path: "/v1/people/linkedin",
          query: { profile: linkedinUrl, email_type: "work" }
        };
      } else {
        const params: ContactSearchParams = {
          firstName: input.firstName,
          lastName: input.lastName,
          companyName: input.companyName,
          companyDomain: input.companyDomain
        };
        if (!params.firstName?.trim() || !(params.companyName?.trim() || params.companyDomain?.trim())) {
          throw new ContactOutError(
            "INVALID_RESPONSE",
            "Provide a LinkedIn URL, or a first name plus company name/domain."
          );
        }
        attempt = { method: "POST", path: "/v1/people/enrich", body: buildEnrichBody(params) };
      }
      break;
    case "verify":
      if (!input.email?.trim()) {
        throw new ContactOutError("INVALID_RESPONSE", "An email address is required.");
      }
      attempt = {
        method: "POST",
        path: "/v1/email/verifier",
        body: { email: input.email.trim() }
      };
      break;
    default:
      throw new ContactOutError("INVALID_RESPONSE", "Unknown ContactOut test action.");
  }

  const result = await requestContactOut(apiKey, attempt);
  const json = result.json;
  const message = isJsonObject(json) ? responseMessage(json) : null;

  let normalized: unknown = null;
  let normalizedError: string | null = null;

  switch (input.action) {
    case "usage": {
      const parsed = safeNormalize(() => {
        if (!isJsonObject(json)) throw new Error("Response is not JSON.");
        return isJsonObject(json.usage) ? json.usage : json;
      });
      normalized = parsed.value;
      normalizedError = parsed.error;
      break;
    }
    case "company": {
      const parsed = safeNormalize(() => {
        const domain = normalizeDomain(input.domain ?? "");
        const companies = isJsonObject(json) && isJsonObject(json.companies) ? json.companies : null;
        const entry =
          (companies && isJsonObject(companies[domain]) ? companies[domain] : null) ??
          (companies ? Object.values(companies).find(isJsonObject) ?? null : null);
        if (!entry) throw new Error("No company entry in the response.");
        return parseCompanyProfile(entry, domain);
      });
      normalized = parsed.value;
      normalizedError = parsed.error;
      break;
    }
    case "linkedin": {
      const parsed = safeNormalize(() => {
        const profile = isJsonObject(json) && isJsonObject(json.profile) ? json.profile : null;
        if (!profile) throw new Error("No profile in the response.");
        return parseLinkedInProfile(profile, linkedinUrl);
      });
      normalized = parsed.value;
      normalizedError = parsed.error;
      break;
    }
    case "people":
    case "decision-makers": {
      const parsed = safeNormalize(() => {
        if (!isJsonObject(json)) throw new Error("Response is not JSON.");
        return parsePeopleProfiles(json);
      });
      normalized = parsed.value;
      normalizedError = parsed.error;
      break;
    }
    case "contact": {
      const parsed = safeNormalize(() => {
        try {
          return parseContactResponse(json, result.httpStatus, 0);
        } catch (error) {
          if (result.sandbox || result.httpStatus < 400) {
            const preview = contactPreviewFromResponse(json);
            if (preview) return preview;
          }
          throw error;
        }
      });
      normalized = parsed.value;
      normalizedError = parsed.error;
      break;
    }
    case "verify": {
      normalized = isJsonObject(json)
        ? {
            valid:
              json.valid === true ||
              json.status === "valid" ||
              json.result === "deliverable" ||
              json.status_code === 200,
            confidence: asNumber(json.confidence) ?? 0,
            creditsUsed: asNumber(json.credits_used) ?? null
          }
        : null;
      break;
    }
  }

  const request: ContactOutDiagnosticResult["request"] = {
    method: attempt.method,
    path: attempt.path
  };
  if (attempt.method === "GET" && attempt.query) request.query = attempt.query;
  if (attempt.method === "POST") request.body = attempt.body;

  return {
    action: input.action,
    request,
    httpStatus: result.httpStatus,
    sandbox: result.sandbox,
    ok: result.httpStatus < 400,
    message,
    normalized,
    normalizedError,
    raw: json
  };
}
