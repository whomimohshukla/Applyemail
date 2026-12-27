import assert from "node:assert/strict";
import test, { after } from "node:test";
import {
  decodeHtmlEntities,
  sanitizeCompanyName,
  sanitizePublicText,
  sanitizePublicUrl,
  slugifyPublicCompany
} from "../src/feed-agents/privacy-sanitizer/privacy-sanitizer.agent.js";
import { extractCandidate } from "../src/feed-agents/extractor/extractor.agent.js";
import { verifyCandidate } from "../src/feed-agents/verifier/verifier.agent.js";
import { dedupeExtracted } from "../src/feed-agents/orchestrator.js";
import { __test as secTest } from "../src/feed-agents/source-scout/adapters/sec-edgar.adapter.js";
import { parseJobPostingJsonLd } from "../src/feed-agents/source-scout/adapters/careers.adapter.js";
import { verificationBucket, __test as feedTest } from "../src/services/feed.service.js";
import { groupResearchedLeads } from "../src/feed-agents/publisher/publisher.agent.js";
import { decideRefreshRequest } from "../src/workers/feed.worker.js";
import type { ExtractedCandidate, ScoutCandidate } from "../src/feed-agents/types.js";

after(async () => {
  // Importing the feed service creates the shared Redis clients; close them
  // so the test process exits promptly.
  const { redis, cacheRedis } = await import("../src/config/redis.js");
  await Promise.allSettled([redis.quit(), cacheRedis.quit()]);
});

test("privacy sanitizer strips emails, phone numbers, links and tracking params", () => {
  const text = sanitizePublicText(
    "<p>Contact Jane at jane.doe@example.com or +1 (415) 555-0199. Read https://example.com/secret</p>",
    { maxLength: 200 }
  );
  assert.ok(text);
  assert.match(text, /Jane/);
  assert.doesNotMatch(text, /@/);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /\d{10}/);

  const url = sanitizePublicUrl("https://Example.com/path?utm_source=feed&ref=home&id=7#section");
  assert.equal(url, "https://example.com/path?id=7");

  assert.equal(sanitizePublicUrl("http://localhost:3000/admin"), null);
  assert.equal(sanitizePublicUrl("http://169.254.169.254/latest/meta-data"), null);
  assert.equal(sanitizePublicUrl("file:///etc/passwd"), null);
  assert.equal(sanitizePublicUrl("https://user:pass@example.com/"), null);
  assert.equal(sanitizePublicUrl("https://www.linkedin.com/company/acme", { rejectDirectory: true }), null);
  assert.equal(sanitizePublicUrl("https://acme.com", { rejectDirectory: true }), "https://acme.com/");

  assert.equal(decodeHtmlEntities("AT&amp;T &#8212; &quot;Hi&quot;"), "AT&T — \"Hi\"");
  assert.equal(slugifyPublicCompany("Acme & Co.", "acme.com"), "acme-and-co");
  assert.equal(sanitizeCompanyName("  Acme <script>x</script>  "), "Acme");
});

test("extractor normalizes trusted fields, drops stale signals and never invents data", () => {
  const now = new Date("2026-12-28T00:00:00.000Z");
  const raw: ScoutCandidate = {
    company: {
      name: "Example Co",
      website: "https://example.com/?utm_source=yc",
      logoUrl: "https://example.com/logo.png",
      description: "Hiring builders. Email jobs@example.com",
      industry: "AI",
      location: "Austin, TX",
      teamSize: 12,
      remoteFriendly: true
    },
    signals: [
      {
        type: "HIRING",
        title: "Hiring: Engineer",
        summary: "Reach out to jobs@example.com",
        sourceUrl: "https://example.com/jobs/1",
        sourceName: "Example careers",
        observedAt: new Date("2026-12-27T00:00:00.000Z"),
        dedupeKey: "HIRING:careers:example:1"
      },
      {
        type: "HIRING",
        title: "Old role",
        sourceUrl: "https://example.com/jobs/old",
        observedAt: new Date("2026-01-01T00:00:00.000Z"),
        expiresAt: new Date("2026-02-01T00:00:00.000Z"),
        dedupeKey: "HIRING:careers:example:old"
      }
    ],
    sources: [{
      kind: "CAREERS_PAGE",
      name: "Example careers",
      url: "https://example.com/careers?utm_campaign=x",
      key: "careers:example"
    }],
    origin: "careers",
    baseConfidence: 90
  };

  const extracted = extractCandidate(raw, now);
  assert.ok(extracted);
  assert.equal(extracted.name, "Example Co");
  assert.equal(extracted.domain, "example.com");
  assert.equal(extracted.website, "https://example.com/");
  assert.equal(extracted.description, "Hiring builders. Email");
  assert.equal(extracted.signals.length, 1);
  assert.equal(extracted.signals[0]!.summary, "Reach out to");
  assert.ok(extracted.sources.some((source) => source.key === "website:example.com"));

  const verified = verifyCandidate(extracted, now);
  assert.equal(verified.verdict, "publish");
  assert.ok(verified.confidence >= 60);

  assert.equal(extractCandidate({
    company: { name: "   " },
    signals: [],
    sources: [],
    origin: "test"
  }, now), null);
});

