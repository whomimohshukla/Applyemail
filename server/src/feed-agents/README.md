# Public Company Feed — Agent Pipeline

Folder: `server/src/feed-agents/`

This folder contains the bounded, deterministic-first agent pipeline that keeps
ApplyEmail's shared **Company Feed** fresh and privacy-safe. It ingests public
company facts and public signals (hiring, funding, remote) from real sources,
normalizes them, verifies provenance, strips personal data, and publishes only
to the public feed tables.

The feed is separate from every private workspace concept: users, resumes,
prompts, fit scores, contacts, emails, campaigns, and outreach data never enter
this pipeline and are never read by feed endpoints.

## Pipeline at a glance

```text
Public sources
  YC directory API ─┐
  Remotive jobs ────┤
  Arbeitnow jobs ───┼─▶ Source Scout ─▶ Extractor ─▶ Verifier ─▶ Privacy Sanitizer ─▶ Publisher
  SEC EDGAR Form D ─┤     (adapters)     (Zod +      (verdict +   (deterministic     (public tables +
  Careers JSON-LD ──┤                    cleanup)    confidence)  PII/URL guards)    cache version bump)
  Web search ───────┘                                                                        │
                                                                                             ▼
                                                                    PublicCompany / PublicCompanySignal /
                                                                    PublicCompanySource / CompanyVerification
```

The orchestrator (`orchestrator.ts`) wires the stages together and is called by
the BullMQ worker (`server/src/workers/feed.worker.ts`) and manual scripts.

## Agent folders and responsibilities

| Folder | Agent | What it does | README |
| --- | --- | --- | --- |
| `source-scout/` | **Source Scout** | Runs public-source adapters concurrently with per-source failure isolation and respectful rate/timeout bounds. | [`source-scout/README.md`](source-scout/README.md) |
| `source-scout/adapters/` | **Source Adapters** | One adapter per public source: YC, Remotive, Arbeitnow, SEC EDGAR Form D, careers-page `JobPosting` JSON-LD, and optional web-search enrichment. | [`source-scout/adapters/README.md`](source-scout/adapters/README.md) |
| `extractor/` | **Extractor** | Converts loose scout candidates into strict `ExtractedCandidate` records with Zod validation, URL normalization, signal expiry windows, and deduplication. No LLM in the hot path. | [`extractor/README.md`](extractor/README.md) |
| `verifier/` | **Verifier** | Rule-based quality gate. Assigns `publish`, `review`, or `reject` plus a confidence score based on provenance, domain/source presence, and freshness. | [`verifier/README.md`](verifier/README.md) |
| `privacy-sanitizer/` | **Privacy Sanitizer** | Deterministic defense-in-depth rules that strip emails, phone-like sequences, embedded links/HTML, unsafe/private URLs, tracking parameters, and overlong text. | [`privacy-sanitizer/README.md`](privacy-sanitizer/README.md) |
| `publisher/` | **Publisher** | The only writer to `PublicCompany*` tables. Merges verified companies by domain then normalized name, upserts signals/sources, bumps the feed cache version, prunes expired signals, and backfills opted-in researched companies. | [`publisher/README.md`](publisher/README.md) |

Shared contracts live in `types.ts`. The orchestrator lives in
`orchestrator.ts`.

## Public data model

Defined in `server/prisma/schema.prisma` and created by migration
`20261227120000_add_public_company_feed`:

- **`PublicCompany`** — canonical company facts: name, slug, domain, website,
  logo, description, industry, location, team size, remote-friendly flag,
  public `status`, `sourceCount`, `lastVerifiedAt`, `lastSignalAt`, `newestAt`.
- **`PublicCompanySignal`** — time-bound public signal (`HIRING`,
  `SEED_FUNDING`, `REMOTE`, `NEW_COMPANY`, `EXPANSION`) with title, summary,
  source URL/name, `observedAt`, `expiresAt`, confidence, and `dedupeKey`.
- **`PublicCompanySource`** — provenance links (`YC`, `JOBS_FEED`,
  `CAREERS_PAGE`, `SEC_EDGAR`, `FUNDING_NEWS`, `RESEARCHED`, `WEB_SEARCH`,
  `COMPANY_SITE`).
- **`CompanyVerification`** — one row per user + company + verification type;
  manually triggered by signed-in users. Counts are aggregated and rounded.

Private link (never serialized publicly):

- **`CompanyLead.publicCompanyId`** — optional pointer from a user's private
  saved company to the canonical public company. Private lead columns stay
  private.
- **`User.publicFeedOptOut`** — when true, the user's researched companies are
  excluded from backfill and their verification rows are removed.

## Privacy and verification rules

1. **No private data in public responses.** Feed endpoints select only public
   feed columns. They never select users, emails, resumes, prompts, fit
   reasons, scores, contacts, campaigns, or messages.
