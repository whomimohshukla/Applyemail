import type {
  CompanyVerificationType,
  Prisma,
  PublicCompanySignal,
  PublicCompanySource,
  PublicCompanyStatus,
  PublicSignalType,
  PublicSourceKind
} from "@prisma/client";
import { prisma } from "../config/database.js";
import { bumpCacheVersion, cachedVersioned } from "./cache.service.js";
import { findOrCreateCompanyLead } from "./company-leads.service.js";

/**
 * Public Company Feed read/write service.
 *
 * Privacy boundary: every response in this file is built from explicit public
 * selects (PublicCompany, PublicCompanySignal, PublicCompanySource). No user
 * ids, emails, resumes, prompts, fit reasons, scores, contacts or campaign
 * data are ever selected or serialized. Community verifications are only
 * exposed as a rounded, thresholded bucket ("5+", "10+", ...).
 *
 * Cost boundary: the public catalog is cached as one versioned JSON document
 * in Redis so every tab, company-type filter, search and cursor page is served
 * without touching Postgres. Only cache misses (and write-triggered version
 * bumps) read the three public tables. Stored researched companies are reused
 * as the fallback seed when the catalog has not been populated yet, so a
 * brand-new account never lands on an empty feed.
 */

export const FEED_TABS = ["latest", "hiring", "funding", "new", "remote"] as const;
export type FeedTab = (typeof FEED_TABS)[number];

export const FEED_COMPANY_TYPES = [
  { id: "b2b", label: "B2B / SaaS" },
  { id: "fintech", label: "Fintech" },
  { id: "healthcare", label: "Healthcare" },
  { id: "proptech", label: "PropTech" },
  { id: "industrials", label: "Industrials" },
  { id: "consumer", label: "Consumer" },
  { id: "education", label: "Education" },
  { id: "services", label: "Services & consulting" },
  { id: "other", label: "Other" }
] as const;
export type FeedCompanyType = (typeof FEED_COMPANY_TYPES)[number]["id"];

export const FEED_PAGE_SIZE = 12;
const FEED_MAX_PAGE_SIZE = 24;
const FEED_CATALOG_CACHE_TTL_SECONDS = 300;
const FEED_DETAIL_CACHE_TTL_SECONDS = 120;
const VERIFICATION_WINDOW_DAYS = 365;
const VERIFICATION_MIN_COUNT = 3;
const MAX_ACTIVE_SIGNALS_PER_COMPANY = 6;
const SEED_RESEARCHED_LIMIT = 300;

const COMPANY_PUBLIC_SELECT = {
  id: true,
  slug: true,
  name: true,
  website: true,
  logoUrl: true,
  description: true,
  industry: true,
  location: true,
  teamSize: true,
  remoteFriendly: true,
  status: true,
  sourceCount: true,
  lastVerifiedAt: true,
  lastSignalAt: true,
  newestAt: true,
  createdAt: true
} satisfies Prisma.PublicCompanySelect;

type PublicCompanyRow = Prisma.PublicCompanyGetPayload<{ select: typeof COMPANY_PUBLIC_SELECT }>;

type SignalRow = Pick<
  PublicCompanySignal,
  "id" | "publicCompanyId" | "type" | "title" | "summary" | "sourceUrl" | "sourceName" | "observedAt" | "expiresAt"
>;

type SourceRow = Pick<
  PublicCompanySource,
  "id" | "publicCompanyId" | "kind" | "name" | "url" | "lastCheckedAt"
>;

export type PublicFeedSignal = {
  id: string;
  type: PublicSignalType;
  title: string;
  summary: string | null;
  sourceUrl: string;
  sourceName: string | null;
  observedAt: string;
  expiresAt: string | null;
};

export type PublicFeedSource = {
  id: string;
  kind: PublicSourceKind;
  name: string;
  url: string;
  lastCheckedAt: string;
};

export type PublicFeedCompany = {
  id: string;
  slug: string;
  name: string;
  website: string | null;
  logoUrl: string | null;
  description: string | null;
  industry: string | null;
  companyType: FeedCompanyType;
  location: string | null;
  teamSize: number | null;
  remoteFriendly: boolean;
  sourceCount: number;
  verifiedBy: string | null;
  lastVerifiedAt: string | null;
  lastSignalAt: string | null;
  newestAt: string;
  createdAt: string;
  signals: PublicFeedSignal[];
  sources?: PublicFeedSource[];
  profileUrl?: string;
};

export type FeedTypeCounts = Record<FeedCompanyType, number>;

