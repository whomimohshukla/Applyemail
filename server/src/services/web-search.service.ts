import { env } from "../config/env.js";

/**
 * Live web-search layer with real-time provider failover.
 *
 * Primary: TinyFish search API
 * Backup:  Steel.dev scrape of a public search-engine results page
 * Fallback: Tavily (legacy key)
 *
 * Every provider is optional. A provider is skipped when its key is not
 * configured, and any failure (network, timeout, 4xx/5xx, unusable payload)
 * transparently rolls over to the next provider so a single bad response never
 * kills a research run.
 */

export type WebSearchProvider = "tinyfish" | "steel" | "tavily";

export type WebSearchResult = {
  title: string;
  url: string;
  content: string;
};

export type ProviderAttempt = {
  provider: WebSearchProvider;
  ok: boolean;
  /** Number of usable results returned. */
  results: number;
  durationMs: number;
  error?: string;
};

export type WebSearchOutcome = {
  results: WebSearchResult[];
  /** Provider that produced the results (null when every provider failed). */
  provider: WebSearchProvider | null;
  attempts: ProviderAttempt[];
  /** True when live providers failed and a recent cached result was reused. */
  cached?: boolean;
};

export type WebSearchOptions = {
  limit?: number;
  providers?: WebSearchProvider[];
  timeoutMs?: number;
  /** Why the search is being run. TinyFish uses this to rank results. */
  purpose?: string;
  /** ISO country code (e.g. "DE") for localized results. */
  location?: string;
  /** ISO language code (e.g. "en"). */
  language?: string;
  /** Result page (0-based). Lets repeat searches reach fresh results. */
  page?: number;
  includeDomains?: string[];
  excludeDomains?: string[];
};

export type WebSearchErrorCategory =
  | "not_configured"
  | "invalid_api_key"
  | "rate_limited"
  | "provider_unavailable"
  | "network_error"
  | "invalid_response";

export class WebSearchError extends Error {
  constructor(
    readonly category: WebSearchErrorCategory,
    readonly attempts: ProviderAttempt[] = []
  ) {
    super("Live web search failed on every configured provider.");
    this.name = "WebSearchError";
  }
}

const SEARCH_ENGINE_HOSTS = new Set([
  "bing.com",
  "duckduckgo.com",
  "google.com",
  "search.yahoo.com",
  "yandex.com"
]);

// A short-lived cache lets a retried run survive a provider outage without
// showing stale results during normal operation: it is only read after every
// live provider has failed.
const SEARCH_CACHE_TTL_MS = 30 * 60 * 1_000;
const SEARCH_CACHE_MAX = 200;
const searchCache = new Map<string, { expiresAt: number; results: WebSearchResult[]; provider: WebSearchProvider }>();

function cacheKeyFor(query: string, limit: number, page = 0) {
  return `${limit}|${Math.max(0, Math.trunc(page))}|${query.trim().toLowerCase()}`;
}

function rememberSearch(key: string, results: WebSearchResult[], provider: WebSearchProvider) {
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest !== undefined) searchCache.delete(oldest);
  }
  searchCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, results, provider });
}

function isSearchEngineHost(hostname: string) {
  const host = hostname.replace(/^www\./, "");
  for (const engine of SEARCH_ENGINE_HOSTS) {
    if (host === engine || host.endsWith(`.${engine}`)) return true;
  }
  return false;
}

function resultLimit(value: string | null, fallback = 8) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(12, Math.max(3, Math.trunc(parsed)));
}

function normalizeUrl(raw: string): string | null {
  if (!raw) return null;
  // Scraped HTML and markdown carry escaped ampersands (&amp; / &#38;), which
  // would otherwise become bogus query keys like "amp;u" and hide redirects.
  let value = raw.trim()
    .replace(/&amp;/gi, "&")
    .replace(/&#38;/g, "&")
    .replace(/&quot;/gi, '"');
  // Unwrap common redirect wrappers (Bing / DuckDuckGo).
  try {
    const parsed = new URL(value, "https://example.com");
    const redirect = parsed.searchParams.get("url") ?? parsed.searchParams.get("uddg");
    if (redirect && /^https?:/i.test(redirect)) value = redirect;
    // Bing wraps organic results as bing.com/ck/a?…&u=a1<base64url>.
    const bingTarget = parsed.searchParams.get("u");
    if (bingTarget) {
      const decoded = bingTarget.startsWith("a1")
        ? Buffer.from(bingTarget.slice(2), "base64url").toString("utf8")
        : decodeURIComponent(bingTarget);
      if (/^https?:/i.test(decoded)) value = decoded;
    }
  } catch {
    // keep original
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (isSearchEngineHost(url.hostname)) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.+|ref|source|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key);
    }
    if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/+$/, "");
    return url.href;
  } catch {
    return null;
  }
}