2. **Sanitizer before write.** Every public string is HTML-decoded/stripped,
   emails and phone-like sequences are removed, embedded URLs are removed from
   text, and URLs are restricted to public HTTP(S) hosts with tracking
   parameters removed. Directory/social profile hosts are rejected as company
   websites.
3. **"Verified by N people" is privacy-safe.**
   - `CompanyVerification` has a unique constraint on
     `(publicCompanyId, userId, type)` so one account can only count once per
     company and verification type.
   - The API never returns a raw count. Below 3 unique users in the last 365
     days it returns `verifiedBy: null`; above that it returns rounded buckets
     (`3+`, `5+`, `10+`, `25+`, `50+`, `100+`).
   - No identity of any verifier is ever exposed. Users who opt out in
     **Settings → Company Feed privacy** have their verifications deleted and
     cannot contribute until they opt back in.
4. **Research backfill is opt-in-friendly.** `backfillResearchedCompanies`
   reads only public company fields from `CompanyLead` for users with
   `publicFeedOptOut = false`. It runs each row through the same
   Extractor → Verifier → Sanitizer → Publisher path and links only that user's
   own lead to the resulting public company.

## Source adapters

| Adapter | Source | Notes |
| --- | --- | --- |
| `yc.adapter.ts` | `https://api.ycombinator.com/v0.1/companies` | Public YC directory pages (`FEED_YC_PAGES`, default 2 = 50 companies per refresh). Stores batch name and links back to the YC company page. Only `Active` companies. |
| `remotive.adapter.ts` | `https://remotive.com/api/remote-jobs?limit=N` | Groups remote jobs by company; creates a `HIRING` signal with a 30-day expiry and marks the company remote-friendly. |
| `arbeitnow.adapter.ts` | `https://www.arbeitnow.com/api/job-board-api` | Groups recent job rows by company; creates a `HIRING` signal; marks remote if any role is remote. Bounded by `FEED_ARBEITNOW_LIMIT`. |
| `sec-edgar.adapter.ts` | SEC EDGAR latest Form D Atom feed | Creates a conservative `SEED_FUNDING` signal: “Filed Form D with the SEC” with a link to the official filing. Never claims an amount or round name. Filters obvious fund/SPV names. |
| `careers.adapter.ts` | Configured URLs (`FEED_CAREERS_URLS`) | Parses schema.org `JobPosting` JSON-LD from public career pages; deterministic, no browser required. |
| `web-search.adapter.ts` | Existing Tavily / TinyFish / Steel search layer | Optional bounded enrichment (default max 4 candidates per refresh) that only fills a missing website when the domain matches the company name and is not a directory/social host. |

Every network request in `source-scout/http.ts` has a timeout and a descriptive
User-Agent (`FEED_USER_AGENT`; SEC can use `FEED_SEC_USER_AGENT`). One source
failing or timing out is recorded in `failures[]` and does not block other
sources.

### Deliberately excluded / licensed-only sources

- Crunchbase, Dealroom, Tracxn, PitchBook: only via licensed APIs, never
  scraped. They are not wired in by default.
- YC Work at a Startup job DB and any source that forbids automated access is
  not scraped. The adapter uses the public directory API already referenced by
  the YC companies page.
- No headless Chromium in the refresh path. The app runs on a 1 GB EC2
  instance; all adapters use plain HTTP + structured data (`fetch` + JSON /
  Atom / JSON-LD).

## Scheduling and manual runs

- **Manual-only refresh:** there is no automatic schedule and no boot scrape.
  `server/src/workers/feed.worker.ts` listens for jobs queued only when a
  signed-in user calls `POST /api/v1/feed/refresh` (or runs a CLI script).
  Concurrency is 1 and a global cooldown (`FEED_REFRESH_COOLDOWN_SECONDS`,
  default 300s) plus a single-flight lock prevent refresh storms. On startup
  the worker removes the legacy `feed-refresh-recurring` scheduler and any
  pending legacy `schedule`/`boot` jobs so existing deployments stop
  refreshing automatically.
- **Catalog cache and seed:** public reads are served from one versioned Redis
  catalog document (stale-while-revalidate), so tab/type/search/cursor
  browsing does not hit Postgres. If the catalog is empty, `feed.service.ts`
  seeds it from opted-in `CompanyLead` public facts only, deduped in a single
  batch, so new accounts see already-researched companies immediately.
- **Manual refresh:**

  ```bash
  cd server
  npm run feed:refresh
  npm run feed:refresh -- --sources=yc,remotive,arbeitnow,sec
  npm run feed:refresh -- --careers=https://example.com/careers --enrich=0
  ```

- **Backfill researched companies:**

  ```bash
  cd server
  npm run feed:backfill -- --limit=300
  ```

Environment knobs (all optional, see `server/.env.example`):

