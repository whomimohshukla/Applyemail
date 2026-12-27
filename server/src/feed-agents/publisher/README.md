# Publisher Agent

Folder: `server/src/feed-agents/publisher/`

The only writer to the public feed tables.

- `publishCandidate(candidate)` merges a verified candidate into one canonical
  `PublicCompany` (domain first, then normalized name with conflict checks),
  upserts active signals and source links, and updates `lastVerifiedAt`.
- `backfillResearchedCompanies({ limit })` reads **only public columns** from
  `CompanyLead` rows belonging to users who have not opted out, runs them
  through the same Extractor → Verifier → Sanitizer path, and links each private
  lead to the public company. No prompts, fit scores, evidence blobs, contacts
  or campaign data are read.
- `pruneExpiredSignals()` removes signals that expired more than 30 days ago.
- After publishing, it bumps the Redis feed cache version so the next read sees
  the new data.

Duplicate rules:

- Same verified domain → same `PublicCompany`.
- Domain-less job-feed company → joins an existing same-name company when one
  exists; if a name matches companies on two different domains, a new company
  is created rather than merging ambiguous identities.