function stripHtml(value: string) {
  return value
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/\s+/g, " ")
    .trim();
}

function coerceResult(item: unknown): WebSearchResult | null {
  if (!item || typeof item !== "object") return null;
  const record = item as Record<string, unknown>;
  const title = String(record.title ?? record.name ?? record.heading ?? "").trim();
  const url = normalizeUrl(String(record.url ?? record.link ?? record.href ?? record.permalink ?? ""));
  if (!url) return null;
  const content = stripHtml(
    String(record.content ?? record.snippet ?? record.description ?? record.text ?? record.summary ?? "")
  ).slice(0, 2_400);
  return { title: (title || url).slice(0, 300), url, content };
}

function dedupeResults(results: WebSearchResult[], limit = 8) {
  const seen = new Set<string>();
  const out: WebSearchResult[] = [];
  for (const result of results) {
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    out.push(result);
    if (out.length >= limit) break;
  }
  return out;
}

function collectFromPayload(payload: unknown, limit: number): WebSearchResult[] {
  const buckets: unknown[] = [];
  const push = (value: unknown) => {
    if (Array.isArray(value)) buckets.push(...value);
  };
  if (Array.isArray(payload)) {
    push(payload);
  } else if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    push(record.results);
    push(record.data);
    push(record.organic);
    push(record.items);
    push(record.web);
    push(record.hits);
    // Nested { data: { results: [...] } }
    for (const key of ["data", "response", "result", "payload"]) {
      const nested = record[key];
      if (nested && typeof nested === "object") {
        const nestedRecord = nested as Record<string, unknown>;
        push(nestedRecord.results);
        push(nestedRecord.organic);
        push(nestedRecord.items);
        push(nestedRecord.hits);
      }
    }
  }
  return dedupeResults(buckets.map(coerceResult).filter((item): item is WebSearchResult => item !== null), limit);
}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 14_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

/* -------------------------------------------------------------------------- */
/* TinyFish                                                                    */
/* -------------------------------------------------------------------------- */

async function tinyfishSearch(
  query: string,
  limit: number,
  options: WebSearchOptions
): Promise<WebSearchResult[]> {
  const key = env.TINYFISH_API_KEY!;
  const url = new URL("https://api.search.tinyfish.ai");
  url.searchParams.set("query", query);
  // `purpose` is TinyFish's intent signal: the terse query stays keyword-like
  // while the model still knows what the results are for.
  if (options.purpose) url.searchParams.set("purpose", options.purpose.slice(0, 2000));
  if (options.location) url.searchParams.set("location", options.location);
  if (options.language) url.searchParams.set("language", options.language);
  if (options.page && options.page > 0) url.searchParams.set("page", String(Math.min(10, options.page)));
  if (options.includeDomains?.length) url.searchParams.set("include_domains", options.includeDomains.join(","));
  if (options.excludeDomains?.length) url.searchParams.set("exclude_domains", options.excludeDomains.join(","));

  let response: Response;
  try {
    response = await fetchJson(url.href, {
      method: "GET",
      headers: {
        "X-API-Key": key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json"
      }
    });
  } catch {
    throw new WebSearchError("network_error");
  }

  if (response.status === 401 || response.status === 403) throw new WebSearchError("invalid_api_key");
  if (response.status === 429) throw new WebSearchError("rate_limited");
  if (response.status >= 500) throw new WebSearchError("provider_unavailable");
  if (!response.ok) throw new WebSearchError("invalid_response");

  const payload = await response.json().catch(() => null);
  const results = collectFromPayload(payload, limit);
  if (results.length === 0) throw new WebSearchError("invalid_response");
  return results;
}

