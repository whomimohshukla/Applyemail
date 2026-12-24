/**
 * Manual-search fallbacks for when automatic email/phone lookup finds
 * nothing (or the user has credits to spend on ContactOut / Apollo
 * directly). These open the provider's own web search prefilled with the
 * person or company — the user finds the detail there, then pastes the
 * email/phone back here and we save it to the contact.
 *
 * ContactOut dashboard search parameters (the shape ContactOut's own
 * preset links use, e.g. /dashboard/search?company=Google&location=India):
 *   nm=<full name>, company=<company name>, location=<place>, page=1
 * Person lookup is deliberately NAME-ONLY (`nm`): forcing company/location
 * either zeroes out results or lets ContactOut's fuzzy company match return
 * unrelated same-name companies ("AskVinny" → "Vinny"). Company lookup uses
 * the company filter without a location so it doesn't over-narrow. Apollo
 * gets the name + company keywords plus structured location filters.
 */

const GENERIC_NAME_TOKENS = new Set([
  "contact", "contacts", "info", "information", "hello", "hi", "team", "teams",
  "careers", "career", "jobs", "job", "hiring", "hr", "human", "resources",
  "talent", "recruiting", "recruitment", "recruiter", "support", "help",
  "admin", "office", "sales", "inbox", "general", "enquiries", "inquiries",
  "greetings", "namaste", "dear", "people", "culture"
]);

/** A generic mailbox word (contact@/careers@/hr@…) is not a searchable name. */
function usablePersonName(fullName: string): string {
  const trimmed = fullName.trim();
  const firstToken = trimmed.split(/[\s._-]+/)[0]?.toLowerCase() ?? "";
  return GENERIC_NAME_TOKENS.has(firstToken) ? "" : trimmed;
}

/**
 * Only real places may filter a manual Apollo search. Values like
 * "Remote-friendly" (stored on some leads) would zero out every result,
 * so they — and other non-places — are dropped.
 */
function usableLocation(location?: string | null): string {
  const value = location?.trim().replace(/\s*\|\s*.*$/, "").trim() ?? "";
  if (!value || value.length < 2) return "";
  if (/^(unknown|n\/a|none|—|--)$/i.test(value)) return "";
  if (/\bremote\b|\bworldwide\b|\banywhere\b|\bglobal(ly)?\b/i.test(value)) return "";
  return value;
}

function usableCompany(companyName?: string | null): string {
  const value = companyName?.trim() ?? "";
  if (!value || value === "No company listed") return "";
  return value;
}

/**
 * ContactOut people search prefilled with the person's name only (`nm`).
 * No company or location filters: those either zero out valid results or let
 * ContactOut's fuzzy company match pull in unrelated same-name companies.
 * Falls back to the company-only search when there is no usable name.
 */
export function contactOutPersonSearchUrl(
  fullName: string,
  companyName?: string | null,
  location?: string | null
): string {
  const name = usablePersonName(fullName);
  if (!name) return contactOutCompanySearchUrl(companyName ?? "", location);
  const params = new URLSearchParams({ login: "success", page: "1", nm: name });
  return `https://contactout.com/dashboard/search?${params.toString()}`;
}

/** Company-only ContactOut search (no location filter so it isn't over-narrowed). */
export function contactOutCompanySearchUrl(companyName: string, _location?: string | null): string {
  const params = new URLSearchParams({ login: "success", page: "1" });
  const company = usableCompany(companyName);
  if (company) params.set("company", company);
  return `https://contactout.com/dashboard/search?${params.toString()}`;
}

/**
 * Apollo people search, filtered to the exact person: name + company +
 * location. Apollo has no free-text company filter in people search (its
 * Company filter selects internal organization IDs), so name and company
 * ride in `keywords` (Apollo matches them across person/company fields),
 * while location uses the structured `person_locations[]` filter. Brackets
 * stay literal to match Apollo's own shared-link shape.
 */
export function apolloPeopleSearchUrl(
  fullName: string,
  companyName?: string | null,
  location?: string | null
): string {
  const keywords = [usablePersonName(fullName) || fullName, usableCompany(companyName)].filter(Boolean).join(" ");
  const place = usableLocation(location);
  const locationParam = place ? `&person_locations[]=${encodeURIComponent(place)}` : "";
  return `https://app.apollo.io/#/people?keywords=${encodeURIComponent(keywords)}${locationParam}`;
}

export function apolloCompanySearchUrl(companyName: string, location?: string | null): string {
  const place = usableLocation(location);
  const locationParam = place ? `&organization_locations[]=${encodeURIComponent(place)}` : "";
  return `https://app.apollo.io/#/companies?keywords=${encodeURIComponent(companyName)}${locationParam}`;
}
