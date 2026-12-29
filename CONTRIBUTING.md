# Contributing to ApplyEmail

Thanks for helping improve ApplyEmail. This guide covers the local workflow,
verification steps, and expectations for pull requests.

## Before you start

- Read the [README](README.md) for the product overview, architecture, and
  first-time local setup.
- Use **Node.js 22** and npm to match CI and production.
- Never commit `.env` files, API keys, private keys, uploaded resumes, or other
  personal data. `server/.env.example` is the configuration template.

## Local workflow

1. Create a focused branch from the latest `main`:

   ```bash
   git fetch origin main
   git switch -c feat/short-description origin/main
   ```

2. Make the smallest change that solves the problem. Keep unrelated refactors
   out of the same pull request.
3. Verify the change locally before opening a pull request.

## Verification

Run the checks that match the area you changed:

```bash
npm run typecheck
npm run build
npm test --workspace server
git diff --check
```

- `npm run typecheck` checks both the server and client TypeScript projects.
- `npm run build` compiles the server and builds the production client bundle.
- `npm test --workspace server` runs the server test suite.
- `git diff --check` catches trailing whitespace and merge-conflict markers.

If a change affects the database schema, include a Prisma migration under
`server/prisma/migrations/` and regenerate the client with:

```bash
npx prisma generate --schema server/prisma/schema.prisma
```

Provider-backed features (AI models, live search, Gmail, ContactOut, Razorpay,
and SMTP) depend on optional keys. Clearly note in the pull request which
integrations you were able to exercise locally and which were not configured.

## Pull request expectations

- Keep commits and pull requests focused and explain **what changed and why**.
- Add or update tests for behavioral changes.
- Update the README or relevant documentation when setup, scripts, routes, API
  behavior, or environment variables change.
- Preserve the privacy and data-separation rules: public Company Feed data must
  stay separate from private company research and outreach records, and private
  user data must never be exposed through public endpoints.
- Call out deployment, migration, or configuration steps in the pull request
  description.
- Make sure CI passes before merging.

## Reporting bugs and proposing features

Open an issue with the problem or use case, reproduction steps when possible,
and the expected behavior. For security or privacy issues, avoid posting
sensitive data or exploit details publicly.