/* -------------------------------------------------------------------------- */
/* Steel.dev                                                                   */
/* -------------------------------------------------------------------------- */

function extractBingResults(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  // Split on the organic-result opener instead of matching a whole <li>:
  // Bing nests lists inside each result, so a non-greedy </li> match cuts the
  // block before the title. Everything after the opener belongs to the result
  // until the next opener.
  const segments = html.split(/<li\b[^>]*class=["'][^"']*\bb_algo\b[^"']*["'][^>]*>/i).slice(1);
  for (const segment of segments) {
    const head = segment.slice(0, 8_000);
    const anchor = /<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(head);
    if (!anchor) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(anchor[1])?.[1];
    const url = href ? normalizeUrl(href) : null;
    if (!url) continue;
    const snippet = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(head)?.[1] ?? "";
    results.push({
      title: stripHtml(anchor[2]).slice(0, 300) || url,
      url,
      content: stripHtml(snippet).slice(0, 2_400)
    });
    if (results.length >= limit) break;
  }
  return results;
}

function extractDuckDuckGoLite(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const anchorRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(html)) !== null) {
    if (!/result-link/i.test(match[1])) continue;
    const href = /href\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
    const url = href ? normalizeUrl(href) : null;
    if (!url) continue;
    const tail = html.slice(anchorRegex.lastIndex, anchorRegex.lastIndex + 2_500);
    const snippet = /<td[^>]*class=["'][^"']*result-snippet[^"']*["'][^>]*>([\s\S]*?)<\/td>/i.exec(tail)?.[1] ?? "";
    results.push({
      title: stripHtml(match[2]).slice(0, 300) || url,
      url,
      content: stripHtml(snippet).slice(0, 2_400)
    });
    if (results.length >= limit) break;
  }
  return results;
}

function extractDuckDuckGoHtml(html: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  // <a class="result__a" href="…">Title</a> … <a class="result__snippet">…</a>
  const ddgRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]*class="[^"]*result__a|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = ddgRegex.exec(html)) !== null) {
    const url = normalizeUrl(match[1]);
    if (!url) continue;
    const title = stripHtml(match[2]).slice(0, 300);
    const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(match[3])?.[1] ?? "";
    results.push({ title: title || url, url, content: stripHtml(snippet).slice(0, 2_400) });
    if (results.length >= limit) break;
  }
  return results;
}

function extractLinksFromHtml(html: string, limit: number): WebSearchResult[] {
  for (const parse of [extractDuckDuckGoLite, extractBingResults, extractDuckDuckGoHtml]) {
    const results = parse(html, limit);
    if (results.length > 0) return dedupeResults(results, limit);
  }
  return [];
}

function extractLinksFromText(text: string, limit: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  // Markdown links: [Title](https://…)
  const markdownRegex = /\[([^\]]{2,200})\]\((https?:\/\/[^\s)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = markdownRegex.exec(text)) !== null) {
    const url = normalizeUrl(match[2]);
    if (!url) continue;
    const title = match[1].replace(/\s+/g, " ").trim();
    results.push({ title: title || url, url, content: "" });
    if (results.length >= limit) break;
  }
  if (results.length > 0) return dedupeResults(results, limit);

  // Bare URLs
  const bareRegex = /https?:\/\/[^\s<>"')\]]+/g;
  while ((match = bareRegex.exec(text)) !== null) {
    const url = normalizeUrl(match[0]);
    if (!url) continue;
    results.push({ title: url, url, content: "" });
    if (results.length >= limit) break;
  }
  return dedupeResults(results, limit);
}

async function steelScrape(url: string): Promise<{ html: string; text: string }> {
  const key = env.STEEL_API_KEY!;
  const response = await fetchJson("https://api.steel.dev/v1/scrape", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "steel-api-key": key
    },
    body: JSON.stringify({ url, format: ["markdown", "html"], delay: 0 })
  }, 12_000);

  if (response.status === 401 || response.status === 403) throw new WebSearchError("invalid_api_key");
  if (response.status === 429) throw new WebSearchError("rate_limited");
  if (!response.ok) throw new WebSearchError(response.status >= 500 ? "provider_unavailable" : "invalid_response");

  const payload = await response.json().catch(() => null) as unknown;
  if (!payload || typeof payload !== "object") throw new WebSearchError("invalid_response");
  const record = payload as Record<string, unknown>;
  const content = (record.content && typeof record.content === "object" ? record.content : record) as Record<string, unknown>;
  const html = typeof content.html === "string" ? content.html : "";
  const text = [
    typeof content.markdown === "string" ? content.markdown : "",
    typeof content.text === "string" ? content.text : ""
  ].filter(Boolean).join("\n");
  if (!html && !text) throw new WebSearchError("invalid_response");
  return { html, text };
}