| Variable | Default | Purpose |
| --- | --- | --- |
| `FEED_ENABLED` | `true` | Allow manual feed refreshes (false keeps stored feed available) |
| `FEED_REFRESH_COOLDOWN_SECONDS` | `300` | Minimum seconds between user-requested refreshes (global, 30–3600) |
| `FEED_USER_AGENT` | `ApplyEmailBot/1.0 (+https://applyemail.vercel.app)` | Descriptive User-Agent for public source requests |
| `FEED_SEC_USER_AGENT` | falls back to `FEED_USER_AGENT` | SEC recommends a contact-bearing User-Agent |
| `FEED_YC_PAGES` | `2` | YC directory pages per refresh (1–10; 25 companies/page) |
| `FEED_REMOTIVE_LIMIT` | `50` | Max Remotive jobs per refresh (0 disables) |
| `FEED_ARBEITNOW_LIMIT` | `30` | Max Arbeitnow rows per refresh (0 disables) |
| `FEED_SEC_LIMIT` | `10` | Max Form D candidates per refresh (0 disables) |
| `FEED_CAREERS_URLS` | empty | Comma-separated public careers page URLs with `JobPosting` JSON-LD |

## Feed API

Mounted at `/api/v1/feed`:

| Method | Route | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/feed?tab=latest\|hiring\|funding\|new\|remote&type=b2b\|fintech\|healthcare\|proptech\|industrials\|consumer\|education\|services\|other&q=&cursor=&limit=` | Public | Infinite-scroll list with cursor pagination, deterministic company-type filter and per-type counts. Served from the cached catalog. |
| `GET` | `/feed/companies/:idOrSlug` | Public | Company detail including active signals and public sources. |
| `POST` | `/feed/companies/:idOrSlug/save` | Session | Saves the company into the caller's private Companies workspace using `findOrCreateCompanyLead`. |
| `POST` | `/feed/companies/:idOrSlug/verify` | Session | Adds an anonymous verification (idempotent per user/company/type). |
| `POST` | `/feed/refresh` | Session | Requests an on-demand refresh. Single-flight; returns `queued` (202), `running`, or `cooldown` with `retryAfterSeconds`/`Retry-After`. |
| `GET` | `/feed/refresh/status` | Session | Returns refresh state, timestamps, cooldown TTL, last error, and summary counts for polling. |
| `GET` | `/users/me/feed-preferences` | Session | Returns `{ publicFeedOptOut }`. |
| `PATCH` | `/users/me/feed-preferences` | Session | Updates opt-out; opting out deletes the user's verification rows. |

Feed responses contain only fields from `PublicCompany*` and a rounded
`verifiedBy` string. Raw `CompanyVerification` counts are never returned.

### Caching

- Uses the existing fail-open Redis JSON cache (`services/cache.service.ts`).
- One versioned catalog document holds every public company (with up to six
  active signals merged and rounded verification buckets), so tabs, type
  filters, search and cursor pages are all computed in memory without extra
  database queries. Company detail responses are cached separately by slug/id.
- Writes bump `version:feed:global`, rotating the catalog key; verify and
  opt-out also bump it. Detail keys expire by TTL (120s) and are served with
  stale-while-revalidate, so updates become visible shortly after a write.
- Redis outage degrades to direct Postgres reads; no feed request fails because
  of cache unavailability.

## Web UI

- Route: `/feed`, sidebar item **Company Feed**.
- `client/src/pages/FeedPage.tsx` + `client/src/lib/feed-api.ts`.
- Single infinite-scroll column/grid (1/2/3 columns by viewport) with
  `IntersectionObserver` auto-loading; **no pagination controls**.
- Filters: four tabs (All, Hiring, Funding, Remote), company-type chips
  (B2B/SaaS, Fintech, Healthcare, PropTech, Industrials, Consumer, Education,
  Services & consulting, Other) with counts, and one search box.
- The refresh button asks the server for an on-demand refresh, polls status,
  shows cooldown/feedback, and reloads when done. Nothing refreshes on a timer.
- Crisp, solid-surface cards with colour-coded signal types, verified badge,
  Save, Verify, Details drawer with full signals/sources, loading/empty/error
  states. No blur filters or glass effects.
- Settings → **Company Feed privacy** exposes the opt-out switch.

## Extending a source

1. Add `adapters/<name>.adapter.ts` exporting an async function that returns
   `ScoutCandidate[]` using helpers from `source-scout/http.ts`.
2. Sanitize URLs/text with `privacy-sanitizer.agent.ts` helpers when collecting.
3. Add the source id to `FeedSourceName` in `types.ts`.
4. Register it in `source-scout.agent.ts` (`ALL_SOURCES` + task builder) and
   optionally add env limits in `config/env.ts` / `.env.example`.
5. Prefer structured endpoints (official API, JSON-LD, Atom/RSS) over HTML
   scraping; respect `robots.txt`, terms of service, and request-rate limits.
6. Keep the pipeline deterministic. If an LLM-assisted extractor is ever added,
   validate its output against the same Zod schema and keep the Privacy
   Sanitizer and Publisher unchanged.