test("verifier rejects thin records and sends questionable signals to review", () => {
  const now = new Date("2026-12-28T00:00:00.000Z");
  const thin = verifyCandidate({
    name: "Mystery",
    normalizedName: "mystery",
    website: null,
    domain: null,
    logoUrl: null,
    description: null,
    industry: null,
    location: null,
    teamSize: null,
    remoteFriendly: false,
    signals: [],
    sources: [],
    origin: "test",
    baseConfidence: 70
  }, now);
  assert.equal(thin.verdict, "reject");

  const base: ExtractedCandidate = {
    name: "Example Co",
    normalizedName: "example co",
    website: "https://example.com/",
    domain: "example.com",
    logoUrl: null,
    description: "Builds tools",
    industry: null,
    location: null,
    teamSize: null,
    remoteFriendly: false,
    signals: [],
    sources: [],
    origin: "test",
    baseConfidence: 65
  };

  const withExpiredSignal = verifyCandidate({
    ...base,
    signals: [{
      type: "HIRING",
      title: "Old role",
      summary: null,
      sourceUrl: "https://example.com/jobs",
      sourceName: "Example",
      observedAt: new Date("2026-01-01T00:00:00.000Z"),
      expiresAt: new Date("2026-02-01T00:00:00.000Z"),
      confidence: 80,
      dedupeKey: "HIRING:old"
    }]
  }, now);
  assert.equal(withExpiredSignal.verdict, "review");
  assert.ok(withExpiredSignal.issues.length > 0);

  const lowConfidence = verifyCandidate({ ...base, baseConfidence: 10 }, now);
  assert.equal(lowConfidence.verdict, "review");
});

test("dedupeExtracted merges matching domains and folds signals/sources", () => {
  const mk = (overrides: Partial<ExtractedCandidate>): ExtractedCandidate => ({
    name: "Acme",
    normalizedName: "acme",
    website: null,
    domain: null,
    logoUrl: null,
    description: null,
    industry: null,
    location: null,
    teamSize: null,
    remoteFriendly: false,
    signals: [],
    sources: [],
    origin: "test",
    baseConfidence: 80,
    ...overrides
  });
  const now = new Date();
  const expires = new Date(now.getTime() + 10 * 86_400_000);
  const fromYc = mk({
    website: "https://acme.com/",
    domain: "acme.com",
    description: "Acme builds things",
    sources: [{ kind: "YC", name: "Y Combinator · W26", url: "https://www.ycombinator.com/companies/acme", key: "yc:acme" }],
    baseConfidence: 92
  });
  const fromJobs = mk({
    name: "Acme",
    normalizedName: "acme",
    remoteFriendly: true,
    signals: [{
      type: "HIRING",
      title: "Hiring: Engineer",
      summary: null,
      sourceUrl: "https://jobs.example/acme",
      sourceName: "Jobs",
      observedAt: now,
      expiresAt: expires,
      confidence: 84,
      dedupeKey: "HIRING:jobs:acme"
    }],
    sources: [{ kind: "JOBS_FEED", name: "Jobs", url: "https://jobs.example/acme", key: "jobs:acme" }],
    baseConfidence: 80
  });

  const deduped = dedupeExtracted([fromYc, fromJobs]);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0]!.domain, "acme.com");
  assert.equal(deduped[0]!.remoteFriendly, true);
  assert.equal(deduped[0]!.signals.length, 1);
  assert.equal(deduped[0]!.sources.length, 2);
  assert.equal(deduped[0]!.baseConfidence, 92);
});

