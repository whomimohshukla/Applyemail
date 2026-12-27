# Privacy Sanitizer Agent

Folder: `server/src/feed-agents/privacy-sanitizer/`

This agent runs **before** any candidate can be written to a public feed table.
It is intentionally rule-based and deterministic so the boundary is auditable.

What it removes or rejects:

- Email addresses and phone-like sequences from public text
- Embedded URLs and HTML from descriptions/summaries (source URLs stay separate)
- Private/local hostnames, credentials, and unsafe protocols from public URLs
- Tracking query parameters from source links
- Directory/profile hosts from company `website` values
- Overlong text and invalid company names

It never receives private workspace fields (user id, email, resume, prompt,
fit score, contacts, campaigns). The Publisher additionally selects only public
columns, so this module is defense-in-depth rather than the only safeguard.