export type FeedListResponse = {
  items: PublicFeedCompany[];
  nextCursor: string | null;
  hasMore: boolean;
  tab: FeedTab;
  type: FeedCompanyType | null;
  typeCounts: FeedTypeCounts;
  query: string;
  lastRefreshedAt: string | null;
};

type Cursor = { newestAt: string; id: string };

const COMPANY_TYPE_PATTERNS: Array<{ id: FeedCompanyType; pattern: RegExp }> = [
  {
    id: "fintech",
    pattern: /\b(fintech|financial|finance|banking|banks?|payments?|lending|loans?|insurtech|insurance|investing|investment|wealth|trading|brokerage|credit|accounting|taxation|crypto|blockchain|web3|neobank)\b/i
  },
  {
    id: "healthcare",
    pattern: /\b(healthcare|healthtech|health|medical|medicine|pharma|pharmaceuticals?|biotech|biotechnology|life sciences?|hospitals?|clinics?|telehealth|wellness|dental|nursing|therapy|therapeutics?|diagnostics?|pharmacy)\b/i
  },
  {
    id: "proptech",
    pattern: /\b(proptech|property|real estate|realty|construction|housing|rental|mortgage|architecture|architectural)\b/i
  },
  {
    id: "education",
    pattern: /\b(education|educational|edtech|e-learning|learning|training|schools?|universities|university|tutoring|tutors?|courses?|students?)\b/i
  },
  {
    id: "services",
    pattern: /\b(consulting|consultancy|consultants?|professional services|agencies|agency|outsourcing|offshoring|staffing|recruiting|recruitment|recruiters?|legal|law firms?|marketing|advertising|advertisement|public relations|media|design studios?|it services|software development services)\b/i
  },
  {
    id: "industrials",
    pattern: /\b(industrials?|industrial|manufacturing|manufacturers?|logistics|supply chain|transportation|transport|automotive|automobiles?|aerospace|aviation|defense|defence|energy|climate|cleantech|utilities|utility|agriculture|agricultural|mining|chemicals?|machinery|electronics|hardware|robotics|fleet)\b/i
  },
  {
    id: "consumer",
    pattern: /\b(consumer|retail|e-commerce|ecommerce|marketplaces?|food|beverages?|restaurants?|travel|hospitality|fashion|apparel|beauty|cosmetics?|fitness|entertainment|gaming|social|dating|music|streaming|pets?)\b/i
  },
  {
    id: "b2b",
    pattern: /\b(b2b|saas|software|enterprise|business|businesses|developer|devtools?|cloud|platform|data|analytics|artificial intelligence|ai|automation|crm|erp|productivity|collaboration|infrastructure|cybersecurity|security|apis?|information technology|technology|technologies|tech|it|sales|operations|human resources|hr|administration|backend|frontend|engineering)\b/i
  }
];

/**
 * Deterministic company-type classification derived from existing public
 * fields (no schema change). Industry wins when it names a sector; otherwise
 * the public description is used, falling back to "other".
 */
export function classifyCompanyType(input: {
  industry?: string | null;
  description?: string | null;
}): FeedCompanyType {
  for (const field of [input.industry, input.description]) {
    const value = field?.trim();
    if (!value) continue;
    for (const rule of COMPANY_TYPE_PATTERNS) {
      if (rule.pattern.test(value)) return rule.id;
    }
  }
  return "other";
}

export function parseFeedCompanyType(raw: string | null | undefined): FeedCompanyType | null {
  const value = raw?.trim().toLowerCase();
  if (!value) return null;
  return FEED_COMPANY_TYPES.some((option) => option.id === value)
    ? value as FeedCompanyType
    : null;
}

function emptyTypeCounts(): FeedTypeCounts {
  return Object.fromEntries(FEED_COMPANY_TYPES.map((option) => [option.id, 0])) as FeedTypeCounts;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string | null | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<Cursor>;
    if (typeof parsed.newestAt !== "string" || typeof parsed.id !== "string") return null;
    const date = new Date(parsed.newestAt);
    if (!Number.isFinite(date.getTime()) || !parsed.id) return null;
    return { newestAt: date.toISOString(), id: parsed.id };
  } catch {
    return null;
  }
}

/**
 * Privacy-safe verification display. Raw counts are never exposed; below the
 * threshold we return null so nobody can be singled out or inferred.
 */
export function verificationBucket(count: number): string | null {
  if (!Number.isFinite(count) || count < VERIFICATION_MIN_COUNT) return null;
  if (count < 5) return "3+";
  if (count < 10) return "5+";
  if (count < 25) return "10+";
  if (count < 50) return "25+";
  if (count < 100) return "50+";
  return "100+";
}

