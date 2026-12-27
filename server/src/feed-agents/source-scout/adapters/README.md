# Source Scout Adapters

Folder: `server/src/feed-agents/source-scout/adapters/`

Each adapter reads one public source and maps it into `ScoutCandidate[]`
(company facts + public signals + public source links). All adapters are
deterministic, plain-HTTP, and timeout-bounded.

| File | Source | Output |
| --- | --- | --- |
| `yc.adapter.ts` | YC public directory API (`api.ycombinator.com/v0.1/companies`) | Company profile, batch source link, optional `HIRING` signal when marked hiring. Reads a rotating window of directory pages each refresh so the catalog keeps growing. |
| `remotive.adapter.ts` | Remotive remote jobs API | One company card per company with an active `HIRING` signal (open remote role count/titles) and remote-friendly flag. |
| `arbeitnow.adapter.ts` | Arbeitnow job-board API | One company card per company with an active `HIRING` signal from recent listings. |
| `sec-edgar.adapter.ts` | SEC EDGAR latest current Form D Atom feed | Conservative `SEED_FUNDING` signal (“Filed Form D with the SEC”) with official filing link; filters fund/SPV names. |
| `careers.adapter.ts` | `FEED_CAREERS_URLS` career pages | Parses `schema.org/JobPosting` JSON-LD blocks into `HIRING` signals and company facts. |
| `web-search.adapter.ts` | Existing Tavily / TinyFish / Steel search layer | Optional website enrichment for candidates missing a domain; accepts only domains matching the company name and rejects directory/social hosts. |

Adding an adapter:

1. Return `ScoutCandidate[]` (see `../../types.ts`).
2. Use `fetchText` / `fetchJson` from `../http.ts` so timeouts and
   User-Agent are consistent.
3. Sanitize URLs/text via `privacy-sanitizer.agent.ts`.
4. Use stable `dedupeKey` values so reruns update instead of duplicating
   signals (`PublicCompanySignal` has a unique `(publicCompanyId, dedupeKey)`).
5. Register the source in `../source-scout.agent.ts` and `types.ts`.