async function steelSearch(
  query: string,
  limit: number,
  options: WebSearchOptions
): Promise<WebSearchResult[]> {
  const language = options.language ?? "en";
  const encoded = encodeURIComponent(query);
  const first = (options.page ?? 0) * 10 + 1;
  // Bing is the most reliable server-rendered target. DuckDuckGo Lite is the
  // clean backup; the classic DDG HTML endpoint is usually a bot challenge.
  // Avoid Bing's `cc` parameter: it can switch the page to an empty layout.
  const targets = [
    { url: `https://www.bing.com/search?q=${encoded}&count=20&setlang=${language}&first=${first}`, textFallback: false },
    { url: `https://lite.duckduckgo.com/lite/?q=${encoded}`, textFallback: true }
  ];
  let lastError: WebSearchError | null = null;
  for (const target of targets) {
    try {
      const { html, text } = await steelScrape(target.url);
      const htmlResults = html ? extractLinksFromHtml(html, limit) : [];
      const textResults = target.textFallback && htmlResults.length === 0
        ? extractLinksFromText(text, limit)
        : [];
      // A lone logo/nav link is not a search result; require a plausible set.
      const results = htmlResults.length > 0
        ? htmlResults
        : textResults.length >= 3
          ? textResults
          : [];
      if (results.length > 0) return results;
      lastError = new WebSearchError("invalid_response");
    } catch (error) {
      lastError = error instanceof WebSearchError ? error : new WebSearchError("network_error");
      if (lastError.category === "invalid_api_key" || lastError.category === "rate_limited") throw lastError;
    }
  }
  throw lastError ?? new WebSearchError("provider_unavailable");
}

/* -------------------------------------------------------------------------- */
/* Tavily                                                                      */
/* -------------------------------------------------------------------------- */

async function tavilySearch(query: string, limit: number): Promise<WebSearchResult[]> {
  const key = env.TAVILY_API_KEY!;
  let response: Response;
  try {
    response = await fetchJson("https://api.tavily.com/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: key,
        query,
        search_depth: "advanced",
        max_results: limit,
        include_answer: false,
        include_raw_content: false
      })
    }, 15_000);
  } catch {
    throw new WebSearchError("network_error");
  }
  if (response.status === 401 || response.status === 403) throw new WebSearchError("invalid_api_key");
  if (response.status === 429) throw new WebSearchError("rate_limited");
  if (response.status >= 500) throw new WebSearchError("provider_unavailable");
  if (!response.ok) throw new WebSearchError("invalid_response");
  const payload = await response.json().catch(() => null);
  const results = collectFromPayload(payload, limit);
  if (results.length === 0) throw new WebSearchError("invalid_response");
  return results;
}

/* -------------------------------------------------------------------------- */
/* Orchestration                                                               */
/* -------------------------------------------------------------------------- */

export function configuredSearchProviders(): WebSearchProvider[] {
  const providers: WebSearchProvider[] = [];
  if (env.TINYFISH_API_KEY) providers.push("tinyfish");
  if (env.STEEL_API_KEY) providers.push("steel");
  if (env.TAVILY_API_KEY) providers.push("tavily");
  return providers;
}

export function isWebSearchConfigured() {
  return configuredSearchProviders().length > 0;
}

type SearchProviderConfig = {
  provider: WebSearchProvider;
  run: (query: string, limit: number, options: WebSearchOptions) => Promise<WebSearchResult[]>;
  /** Providers that should never be retried once they fail hard. */
  fatal: WebSearchErrorCategory[];
};

const PROVIDERS: Record<WebSearchProvider, SearchProviderConfig> = {
  tinyfish: { provider: "tinyfish", run: tinyfishSearch, fatal: ["invalid_api_key"] },
  steel: { provider: "steel", run: steelSearch, fatal: ["invalid_api_key"] },
  tavily: { provider: "tavily", run: tavilySearch, fatal: ["invalid_api_key"] }
};

