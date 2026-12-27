# Source Scout Agent

Folder: `server/src/feed-agents/source-scout/`

The Source Scout runs the enabled public-source adapters concurrently and
returns raw `ScoutCandidate[]` values for the Extractor. It is the only agent
that performs public network calls.

Files:

- `source-scout.agent.ts` — orchestrates adapters, bounds input counts, and
  isolates failures per source (`counts`, `failures`).
- `http.ts` — bounded fetch helpers (`fetchText`, `fetchJson`), timeout and
  User-Agent handling, and small parsing/date helpers.
- `adapters/` — one file per source (see `adapters/README.md`).

Rules:

- Every request uses a timeout, a descriptive User-Agent, and a byte cap.
- One failed/slow source is recorded and skipped; other sources still run.
- Default limits are intentionally low (2 YC pages, 50 Remotive jobs, 30
  Arbeitnow rows, 10 SEC filings) so a 1 GB EC2 instance and free-tier services
  stay comfortable.
- Candidates are not trusted yet: the Extractor applies Zod validation,
  sanitization, expiry windows, and deduplication.
