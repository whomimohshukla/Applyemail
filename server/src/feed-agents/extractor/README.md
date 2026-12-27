# Extractor Agent

Folder: `server/src/feed-agents/extractor/`

Converts loose Scout output into strict `ExtractedCandidate` records.

- Deterministic parsing and cleanup (no LLM call in the hot path)
- Normalizes company names with the existing company-identity helper
- Validates safe website URLs/domains (directory hosts rejected)
- Sanitizes descriptions, industries, locations and signal text
- Applies per-signal expiry windows (hiring 30d, funding 180d, etc.)
- Rejects expired signals, malformed URLs, and anything failing the Zod schema
- Deduplicates sources/signals within a candidate

Why deterministic first: source adapters already return structured data
(YC API, job feeds, JSON-LD, SEC Atom), so an LLM adds cost and hallucination
risk without improving accuracy. The Extractor's output schema leaves room for
AI-assisted extraction later without changing the Publisher contract.
