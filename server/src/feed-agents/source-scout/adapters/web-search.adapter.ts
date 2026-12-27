import { isWebSearchConfigured, searchWeb } from "../../../services/web-search.service.js";
import { isDirectoryHost, registrableDomain } from "../../../services/website-verify.service.js";
import { sanitizePublicUrl } from "../../privacy-sanitizer/privacy-sanitizer.agent.js";
import type { ExtractedCandidate } from "../../types.js";

/**
 * Web Search Enrichment Agent (optional)
 * --------------------------------------
 * Uses the existing TinyFish / Steel / Tavily failover search layer to find
 * the official website for feed companies that came from job feeds without a
 * domain. This is intentionally bounded: only a handful of candidates per run,
 * and a result is accepted only when the domain matches the company name and
 * is not a directory/social host. It never invents funding or hiring claims.
 */

function nameMatchesHost(name: string, host: string): boolean {
  const domain = registrableDomain(host);
  if (!domain) return false;
  const core = domain.split(".")[0]?.replace(/[^a-z0-9]/g, "") ?? "";
  const compactName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return Boolean(core.length >= 3 && compactName.length >= 3 && (compactName.includes(core) || core.includes(compactName)));
}

export async function enrichMissingWebsites(
  candidates: ExtractedCandidate[],
  limit = 5
): Promise<{ enriched: number; skipped: boolean }> {
  if (!isWebSearchConfigured()) return { enriched: 0, skipped: true };
  const targets = candidates.filter((candidate) => !candidate.website).slice(0, Math.max(0, limit));
  let enriched = 0;

  for (const candidate of targets) {
    try {
      const outcome = await searchWeb(
        `"${candidate.name}" official company website`,
        {
          limit: 3,
          purpose: "Find the official website of a company listed in a public startup or job directory."
        }
      );
      for (const result of outcome.results) {
        const url = sanitizePublicUrl(result.url, { rejectDirectory: true });
        if (!url) continue;
        const host = new URL(url).hostname.replace(/^www\./, "");
        if (isDirectoryHost(host) || !nameMatchesHost(candidate.name, host)) continue;
        candidate.website = `https://${host}`;
        candidate.domain = host;
        const sourceUrl = url;
        if (!candidate.sources.some((source) => source.url === sourceUrl)) {
          candidate.sources.push({
            kind: "WEB_SEARCH",
            name: "Public web search",
            url: sourceUrl,
            key: `web-search:${host}`
          });
        }
        enriched += 1;
        break;
      }
    } catch {
      // Enrichment is a best-effort bonus; keep the original candidate.
    }
  }
  return { enriched, skipped: false };
}