test("SEC EDGAR adapter parses Form D Atom entries and filters funds", () => {
  const xml = `<?xml version="1.0"?>
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>D - Tribexa Inc. (0001932687) (Filer)</title>
        <link rel="alternate" href="https://www.sec.gov/Archives/edgar/data/1932687/000193268726000007/0001932687-26-000007-index.htm"/>
        <updated>2026-12-27T10:00:00-05:00</updated>
        <id>urn:tag:sec.gov,2008:accession-number=0001932687-26-000007</id>
      </entry>
      <entry>
        <title>D/A - Action Fund IV LP (0002092980) (Filer)</title>
        <link href="https://www.sec.gov/Archives/edgar/data/2092980/0001/index.htm"/>
        <updated>2026-12-27T09:00:00-05:00</updated>
      </entry>
      <entry>
        <title>D - Banner Etiwan Investor, LLC (0002171696) (Filer)</title>
        <link href="https://www.sec.gov/Archives/edgar/data/2171696/0002/index.htm"/>
        <updated>2026-12-27T08:00:00-05:00</updated>
      </entry>
    </feed>`;

  const entries = secTest.parseAtomEntries(xml);
  assert.equal(entries.length, 3);
  assert.equal(entries[0]!.title, "D - Tribexa Inc. (0001932687) (Filer)");
  assert.match(entries[0]!.link, /1932687/);
  assert.match(entries[0]!.id ?? "", /accession-number/);

  assert.equal(secTest.cleanFilerName("D - Tribexa Inc. (0001932687) (Filer)"), "Tribexa Inc.");
  assert.equal(secTest.cleanFilerName("D - Go Vitalize Inc. (0002171993) (Filer)"), "Go Vitalize Inc.");
  assert.equal(secTest.cleanFilerName("D/A - Bauplan, Inc. (0001961751) (Filer)"), null);
  assert.equal(secTest.cleanFilerName("D - Action Fund IV LP (0002092980) (Filer)"), null);
  assert.equal(secTest.cleanFilerName("D - Banner Etiwan Investor, LLC (0002171696) (Filer)"), null);
  assert.equal(secTest.cleanFilerName("D - TowerBrook Investors VII (Onshore), I.L.P. (0002101030) (Filer)"), null);
});

test("careers adapter parses JobPosting JSON-LD including @graph and remote roles", () => {
  const html = `<!doctype html><html><head>
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@graph": [
          { "@type": "Organization", "name": "Acme Careers" },
          {
            "@type": "JobPosting",
            "title": "Senior Engineer",
            "hiringOrganization": {
              "@type": "Organization",
              "name": "Acme <b>Labs</b>",
              "sameAs": "https://acme.example/?utm_source=job"
            },
            "jobLocation": {
              "@type": "Place",
              "address": {
                "@type": "PostalAddress",
                "addressLocality": "Austin",
                "addressRegion": "TX",
                "addressCountry": "US"
              }
            },
            "datePosted": "2026-12-20T00:00:00Z",
            "validThrough": "2027-02-01T00:00:00Z",
            "description": "<p>Build things with <strong>TypeScript</strong>.</p>"
          }
        ]
      }
    </script>
    <script type="application/ld+json">
      { "@type": "JobPosting", "title": "Support Engineer", "jobLocationType": "TELECOMMUTE",
        "hiringOrganization": "Acme Labs", "url": "https://acme.example/jobs/support",
        "datePosted": "2026-12-22T00:00:00Z" }
    </script>
    <script type="application/ld+json">{ not valid json </script>
  </head></html>`;

  const postings = parseJobPostingJsonLd(html, "https://acme.example/careers");
  assert.equal(postings.length, 2);
  const first = postings.find((posting) => posting.title === "Senior Engineer");
  assert.ok(first);
  assert.equal(first!.companyName, "Acme Labs");
  assert.equal(first!.companyWebsite, "https://acme.example/");
  assert.equal(first!.location, "Austin, TX, US");
  assert.equal(first!.remote, false);
  assert.equal(first!.summary, "Build things with TypeScript.");

  const second = postings.find((posting) => posting.title === "Support Engineer");
  assert.ok(second);
  assert.equal(second!.remote, true);
  assert.equal(second!.location, "Remote");
});

test("verification buckets obey privacy thresholds and rounded bands", () => {
  assert.equal(verificationBucket(0), null);
  assert.equal(verificationBucket(2), null);
  assert.equal(verificationBucket(3), "3+");
  assert.equal(verificationBucket(4), "3+");
  assert.equal(verificationBucket(5), "5+");
  assert.equal(verificationBucket(9), "5+");
  assert.equal(verificationBucket(10), "10+");
  assert.equal(verificationBucket(24), "10+");
  assert.equal(verificationBucket(25), "25+");
  assert.equal(verificationBucket(49), "25+");
  assert.equal(verificationBucket(50), "50+");
  assert.equal(verificationBucket(99), "50+");
  assert.equal(verificationBucket(100), "100+");
  assert.equal(verificationBucket(480), "100+");
  assert.equal(verificationBucket(Number.NaN), null);
  assert.equal(verificationBucket(-4), null);
});