function serializeSignal(signal: SignalRow): PublicFeedSignal {
  return {
    id: signal.id,
    type: signal.type,
    title: signal.title,
    summary: signal.summary,
    sourceUrl: signal.sourceUrl,
    sourceName: signal.sourceName,
    observedAt: signal.observedAt.toISOString(),
    expiresAt: signal.expiresAt ? signal.expiresAt.toISOString() : null
  };
}

function serializeSource(source: SourceRow): PublicFeedSource {
  return {
    id: source.id,
    kind: source.kind,
    name: source.name,
    url: source.url,
    lastCheckedAt: source.lastCheckedAt.toISOString()
  };
}

async function verificationCounts(companyIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (companyIds.length === 0) return counts;
  const cutoff = new Date(Date.now() - VERIFICATION_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const rows = await prisma.companyVerification.findMany({
    where: {
      publicCompanyId: { in: companyIds },
      createdAt: { gte: cutoff }
    },
    select: { publicCompanyId: true, userId: true },
    distinct: ["publicCompanyId", "userId"]
  });
  for (const row of rows) {
    counts.set(row.publicCompanyId, (counts.get(row.publicCompanyId) ?? 0) + 1);
  }
  return counts;
}

function serializeCompany(
  company: PublicCompanyRow,
  signals: SignalRow[],
  sources: SourceRow[] | undefined,
  verificationTotal: number
): PublicFeedCompany {
  const bucket = verificationBucket(verificationTotal);
  const payload: PublicFeedCompany = {
    id: company.id,
    slug: company.slug,
    name: company.name,
    website: company.website,
    logoUrl: company.logoUrl,
    description: company.description,
    industry: company.industry,
    companyType: classifyCompanyType({ industry: company.industry, description: company.description }),
    location: company.location,
    teamSize: company.teamSize,
    remoteFriendly: company.remoteFriendly,
    sourceCount: company.sourceCount,
    verifiedBy: bucket,
    lastVerifiedAt: company.lastVerifiedAt ? company.lastVerifiedAt.toISOString() : null,
    lastSignalAt: company.lastSignalAt ? company.lastSignalAt.toISOString() : null,
    newestAt: company.newestAt.toISOString(),
    createdAt: company.createdAt.toISOString(),
    signals: signals.map(serializeSignal)
  };
  if (sources) {
    payload.sources = sources.map(serializeSource);
    payload.profileUrl = `/api/v1/feed/companies/${company.slug}`;
  }
  return payload;
}

type FeedCatalog = {
  items: PublicFeedCompany[];
  lastRefreshedAt: string | null;
};

function companyQuery() {
  return prisma.publicCompany.findMany({
    where: { status: "PUBLIC" as PublicCompanyStatus },
    orderBy: [{ newestAt: "desc" }, { id: "desc" }],
    select: COMPANY_PUBLIC_SELECT
  });
}

async function loadFeedCatalog(): Promise<FeedCatalog> {
  const now = new Date();
  let rows = await companyQuery();

  // On a fresh deployment (or if the catalog tables were just created), reuse
  // already-researched company facts immediately instead of showing an empty
  // feed until somebody manually refreshes external sources. This path is
  // DB-only, bounded, respects publicFeedOptOut, and never runs when the
  // catalog already has companies.
  if (rows.length === 0) {
    try {
      const { backfillResearchedCompanies } = await import("../feed-agents/publisher/publisher.agent.js");
      await backfillResearchedCompanies({ limit: SEED_RESEARCHED_LIMIT });
      rows = await companyQuery();
    } catch (error) {
      console.warn("[feed] Initial researched-company seed failed:", error instanceof Error ? error.message : error);
    }
  }

  if (rows.length === 0) return { items: [], lastRefreshedAt: null };

  const ids = rows.map((row) => row.id);
  const [allSignals, counts] = await Promise.all([
    prisma.publicCompanySignal.findMany({
      where: {
        publicCompanyId: { in: ids },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
      },
      orderBy: [{ observedAt: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        publicCompanyId: true,
        type: true,
        title: true,
        summary: true,
        sourceUrl: true,
        sourceName: true,
        observedAt: true,
        expiresAt: true
      }
    }),
    verificationCounts(ids)
  ]);

  const signalsByCompany = new Map<string, SignalRow[]>();
  for (const signal of allSignals) {
    const list = signalsByCompany.get(signal.publicCompanyId) ?? [];
    if (list.length < MAX_ACTIVE_SIGNALS_PER_COMPANY) list.push(signal);
    signalsByCompany.set(signal.publicCompanyId, list);
  }

  let lastRefreshedMs = 0;
  const items = rows.map((company) => {
    const verifiedAt = company.lastVerifiedAt?.getTime() ?? 0;
    if (verifiedAt > lastRefreshedMs) lastRefreshedMs = verifiedAt;
    return serializeCompany(
      company,
      signalsByCompany.get(company.id) ?? [],
      undefined,
      counts.get(company.id) ?? 0
    );
  });

  return {
    items,
    lastRefreshedAt: lastRefreshedMs > 0 ? new Date(lastRefreshedMs).toISOString() : null
  };
}

function hasActiveSignal(company: PublicFeedCompany, type: PublicSignalType, nowMs: number): boolean {
  return company.signals.some((signal) =>
    signal.type === type && (!signal.expiresAt || new Date(signal.expiresAt).getTime() > nowMs)
  );
}

function matchesTab(company: PublicFeedCompany, tab: FeedTab, nowMs: number): boolean {
  if (tab === "hiring") return hasActiveSignal(company, "HIRING", nowMs);
  if (tab === "funding") return hasActiveSignal(company, "SEED_FUNDING", nowMs);
  if (tab === "new") {
    return new Date(company.createdAt).getTime() >= nowMs - 45 * 24 * 60 * 60 * 1000;
  }
  if (tab === "remote") {
    return company.remoteFriendly || hasActiveSignal(company, "REMOTE", nowMs);
  }
  return true;
}

function matchesSearch(company: PublicFeedCompany, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return [company.name, company.description, company.industry, company.location]
    .some((value) => Boolean(value?.toLowerCase().includes(needle)));
}

function isAfterCursor(company: PublicFeedCompany, cursor: Cursor): boolean {
  const cursorMs = new Date(cursor.newestAt).getTime();
  const companyMs = new Date(company.newestAt).getTime();
  return companyMs < cursorMs || (companyMs === cursorMs && company.id < cursor.id);
}

export type FeedListInput = {
  tab?: string | null;
  type?: string | null;
  q?: string | null;
  cursor?: string | null;
  limit?: number | string | null;
};

export async function listFeed(input: FeedListInput): Promise<FeedListResponse> {
  const tab = (FEED_TABS as readonly string[]).includes(input.tab ?? "") ? input.tab as FeedTab : "latest";
  const type = parseFeedCompanyType(input.type);
  const query = (input.q ?? "").trim().slice(0, 80);
  const parsedLimit = typeof input.limit === "number" ? input.limit : Number(input.limit);
  const limit = Number.isFinite(parsedLimit) && parsedLimit > 0
    ? Math.min(Math.floor(parsedLimit), FEED_MAX_PAGE_SIZE)
    : FEED_PAGE_SIZE;
  const cursor = decodeCursor(input.cursor ?? undefined);

  // One versioned catalog entry serves every tab, company type, search and
  // cursor page. DB load stays flat regardless of how many users browse.
  const catalog = await cachedVersioned(
    "feed",
    "global",
    "catalog:v3",
    FEED_CATALOG_CACHE_TTL_SECONDS,
    loadFeedCatalog
  );

  const nowMs = Date.now();
  const base = catalog.items.filter((company) =>
    matchesTab(company, tab, nowMs) && matchesSearch(company, query)
  );

  const typeCounts = emptyTypeCounts();
  for (const company of base) typeCounts[company.companyType] += 1;

  const typed = type ? base.filter((company) => company.companyType === type) : base;
  const afterCursor = cursor ? typed.filter((company) => isAfterCursor(company, cursor)) : typed;
  const pageRows = afterCursor.slice(0, limit);
  const hasMore = afterCursor.length > limit;
  const last = pageRows[pageRows.length - 1];
  const nextCursor = hasMore && last
    ? encodeCursor({ newestAt: last.newestAt, id: last.id })
    : null;

  return {
    items: pageRows,
    nextCursor,
    hasMore: Boolean(nextCursor),
    tab,
    type,
    typeCounts,
    query,
    lastRefreshedAt: catalog.lastRefreshedAt
  };
}

export async function getFeedCompanyDetail(identifier: string): Promise<PublicFeedCompany | null> {
  const key = identifier.trim().slice(0, 140);
  if (!key) return null;
  const loader = async (): Promise<PublicFeedCompany | null> => {
    const company = await prisma.publicCompany.findFirst({
      where: {
        status: "PUBLIC",
        OR: [{ slug: key }, { id: key }]
      },
      select: COMPANY_PUBLIC_SELECT
    });
    if (!company) return null;
    const now = new Date();
    const [signals, sources, counts] = await Promise.all([
      prisma.publicCompanySignal.findMany({
        where: {
          publicCompanyId: company.id,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]
        },
        orderBy: [{ observedAt: "desc" }, { createdAt: "desc" }],
        take: MAX_ACTIVE_SIGNALS_PER_COMPANY * 2,
        select: {
          id: true,
          publicCompanyId: true,
          type: true,
          title: true,
          summary: true,
          sourceUrl: true,
          sourceName: true,
          observedAt: true,
          expiresAt: true
        }
      }),
      prisma.publicCompanySource.findMany({
        where: { publicCompanyId: company.id },
        orderBy: [{ kind: "asc" }, { name: "asc" }],
        take: 20,
        select: {
          id: true,
          publicCompanyId: true,
          kind: true,
          name: true,
          url: true,
          lastCheckedAt: true
        }
      }),
      verificationCounts([company.id])
    ]);
    return serializeCompany(company, signals, sources, counts.get(company.id) ?? 0);
  };

  if (key.startsWith("c") && key.length > 8) {
    return cachedVersioned("feed", "global", `detail:${key}`, FEED_DETAIL_CACHE_TTL_SECONDS, loader);
  }
  return loader();
}

export type FeedVerifyResult = {
  verifiedBy: string | null;
  alreadyVerified: boolean;
};

export async function verifyPublicCompany(input: {
  userId: string;
  identifier: string;
  type: CompanyVerificationType;
}): Promise<{ status: "ok"; result: FeedVerifyResult } | { status: "not_found" } | { status: "opted_out" }> {
  const key = input.identifier.trim().slice(0, 140);
  const [user, company] = await Promise.all([
    prisma.user.findUnique({ where: { id: input.userId }, select: { publicFeedOptOut: true } }),
    prisma.publicCompany.findFirst({
      where: { status: "PUBLIC", OR: [{ slug: key }, { id: key }] },
      select: { id: true }
    })
  ]);
  if (!user) return { status: "not_found" };
  if (user.publicFeedOptOut) return { status: "opted_out" };
  if (!company) return { status: "not_found" };

  const existing = await prisma.companyVerification.findUnique({
    where: {
      publicCompanyId_userId_type: {
        publicCompanyId: company.id,
        userId: input.userId,
        type: input.type
      }
    },
    select: { id: true }
  });
  if (!existing) {
    await prisma.companyVerification.create({
      data: {
        publicCompanyId: company.id,
        userId: input.userId,
        type: input.type
      }
    });
    await bumpCacheVersion("feed", "global");
  }
  const counts = await verificationCounts([company.id]);
  return {
    status: "ok",
    result: {
      verifiedBy: verificationBucket(counts.get(company.id) ?? 0),
      alreadyVerified: Boolean(existing)
    }
  };
}

export async function savePublicCompanyToLeads(input: {
  userId: string;
  identifier: string;
}): Promise<{ status: "ok"; leadId: string; existed: boolean } | { status: "not_found" }> {
  const key = input.identifier.trim().slice(0, 140);
  const company = await prisma.publicCompany.findFirst({
    where: { status: "PUBLIC", OR: [{ slug: key }, { id: key }] },
    select: {
      id: true,
      name: true,
      website: true,
      description: true,
      industry: true,
      location: true,
      teamSize: true,
      remoteFriendly: true
    }
  });
  if (!company) return { status: "not_found" };

  const saved = await prisma.$transaction(async (transaction) => {
    const outcome = await findOrCreateCompanyLead(transaction, input.userId, {
      name: company.name,
      website: company.website,
      description: company.description,
      industry: company.industry,
      location: company.location,
      teamSize: company.teamSize,
      remoteFriendly: company.remoteFriendly,
      origin: "FEED"
    });
    if (outcome.lead.publicCompanyId !== company.id) {
      await transaction.companyLead.update({
        where: { id: outcome.lead.id },
        data: { publicCompanyId: company.id }
      });
    }
    return outcome;
  }, { maxWait: 10000, timeout: 30000 });

  // The Companies page list is cached per user; refresh it so a fresh feed
  // save shows up under "Saved from Feed" immediately.
  await bumpCacheVersion("leads", input.userId);
  return { status: "ok", leadId: saved.lead.id, existed: saved.seenBefore };
}

export const __test = { encodeCursor, decodeCursor, classifyCompanyType, parseFeedCompanyType };
