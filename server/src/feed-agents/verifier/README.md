# Verifier Agent

Folder: `server/src/feed-agents/verifier/`

The rule-based quality gate. It checks that every candidate has a real company
name, a structurally valid domain/source, and only non-expired observations.

Output verdicts:

- `publish` — confidence >= 60 and no issues; handed to the Publisher
- `review` — low confidence or a non-fatal issue; logged for manual review, not published
- `reject` — missing identity, future-dated observation, or no public provenance

The score combines the source's base confidence (YC/SEC/careers are higher than
open job feeds) with small bonuses for having a domain, source links, signals
and a description. Every issue subtracts confidence.

Freshness is enforced here as well as at query time: expired hiring/funding
signals are rejected or allowed to expire by their `expiresAt` timestamp.