test("feed cursor round-trips and rejects malformed values", () => {
  const cursor = { newestAt: "2026-12-28T00:00:00.000Z", id: "clx123" };
  const encoded = feedTest.encodeCursor(cursor);
  assert.deepEqual(feedTest.decodeCursor(encoded), cursor);
  assert.equal(feedTest.decodeCursor("not-a-cursor"), null);
  assert.equal(feedTest.decodeCursor(undefined), null);
  assert.equal(feedTest.decodeCursor(Buffer.from("{}").toString("base64url")), null);
});

test("company type classification is deterministic from existing public fields", () => {
  assert.equal(feedTest.classifyCompanyType({ industry: "Fintech" }), "fintech");
  assert.equal(feedTest.classifyCompanyType({ industry: "B2B" }), "b2b");
  assert.equal(feedTest.classifyCompanyType({ industry: "PropTech" }), "proptech");
  assert.equal(feedTest.classifyCompanyType({ industry: "Healthcare" }), "healthcare");
  assert.equal(feedTest.classifyCompanyType({ description: "An edtech learning platform" }), "education");
  assert.equal(feedTest.classifyCompanyType({ description: "Manufacturing robotics for logistics" }), "industrials");
  assert.equal(feedTest.classifyCompanyType({ description: "Consumer marketplace for fashion" }), "consumer");
  assert.equal(feedTest.classifyCompanyType({ description: "Agency and consulting services" }), "services");
  // Industry wins over description when it names a known sector.
  assert.equal(
    feedTest.classifyCompanyType({ industry: "Healthcare", description: "AI platform for clinics" }),
    "healthcare"
  );
  assert.equal(feedTest.classifyCompanyType({ industry: null, description: null }), "other");

  assert.equal(feedTest.parseFeedCompanyType("  FinTech "), "fintech");
  assert.equal(feedTest.parseFeedCompanyType("b2b"), "b2b");
  assert.equal(feedTest.parseFeedCompanyType("unknown"), null);
  assert.equal(feedTest.parseFeedCompanyType(null), null);
});

test("manual refresh decisions enforce disabled, single-flight and cooldown", () => {
  assert.deepEqual(
    decideRefreshRequest({ enabled: false, active: false, cooldownSeconds: 0 }),
    { status: "disabled" }
  );
  assert.deepEqual(
    decideRefreshRequest({ enabled: true, active: true, cooldownSeconds: 180 }),
    { status: "running" }
  );
  assert.deepEqual(
    decideRefreshRequest({ enabled: true, active: false, cooldownSeconds: 180 }),
    { status: "cooldown", retryAfterSeconds: 180 }
  );
  assert.deepEqual(
    decideRefreshRequest({ enabled: true, active: false, cooldownSeconds: 0 }),
    { status: "queued" }
  );
});

test("researched-company grouping dedupes public facts and never carries private fields", () => {
  const now = new Date("2026-12-28T00:00:00.000Z");
  const privateRow = {
    id: "lead-2",
    name: "ACME, Inc.",
    website: "https://www.acme.com/about",
    description: "Acme builds better things",
    industry: null,
    location: "San Francisco",
    teamSize: 20,
    remoteFriendly: true,
    email: "private@example.com",
    resumeText: "secret resume",
    fitReason: "private fit score"
  };
  const { groups, reviewed } = groupResearchedLeads([
    {
      id: "lead-1",
      name: "Acme",
      website: "https://acme.com",
      description: "Acme builds things",
      industry: "B2B",
      location: null,
      teamSize: null,
      remoteFriendly: false
    },
    privateRow,
    { id: "lead-3", name: "", website: "https://broken.example" }
  ], now);

  assert.equal(reviewed, 1);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.leadIds, ["lead-1", "lead-2"]);
  assert.equal(groups[0]!.candidate.name, "Acme");
  assert.equal(groups[0]!.candidate.location, "San Francisco");
  assert.equal(groups[0]!.candidate.teamSize, 20);
  assert.equal(groups[0]!.candidate.remoteFriendly, true);
  const serialized = JSON.stringify(groups[0]);
  assert.ok(!serialized.includes("private@example.com"));
  assert.ok(!serialized.includes("secret resume"));
  assert.ok(!serialized.includes("private fit score"));
});
