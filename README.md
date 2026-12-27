# ApplyEmail

**AI-powered company research and professional outreach workspace.**  
Turn your resume into an evidence-backed shortlist of companies, find the right people, write a personal email grounded in your experience, send it from your own Gmail, and let one polite follow-up go out only if nobody replies.

[![CI](https://github.com/whomimohshukla/Applyemail/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/whomimohshukla/Applyemail/actions/workflows/ci.yml)
[![Deploy production](https://github.com/whomimohshukla/Applyemail/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/whomimohshukla/Applyemail/actions/workflows/deploy.yml)
[![Node.js 22](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=111111)](https://react.dev/)
[![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)](https://expressjs.com/)
[![Prisma](https://img.shields.io/badge/Prisma-6-2D3748?logo=prisma&logoColor=white)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Database-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Expo](https://img.shields.io/badge/Expo-SDK_58-000020?logo=expo&logoColor=white)](https://expo.dev/)

![ApplyEmail workspace preview](marketing/applyemail-hero-tour-poster.jpg)

## Table of contents

- [What is implemented](#what-is-implemented)
- [Product tour](#product-tour)
- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Quick start (local development)](#quick-start-local-development)
- [Environment variables](#environment-variables)
- [Scripts](#scripts)
- [API overview](#api-overview)
- [Plans and quotas](#plans-and-quotas)
- [Mobile app](#mobile-app)
- [Deployment](#deployment)
- [Security and privacy](#security-and-privacy)
- [Verification and known limits](#verification-and-known-limits)
- [Project documents](#project-documents)

## What is implemented

ApplyEmail is a full-stack web workspace with a React + TypeScript client, an
Express + TypeScript API, PostgreSQL + Prisma persistence, Redis-backed caching
and rate limits, BullMQ background jobs, and a companion Expo React Native app.

| Area | Status | What it does |
| --- | --- | --- |
| Authentication | ✅ Implemented | Passwordless email one-time codes through SMTP, Google and LinkedIn OpenID Connect (when configured), signed 7-day sessions (`applyemail.sid`), Redis read-through + PostgreSQL session store, sign out, account deletion. Native clients receive the signed session cookie for SecureStore. |
| Account and profile | ✅ Implemented | Display name and profile photo, sign-in methods, billing, Gmail integration, optional personal ContactOut key, and delete-account flow in Settings. |
| Resume intelligence | ✅ Implemented | Upload a PDF or DOCX (up to 8 MB), extract a compact profile (headline, skills, roles, projects, achievements, contact details), review and edit the extracted profile, download the stored resume file, save default search preferences. |
| Company research | ✅ Implemented | LangChain research agent using live web search plus OpenAI/Google Gemini models. Returns evidence-backed companies with fit score, fit explanation, hiring signals, team/location details, and source links. Supports industry, location, max team size, and remote-friendly filters. Searches aim for 10+ companies but return fewer rather than inventing results. |
| Company Feed | ✅ Implemented | Full-screen, infinite-scroll shared feed of real companies with tabs (All, Hiring, Funding, Remote), company-type filters, and one search box. A bounded agent pipeline (Source Scout → Extractor → Verifier → Privacy Sanitizer → Publisher) runs only when a signed-in user requests a refresh, pulling YC, Remotive, Arbeitnow, SEC EDGAR Form D, careers-page `JobPosting` JSON-LD, and opted-in researched-company public facts. Discovered companies are stored once, cached in Redis, and shared with every account for fast, low-cost reuse. Privacy-safe "Verified by 5+ people" counts are rounded/anonymous with a Settings opt-out. See [`server/src/feed-agents/README.md`](server/src/feed-agents/README.md). |
| Research history and leads | ✅ Implemented | Per-user company database deduplicates companies by normalized domain and aliases; repeated discoveries are marked as seen. Track each lead as `new`, `watching`, `contacted`, or `dismissed`. Failed and interrupted research attempts remain visible in history. |
| Lead Finder | ✅ Implemented | Paste a LinkedIn person/company URL, a company website, a person name, or a company name. Resolves the real company, gathers public evidence, and ranks the best-fit people to contact. Research works on every plan; saving contacts uses the normal contact pipeline. |
| People and contacts | ✅ Implemented | Discover named founders, executives, recruiters, and senior team members from public sources. Starter/Pro unlock verified work emails and phone numbers via ContactOut (platform-managed access, with an optional personal key fallback). Contacts directory supports search, enrichment, primary-email selection, and LinkedIn lookup. |
| Quick Send | ✅ Implemented | Paste a job post, LinkedIn post, DM, or email thread. Email addresses and phone numbers are extracted deterministically from the pasted text (never invented), the company is verified with live evidence, and the details stay editable. Generates a short post-specific email, supports resume attachment, Gmail sending, and `wa.me` WhatsApp chat links when the post contains a phone number (no WhatsApp account is connected to ApplyEmail). |
| Email drafting | ✅ Implemented | Personalized outreach grounded in the resume and company evidence, plain-text email rules with a proven sample structure (short intro context → who I am → “My experience includes…” in prose → what I want → resume → thanks → sign-off with links last), angled automatically for recruiters/HR, founders, product and engineering recipients, with an optional user-supplied intro context (prior contact / auto-reply / referral / exact role), editable subject/body, tone and length polish (warm, professional, concise, direct; shorter options) plus optional custom polish instructions (description of requested changes applied through review), resume attachment, and server-side signature block. |
| Gmail sending | ✅ Implemented | Each user connects their own Gmail through Google OAuth. Emails carry the user's resume and are sent only after explicit approval. Gmail reconnect handling surfaces expired/revoked tokens. |
| Automatic follow-ups | ✅ Implemented | One follow-up per sent email, scheduled after a configurable delay (4 days for direct/Quick Send, 7 days default for campaigns). Follow-ups are skipped/cancelled when a Gmail reply is detected, and can also be cancelled from the Follow-ups page. |
| Follow-ups inbox | ✅ Implemented | Syncs Gmail replies, shows conversation threads and activity, lets the user draft an AI reply, edit it, send it from the same thread, and schedule or reschedule a follow-up. |
| Campaigns | ✅ Implemented | Create campaigns for one company (pick people) or use **Bulk email list** mode to paste HR addresses across companies. Per-recipient editable AI drafts, resume attachment, `{{companyName}}` personalization in bulk mode, test emails, start/pause/resume/cancel controls, send delays, campaign stats, and optional follow-up configuration. |
| Sent history | ✅ Implemented | Searchable record of sent outreach with full message view, saved addresses, reply state, and follow-up state. |
| All details records and export | ✅ Implemented | Flat table of every sent email with person, company, industry, website, email/other emails, phone, LinkedIn, subject, status, reply state/dates, resume, campaign, and follow-up state. Exports to CSV, PDF, and Word (DOCX) with owner attribution/watermarks on PDF/Word. |
| Assistant (Ava) | ✅ Implemented | Signed-in product assistant chat that answers using the current product facts and the user's name/headline; rate limited and configured through the AI keys. |
| Plans and billing | ✅ Implemented | Free, Starter, and Pro plans with monthly search quotas and a shared daily safety cap. Razorpay checkout and signature verification when Razorpay keys are configured; test/demo activation when they are not. Admin accounts can be granted unlimited access with `ADMIN_EMAILS`. |
| Mobile app | ✅ Implemented | Expo SDK 58 / React Native app for iOS, Android, and web with Research, Companies, Quick Send, Outreach (campaigns + sent), and You (profile, Gmail, resume, billing, assistant, delete account). Uses the same API and shares accounts/data with the web app. |
| Deployment and CI | ✅ Configured | GitHub Actions CI typechecks, builds, blocks critical production dependency vulnerabilities, and scans for leaked secrets. A separate production deploy workflow ships to an EC2 + nginx + PM2 target with rollback and health checks. |

### What ApplyEmail is not

- It is **not** a bulk cold-email blaster. Company matches must be grounded in public evidence, and every email is reviewed by the user before sending.
- It does **not** invent companies, email addresses, people, job openings, or personalization. When evidence is thin, it returns fewer results or reports the gap.
- It does **not** guarantee that a provider-sourced email is deliverable or that a contact still works at a company. Always check important claims at the source before acting.
- It is **not** a job board or resume builder. It is a research-first outreach workspace.

## Product tour

- **Landing page:** public product overview, pricing, FAQ, and a 2-minute tour modal.
- **Web workspace routes:**
  - `/workspace` — Research: resume, search criteria, model choice, results, history, recent searches
  - `/lead-finder` — Lead Finder: paste a link or name, verify company, rank contacts, save
  - `/quick-send` — Quick Send: paste a post, review extracted details, draft, send or chat on WhatsApp
  - `/companies` — saved companies, filters, company detail, people discovery, email/phone lookup, drafts, send
  - `/feed` — Company Feed: infinite-scroll public companies, hiring/funding/remote signals, Save to Companies, anonymous Verify
  - `/campaigns` and `/campaigns/:id` — campaign builder, bulk recipient mode, per-recipient drafts, controls, stats
  - `/follow-ups` — sent threads, Gmail replies, reply drafts, follow-up scheduling/cancellation
  - `/sent` — sent outreach history
  - `/records` — All details register with CSV/PDF/DOCX exports
  - `/contacts` — searchable people directory
  - `/billing` — plans, usage, checkout, cancel/switch
  - `/settings` — profile, sign-in methods, Gmail, ContactOut key, Company Feed privacy opt-out, plan, delete account
  - `/login` and `/signup` — passwordless email, Google, and LinkedIn sign-in

## Architecture

```mermaid
flowchart LR
    WEB[React web app<br/>Vite + TypeScript]
    MOB[Expo mobile app<br/>iOS · Android · Web]
    NGINX[nginx / HTTPS]
    API[Express API<br/>Zod validation · sessions · rate limits]
    PG[(PostgreSQL<br/>Prisma)]
    REDIS[(Redis<br/>cache · sessions · rate limits · queues)]
    WORKER[BullMQ workers<br/>email + campaigns + feed agents]
    AI[OpenAI / Google Gemini]
    SEARCH[Tavily / TinyFish / Steel]
    GMAIL[Gmail API]
    SMTP[SMTP]
    CO[ContactOut]
    PAY[Razorpay]

    WEB --> NGINX
    MOB --> API
    NGINX --> API
    API --> PG
    API --> REDIS
    API --> WORKER
    WORKER --> REDIS
    WORKER --> GMAIL
    API --> AI
    API --> SEARCH
    API --> GMAIL
    API --> SMTP
    API --> CO
    API --> PAY
```

### Request and data flow

1. **Web or mobile client** calls `/api/v1/*` with the session cookie.
2. **Express middleware** applies CORS allowlisting, Helmet headers, request logging with query-secret redaction, JSON size limits, session loading, same-origin CSRF protection, API rate limits, and route-level auth/premium/plan checks.
3. **Research** fetches a resume profile and prompt, runs live web search, asks the configured model for evidence-backed companies, normalizes/deduplicates results against the user's company leads, stores the run and companies, and returns sources and scores.
4. **Outreach** discovers contacts, optionally enriches verified email/phone through ContactOut on premium plans, generates editable drafts, and sends plain-text emails via the user's connected Gmail with the resume attached.
5. **Jobs and follow-ups** run in BullMQ workers started with the API process. Scheduled emails are processed periodically; follow-ups run once and are skipped/cancelled when Gmail shows a reply.
6. **Company Feed agents** run only when a signed-in user requests a refresh (no automatic scheduler or boot scrape; any legacy repeatable job is removed on startup). Source Scout adapters fetch public company/job/funding data (rotating YC directory pages, Remotive, Arbeitnow, SEC EDGAR Form D, careers pages) with timeouts, Extractor normalizes it with Zod, Verifier gates confidence/provenance, Privacy Sanitizer strips PII/unsafe URLs, and Publisher writes only to the public feed tables (`PublicCompany*`) and rotates the feed cache version. The catalog is served from a single versioned Redis cache; when empty it is seeded from opted-in researched-company public facts so new accounts immediately see existing companies. Signed-in users land on the fullscreen `/feed` after login and can filter by company type, Save a public company to their private Companies workspace, or add an anonymous verification; counts are rounded/anonymous and never expose personal data.
7. **Redis** is the fast path for sessions, response caches, OTP challenges, OAuth state, rate-limit counters, and pending billing orders; PostgreSQL remains authoritative and sessions fall back to Postgres if Redis is unavailable.

## Tech stack

| Layer | Technology |
| --- | --- |
| Web client | React 18, TypeScript 5.7, Vite 6, Tailwind CSS 4, lucide-react, native History API router with route-level code splitting |
| API | Node.js 22, Express 5, TypeScript, Zod 4, Helmet, CORS, compression |
| Auth and sessions | Email OTP via SMTP, `openid-client` Google/LinkedIn OIDC, express-session cookie, Redis + PostgreSQL session store |
| Data | PostgreSQL, Prisma 6 migrations, Redis 7, BullMQ 6 |
| AI and search | LangChain, OpenAI GPT-4.1 mini, Google Gemini Flash models, Tavily / TinyFish / Steel web search fallback chain |
| Integrations | Gmail API (send, read, threads, replies), ContactOut, Razorpay, SMTP |
| Email/export | Nodemailer, PDFKit, docx, CSV |
| Mobile | Expo SDK 58, React Native 0.88, React 19, Expo Router, TanStack Query, Expo SecureStore, Expo Document Picker |
| Deployment | GitHub Actions, Ubuntu 24.04 EC2, nginx, PM2, Let's Encrypt, Neon PostgreSQL, Redis |
| Fonts/assets | Local DM Sans / DM Mono / Instrument Serif font files served from the client |

## Repository layout

```text
Applyemail/
├── client/                       # React + Vite web app
│   ├── src/
│   │   ├── components/           # header, workspace shell, cards, modals, tour, assistant
│   │   ├── lib/                  # typed API helpers per feature
│   │   ├── pages/                # Home, Auth, Research, Lead Finder, Quick Send,
│   │   │                         # Companies, Contacts, Campaigns, Follow-ups, Sent, Records,
│   │   │                         # Billing, Settings
│   │   └── types/
│   └── public/                   # logo, fonts, reveal script
├── server/                       # Express + TypeScript API
│   ├── prisma/
│   │   ├── schema.prisma         # users, resumes, research, leads, contacts, campaigns,
│   │   │                         # messages, follow-ups, subscriptions, sessions, credits
│   │   └── migrations/           # 15 checked-in PostgreSQL migrations
│   └── src/
│       ├── config/               # env validation, Prisma, Redis, sessions, OAuth
│       ├── controllers/          # HTTP handlers for each domain
│       ├── feed-agents/          # Company Feed agents: source-scout/ (adapters),
│       │                         # extractor/, verifier/, privacy-sanitizer/, publisher/
│       ├── middleware/           # auth, premium plan gate, origin guard, Redis rate limits
│       ├── models/               # user and auth/cache helpers
│       ├── routes/               # /api/v1 routers
│       ├── services/             # research, search, outreach, quick send, campaigns,
│       │                         # follow-ups, Gmail, ContactOut, billing, records, exports
│       ├── scripts/              # feed:refresh and feed:backfill CLIs
│       └── workers/              # BullMQ campaign/follow-up + public feed schedulers
├── mobile-expo/                  # Expo React Native app (separate README)
├── deploy/                       # EC2 setup, nginx config, PM2 ecosystem, remote deploy script
├── marketing/                    # product-tour videos and poster images
├── .github/workflows/
│   ├── ci.yml                    # typecheck, build, dependency audit, secret scan
│   └── deploy.yml                # production deploy to EC2
├── DEPLOYMENT.md                 # production runbook
├── docker-compose.yml            # local Redis
└── ApplyEmail-Project-Explanation.pdf
```

## Quick start (local development)

### Prerequisites

- **Node.js 22** and npm (CI uses Node 22; Node 20+ generally works for the workspaces)
- **PostgreSQL** reachable through `DATABASE_URL`
- **Redis 7** — either Docker or a local server
- Optional provider accounts/keys for AI research, live search, Gmail sending, ContactOut, Razorpay, and SMTP

### 1. Clone and install

```bash
git clone https://github.com/whomimohshukla/Applyemail.git
cd Applyemail
npm install
```

### 2. Start Redis

```bash
npm run redis:up
# Stop later with: npm run redis:down
```

This starts `applyemail-redis` on `127.0.0.1:6382` via `docker-compose.yml`.
If you use your own Redis, set `REDIS_URL` accordingly.

### 3. Create the database and configure the server

Create a PostgreSQL database named `applyemail`, then:

```bash
cp server/.env.example server/.env
# Edit server/.env: DATABASE_URL, SESSION_SECRET (>= 32 chars), and the
# provider keys you want to enable.
```

Minimum required values:

```dotenv
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/applyemail?schema=public
SESSION_SECRET=replace-with-a-long-random-secret-at-least-32-chars
REDIS_URL=redis://127.0.0.1:6382/0
```

Enable features by adding keys:

| Feature | Required configuration |
| --- | --- |
| Email OTP sign-in and notifications | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD` (or `SMTP_PASS`), `SMTP_FROM` |
| Google / LinkedIn sign-in | `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`, and/or `LINKEDIN_CLIENT_ID` + `LINKEDIN_CLIENT_SECRET` |
| Resume analysis, research, drafting, assistant | `OPENAI_API_KEY` and/or `GEMINI_API_KEY` (`GOOGLE_GENERATIVE_AI_API_KEY` is accepted as a Gemini fallback) |
| Live company search | `TAVILY_API_KEY`, `TINYFISH_API_KEY`, and/or `STEEL_API_KEY` |
| Gmail sending and reply sync | `GOOGLE_CLIENT_ID` + `GOOGLE_CLIENT_SECRET`; set `GMAIL_REDIRECT_URI` only if using a dedicated callback |
| Verified emails and phone numbers | `CONTACTOUT_API_KEY` for platform access, or a personal key saved in Settings |
| Paid plans | `RAZORPAY_KEY_ID` + `RAZORPAY_KEY_SECRET` (otherwise checkout runs in demo/test mode) |
| Admin unlimited access | `ADMIN_EMAILS=you@example.com,other@example.com` |
| Company Feed agents | Optional: `FEED_ENABLED=true` (default), `FEED_USER_AGENT`, `FEED_SEC_USER_AGENT`, `FEED_YC_PAGES=2`, `FEED_REMOTIVE_LIMIT=50`, `FEED_ARBEITNOW_LIMIT=30`, `FEED_SEC_LIMIT=10`, `FEED_CAREERS_URLS` |

Register these OAuth callback URLs in the provider consoles:

- Google sign-in and Gmail: `http://localhost:4000/api/v1/auth/google/callback`
- LinkedIn: `http://localhost:4000/api/v1/auth/linkedin/callback`

Gmail intentionally reuses the Google sign-in callback URI. CLI tools do not
need these keys; missing keys simply hide or report the dependent feature.

### 4. Apply database migrations

```bash
cd server
npx prisma migrate deploy
npx prisma generate
cd ..
```

### 5. Run the app

```bash
npm run dev
```

- Web client: `http://localhost:5173`
- API health check: `http://localhost:4000/api/v1/health` → `{"status":"ok"}`

`npm run dev` runs the API (`tsx watch`) and Vite client together with
`concurrently`. Vite proxies `/api` to `http://localhost:4000`.

### First-run walkthrough

1. Open `http://localhost:5173`, create an account with an email code (or Google/LinkedIn if configured).
2. On **Research**, upload a PDF/DOCX resume, review the extracted profile, and save corrections.
3. Describe the companies you want and set optional filters; review criteria, choose an AI model, and run research.
4. Open a company to discover people. On Starter/Pro, resolve verified emails/phone numbers and draft an email.
5. Connect Gmail in **Settings**, review/edit the draft, and send. One follow-up is scheduled automatically.
6. Use **Follow-ups** to see replies and send a reply draft; use **Campaigns** for multi-person or bulk-list outreach; use **All details** to export records.

## Environment variables

All server variables live in `server/.env` (ignored by git). `server/.env.example`
is the source of truth.

| Variable | Required | Purpose |
| --- | --- | --- |
| `NODE_ENV` | No | `development`, `test`, or `production` (default `development`) |
| `PORT` | No | API port (default `4000`) |
| `HOST` | No | Bind address (default `0.0.0.0`; production uses `127.0.0.1`) |
| `CLIENT_URL` | Yes in production | Web origin used for CORS, redirects, and CSRF origin checks |
| `API_URL` | Yes in production | Public API origin used to build OAuth callbacks |
| `DATABASE_URL` | Yes | PostgreSQL connection string |
| `REDIS_URL` | Recommended | Redis connection string used for sessions, caches, limits, queues |
| `SESSION_SECRET` | Yes | At least 32 characters; signs the session cookie |
| `OPENAI_API_KEY` | Optional | Enables OpenAI model `openai/gpt-4.1-mini` |
| `GEMINI_API_KEY` / `GOOGLE_GENERATIVE_AI_API_KEY` | Optional | Enables Google Gemini models |
| `TAVILY_API_KEY` | Optional | Primary live web search provider |
| `TINYFISH_API_KEY` / `STEEL_API_KEY` | Optional | Additional live search / page-fetch providers in the fallback chain |
| `CONTACTOUT_API_KEY` | Optional | Platform ContactOut access for premium email/phone lookup |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Optional | Google and LinkedIn OIDC and Gmail OAuth |
| `GMAIL_REDIRECT_URI` | Optional | Overrides the default `$API_URL/api/v1/auth/google/callback` Gmail callback |
| `LINKEDIN_CLIENT_ID` / `LINKEDIN_CLIENT_SECRET` | Optional | LinkedIn sign-in |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`/`SMTP_PASS`, `SMTP_FROM` | For email auth | Verification codes, login notifications, welcome mail |
| `SMTP_REQUIRE_TLS` | Optional | Defaults to true in production |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Optional | Live Razorpay checkout; without these, plans activate in demo/test mode |
| `ADMIN_EMAILS` | Optional | Comma-separated emails with unlimited searches and admin access |
| `PREMIUM_PRICE_USD` | Optional | Legacy price setting present in the env schema; current plan prices come from the plan catalogue |
| `STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` | Reserved | Present in `.env.example`; checkout currently uses Razorpay or demo mode |
| `FEED_ENABLED` | Optional | Set `false` to disable the repeatable public feed worker (default `true`) |
| `FEED_USER_AGENT` / `FEED_SEC_USER_AGENT` | Optional | Descriptive bot User-Agent for public source requests; SEC accepts its own contact-bearing value |
| `FEED_YC_PAGES`, `FEED_REMOTIVE_LIMIT`, `FEED_ARBEITNOW_LIMIT`, `FEED_SEC_LIMIT` | Optional | Per-refresh source caps (defaults: 2 pages, 50, 30, 10; `0` disables a job feed) |
| `FEED_CAREERS_URLS` | Optional | Comma-separated public career page URLs publishing `JobPosting` JSON-LD |

Production startup refuses to boot if `SESSION_SECRET` is weak or
`CLIENT_URL`/`API_URL` are not HTTPS public URLs.

## Scripts

### Repository root

| Command | What it does |
| --- | --- |
| `npm run dev` | Run API (`tsx watch`) and web client (Vite) concurrently |
| `npm run build` | Build server (`tsc`) and client (`tsc -b && vite build`) |
| `npm run typecheck` | Typecheck server and client |
| `npm run redis:up` | Start local Redis container on port 6382 |
| `npm run redis:down` | Stop local Redis container |

### Server (`server/`)

| Command | What it does |
| --- | --- |
| `npm run dev --workspace server` | Watch-mode API server |
| `npm run build --workspace server` | Compile TypeScript to `server/dist` |
| `npm run start --workspace server` | Run compiled API |
| `npm run db:generate --workspace server` | Generate Prisma client |
| `npm run db:migrate --workspace server` | `prisma migrate dev` for schema work |
| `npm run feed:refresh --workspace server` | Run one bounded Source Scout → Publisher refresh (supports `--sources=`, `--careers=`, `--enrich=0`, etc.) |
| `npm run feed:backfill --workspace server` | Backfill public companies from opted-in researched `CompanyLead` rows (supports `--limit=`) |

### Web client (`client/`)

| Command | What it does |
| --- | --- |
| `npm run dev --workspace client` | Vite dev server on port 5173 |
| `npm run build --workspace client` | Typecheck and build production bundle to `client/dist` |
| `npm run typecheck --workspace client` | TypeScript build check |

### Mobile (`mobile-expo/`)

See [`mobile-expo/README.md`](mobile-expo/README.md) for Expo setup, deep links,
EAS builds, and store checklist. Common commands: `npm start`, `npm run ios`,
`npm run android`, `npm run web`, `npm run lint`.

## API overview

Base URL: `/api/v1`. All authenticated routes use the session cookie (or the
signed session cookie replayed by the mobile app). JSON bodies are limited to
256 KB except resume uploads (8 MB raw PDF/DOCX).

| Route group | Highlights |
| --- | --- |
| `GET /health` | Public health check |
| `/auth` | `GET /me`, `POST /logout`, `POST /email/code`, `POST /email/verify`, `GET /providers`, `GET /:provider`, `GET /:provider/callback` |
| `/users` | `PATCH /me` profile update, `DELETE /me` account deletion, `GET/PATCH /me/feed-preferences` public feed opt-out |
| `/feed` | Public `GET /` (cursor-paginated feed: `tab=latest\|hiring\|funding\|new\|remote`, `q`, `cursor`, `limit`) and `GET /companies/:idOrSlug`; signed-in `POST /companies/:idOrSlug/save` and `POST /companies/:idOrSlug/verify` |
| `/research` | Configured `GET /models`; `GET/POST/PATCH /resume`, `GET /resume/file`, `GET/PUT /preferences`, `POST /run`, `GET /runs`, `GET /runs/:runId` |
| `/research` leads and outreach | `GET /leads`, `GET/PATCH /leads/:leadId`, `POST /leads/:leadId/discover`, contact email/phone/draft/save/polish/send, `POST /follow-ups/:followUpId/cancel` |
| `/research` quick/lead/records | `POST /quick/analyze`, `POST /quick/draft`, `POST /lead-finder/discover`, `POST /lead-finder/save`, `GET /records`, `GET /records/export?format=csv\|pdf\|doc` |
| `/research` inbox | `GET /inbox`, `GET /inbox/activity`, `GET /inbox/:messageId`, follow-up/reply draft, schedule follow-up, send reply |
| `/contacts` | Search contacts, company contact list, single contact, premium enrich/enrich-company, primary email (premium) |
| `/campaigns` | CRUD campaigns, sent history, AI template/recipient drafts, per-recipient edits, start/pause/cancel, stats, test send |
| `/integrations` | Gmail auth/callback, email account status/disconnect/refresh, ContactOut key + diagnostic test |
| `/billing` | Summary, select Free plan, create/confirm checkout, cancel |
| `/assistant` | `POST /chat` signed-in product assistant |

Validation errors are JSON `{ "error": "..." }` with appropriate status codes.
Rate limits are applied globally and per sensitive action (auth, resume upload,
research, Lead Finder, outreach, assistant).

## Plans and quotas

Plan definitions and enforcement live in
`server/src/services/subscription.service.ts`.

| Plan | Price (INR / USD) | Monthly searches | Daily cap (non-admin) | Outreach features |
| --- | --- | --- | --- | --- |
| **Free** | ₹0 / $0 | 3 | 5 | Research, fit scores, hiring signals, public people discovery, draft preview |
| **Starter** | ₹249 / $3 | 30 | 5 | Everything in Free + verified work emails and phones, AI drafts, Quick Send, Gmail sending, automatic follow-ups, campaigns, contacts directory |
| **Pro** | ₹499 / $6 | 100 | 5 | Everything in Starter + larger monthly allowance and full sent/follow-up workspace |

- Admin emails in `ADMIN_EMAILS` bypass plan limits and get unlimited access.
- Paid plans unlock the same outreach features; the difference is the monthly
  search allowance.
- With Razorpay keys set, checkout creates a real order and verifies the
  HMAC signature before activating a plan. Without keys, checkout runs in
  **demo/test mode** and activates the plan immediately — do not expose that
  configuration on a public production deployment.

## Mobile app

The `mobile-expo/` workspace is a native Expo app for iOS, Android, and web. It
shares the same API and account data as the web app.

- Tabs: **Research**, **Companies**, **Quick Send**, **Outreach** (campaigns and
  sent history), and **You** (profile, Gmail, resume, billing, assistant, delete
  account).
- Auth uses the same passwordless email code flow. The API returns a signed
  session cookie in the response when `X-Client-Platform: mobile` is present,
  and the app stores it in Expo SecureStore.
- Gmail OAuth returns to the app via the `applyemail://gmail-connected` deep
  link.
- Full setup, environment, deep-link, EAS build, and store checklist:
  [`mobile-expo/README.md`](mobile-expo/README.md).

`mobile-expo/app.json` currently contains placeholder EAS and app identifiers;
replace them before publishing store builds.

## Deployment

The production setup is a free-tier-friendly AWS EC2 deployment:

```text
Browser ──HTTPS──▶ nginx (EC2 :443)
                    ├─ /     → static React SPA (client/dist)
                    └─ /api/ → Express on 127.0.0.1:4000
                                 ├─ Redis 127.0.0.1:6379
                                 ├─ Prisma → hosted PostgreSQL (Neon)
                                 └─ Gmail / AI / search / SMTP providers
```

- `.github/workflows/ci.yml` runs on pull requests and pushes to `main`:
  installs dependencies, generates Prisma, typechecks, builds, blocks critical
  production vulnerabilities, prints audit findings, and runs a Gitleaks secret
  scan.
- `.github/workflows/deploy.yml` deploys pushes to `main` (ignoring docs,
  marketing, and mobile-only changes) to EC2. It uploads the production env from
  the `production` GitHub Environment secret, rsyncs the release, runs
  migrations, switches the `current` symlink, reloads PM2, checks the local
  health endpoint, and rolls back on a failed health check.
- The deploy workflow expects GitHub Environment secrets such as `EC2_HOST`,
  `EC2_USER`, `EC2_SSH_KEY`, `EC2_KNOWN_HOSTS`, `PRODUCTION_ENV`, and optional
  `PUBLIC_URL`. See **[DEPLOYMENT.md](DEPLOYMENT.md)** for the complete runbook,
  server bootstrap script, nginx/TLS setup, OAuth redirect URIs, and rollback
  procedure.

No hosted demo URL is hardcoded in this repository; configure your own domain
and secrets before deploying.

## Security and privacy

- **Authentication:** passwordless email OTP with hashed codes and expiry,
  hashed/rate-limited verification, OAuth authorization code + PKCE through
  `openid-client`, 7-day `httpOnly`, `SameSite=Lax`, `Secure` (production)
  session cookies, and server-side session invalidation on logout/delete.
- **Authorization:** every sensitive route requires authentication; premium
  routes use a server-side plan check that treats expired/canceled plans as
  Free and masks/locks contact details for free users server-side.
- **Input validation:** Zod schemas validate API bodies and parameters, JSON is
  escaped, request bodies are size-limited, and unknown routes/errors return
  safe structured responses without leaking stack traces.
- **Browser protections:** Helmet headers, CORS origin allowlist, same-origin
  CSRF guard on state-changing requests, credentialled cookies, and no secret
  keys in the client bundle. AI, Gmail, search, ContactOut, and billing keys
  stay in `server/.env`.
- **Rate limits and abuse controls:** Redis-backed global API limits plus
  tighter limits on auth, resume upload, research, Lead Finder, outreach, and
  assistant routes. Provider quotas and the shared daily search cap limit
  accidental spend.
- **Logging hygiene:** logs redact sensitive query parameters (`code`, `state`,
  `token`, `api_key`, `secret`, `password`, etc.) and never print
  authorization codes, OAuth state, or API keys.
- **Data handling:** resumes are stored privately in `server/uploads/`
  (gitignored) and profile data in PostgreSQL; uploading, profile edits, and
  account deletion are scoped to the signed-in user. Gmail access uses Google
  OAuth scopes for sending, reading replies, and thread handling.
- **Repository hygiene:** `.env`, uploads, dumps, logs, and build outputs are
  gitignored; CI runs dependency audit and secret scanning.
- **Prompt and external-content caution:** external pages and search snippets
  are untrusted evidence. Do not paste secrets into prompts or connected
  accounts, and verify important claims before outreach.
- **Public Company Feed privacy:** public feed reads use dedicated
  `PublicCompany*` tables containing only public company facts and source
  links. User workspace data (users, emails, resumes, prompts, fit scores,
  contacts, campaigns) is never joined into public feed responses. The Privacy
  Sanitizer strips email addresses, phone-like sequences, embedded
  links/HTML, private/unsafe URLs, and tracking parameters before write.
  Community verification counts are unique per user+company+type, never return
  raw totals, are thresholded at 3 unique users and rounded (`3+`, `5+`,
  `10+`, `25+`, `50+`, `100+`), and are removed if the user opts out in
  Settings. Only the hot first feed page (without search/cursor) and company
  details are cached in Redis to keep memory bounded.

## Verification and known limits

**Verified locally:**

- `npm run typecheck` passes for the server and client.
- `npm run build` produces the server and client production bundles.
- Prisma migrations are checked in, including subscriptions, research
  preferences, company leads, contacts, campaigns, messages, follow-ups, and
  session tables.

**Current limitations and honest notes:**

- **Automated test suite:** there is no unit/integration/end-to-end test suite
  in this repository yet. CI currently runs typecheck, production build,
  dependency audit, and secret scanning rather than behavioral tests.
- **Provider dependency:** AI research, live search, verified emails/phones,
  Gmail sending/reply sync, and assistant replies depend on configured API keys
  and third-party uptime/coverage. Without keys, the corresponding features are
  unavailable or report that configuration is missing.
- **Evidence accuracy:** company facts, hiring signals, and contact details are
  sourced from public web pages and providers; snapshots can be stale or
  inaccurate. Verify at the source, and never treat \"no vacancy found\" as
  proof a company is not hiring.
- **Gmail only for sending:** the current sending integration is Gmail OAuth.
  Outlook/other providers are not implemented (the schema reserves generic
  provider fields for future work).
- **Billing demo mode:** without Razorpay credentials, paid plans activate in a
  test mode. Configure Razorpay and protect `server/.env` before opening a
  deployment to real users.
- **Daily search cap:** every non-admin account is capped at 5 research
  searches per day in addition to monthly plan limits.
- **Mobile builds:** the Expo project is implemented, but store builds require
  replacing placeholder app/EAS identifiers and signing the app through your
  Apple/Google accounts.
- **Deployment:** the production workflow requires real AWS/domain/provider
  secrets and a bootstrapped EC2 instance; it is not a turnkey hosted service.
- **License:** no `LICENSE` file is included in this repository. Add one before
  redistributing or accepting external contributions.

## Project documents

- [DEPLOYMENT.md](DEPLOYMENT.md) — EC2 setup, nginx, TLS, environment secrets, deployment workflow, rollback, and operations.
- [mobile-expo/README.md](mobile-expo/README.md) — Expo app tabs, auth flow, Quick Send/WhatsApp rules, Gmail deep link, EAS builds, store checklist, troubleshooting.
- [ApplyEmail-Project-Explanation.pdf](ApplyEmail-Project-Explanation.pdf) — product explanation slide deck.
- [server/.env.example](server/.env.example) — annotated server configuration template.
- [server/src/feed-agents/README.md](server/src/feed-agents/README.md) — Company Feed architecture, every agent folder, source adapters, privacy/verification rules, caching, API, and operations. Per-agent READMEs live in each subfolder (`source-scout/`, `extractor/`, `verifier/`, `privacy-sanitizer/`, `publisher/`).

---

Built with React, TypeScript, Express, Prisma, PostgreSQL, Redis, Tailwind CSS,
and Expo — with a research-first, human-approved outreach workflow.