/**
 * Search the live web, rolling over to the next configured provider whenever
 * one fails. Returns the first non-empty result set plus a per-provider trace
 * the UI can surface ("Searched via TinyFish · Steel fallback ready").
 */
export async function searchWeb(
  query: string,
  options: WebSearchOptions = {}
): Promise<WebSearchOutcome> {
  const limit = Math.min(12, Math.max(3, options.limit ?? 8));
  const providers = (options.providers ?? configuredSearchProviders())
    .filter((provider, index, list) => list.indexOf(provider) === index);
  if (providers.length === 0) {
    throw new WebSearchError("not_configured");
  }

  const attempts: ProviderAttempt[] = [];
  const failed = new Set<WebSearchProvider>();
  const key = cacheKeyFor(query, limit, options.page ?? 0);
  const cached = searchCache.get(key);
  const freshCache = cached && cached.expiresAt > Date.now() ? cached : null;

  for (const provider of providers) {
    if (failed.has(provider)) continue;
    const config = PROVIDERS[provider];

    // One quick retry for fast transient failures (connection reset, DNS
    // blip). A timeout already burned its budget, so it rolls over instead.
    for (let providerAttempt = 0; providerAttempt < 2; providerAttempt += 1) {
      const startedAt = Date.now();
      try {
        const results = await config.run(query, limit, options);
        const durationMs = Date.now() - startedAt;
        attempts.push({ provider, ok: true, results: results.length, durationMs });
        if (results.length > 0) {
          rememberSearch(key, results, provider);
          return { results, provider, attempts };
        }
        attempts.push({ provider, ok: false, results: 0, durationMs, error: "empty_results" });
        break;
      } catch (error) {
        const durationMs = Date.now() - startedAt;
        const category = error instanceof WebSearchError ? error.category : "network_error";
        attempts.push({ provider, ok: false, results: 0, durationMs, error: category });
        if (config.fatal.includes(category)) {
          failed.add(provider);
          break;
        }
        const retryable =
          providerAttempt === 0 &&
          durationMs < 5_000 &&
          (category === "network_error" || category === "provider_unavailable");
        if (!retryable) break;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  }

  if (freshCache) {
    return {
      results: freshCache.results,
      provider: freshCache.provider,
      attempts,
      cached: true
    };
  }

  const categories = new Set(attempts.map((attempt) => attempt.error));
  const category: WebSearchErrorCategory = categories.size === 0
    ? "provider_unavailable"
    : categories.has("rate_limited") && categories.size === 1
      ? "rate_limited"
      : categories.has("network_error")
        ? "network_error"
        : "provider_unavailable";
  throw new WebSearchError(category, attempts);
}

export function getWebSearchErrorMessage(error: WebSearchError) {
  const tried = error.attempts.length > 0
    ? ` Tried: ${error.attempts.map((attempt) => `${attempt.provider} (${attempt.error ?? "empty"})`).join(", ")}.`
    : "";
  switch (error.category) {
    case "not_configured":
      return "Live search is not configured. Add TINYFISH_API_KEY, STEEL_API_KEY, or TAVILY_API_KEY to server/.env, then restart the API.";
    case "invalid_api_key":
      return `A live-search provider rejected its API key. Replace the TINYFISH_API_KEY or STEEL_API_KEY value in server/.env.${tried}`;
    case "rate_limited":
      return `Live search is rate-limited on every configured provider. Try again shortly.${tried}`;
    case "network_error":
      return `ApplyEmail could not reach a live-search provider. Check your connection and try again.${tried}`;
    case "provider_unavailable":
      return `Live search is temporarily unavailable.${tried || " Try again in a moment."}`;
    case "invalid_response":
      return `A live-search provider returned an unexpected response.${tried}`;
  }
}

export function summarizeProviderTrace(attempts: ProviderAttempt[]) {
  return attempts.map((attempt) => ({
    provider: attempt.provider,
    ok: attempt.ok,
    results: attempt.results,
    durationMs: attempt.durationMs,
    error: attempt.error ?? null
  }));
}
