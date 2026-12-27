import assert from "node:assert/strict";
import test from "node:test";
import { findOrCreateCompanyLead } from "../src/services/company-leads.service.js";

type FakeLead = {
  id: string;
  origin: "RESEARCH" | "FEED";
  website?: string | null;
  score?: number | null;
  fitReason?: string | null;
  status?: string;
  timesFound?: number;
  publicCompanyId?: string | null;
};

function fakeTransaction(existing?: FakeLead) {
  const calls = {
    create: [] as Array<Record<string, unknown>>,
    update: [] as Array<Record<string, unknown>>,
    identityCreate: [] as Array<Record<string, unknown>>
  };
  const matches = existing
    ? [{
        companyLeadId: existing.id,
        normalizedValue: "name:acme",
        companyLead: existing
      }]
    : [];
  const transaction = {
    companyLeadIdentity: {
      findMany: async () => matches,
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        calls.identityCreate.push(...data);
        return { count: data.length };
      }
    },
    companyLead: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        calls.create.push(data);
        return { id: "lead-new", website: data.website ?? null, ...data };
      },
      update: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        calls.update.push({ where, data });
        return { ...existing, ...data, id: existing?.id ?? "lead-existing" };
      }
    }
  };
  return { transaction, calls };
}

test("saving a new company from the Feed records origin FEED without inventing fit data", async () => {
  const { transaction, calls } = fakeTransaction();
  const result = await findOrCreateCompanyLead(
    transaction as never,
    "user-1",
    {
      name: "Acme",
      website: "https://acme.com",
      origin: "FEED"
    }
  );

  assert.equal(calls.create.length, 1);
  assert.equal(calls.create[0]!.origin, "FEED");
  assert.equal(calls.create[0]!.score, null);
  assert.equal(calls.create[0]!.fitReason, null);
  assert.equal(calls.update.length, 0);
  assert.equal(result.lead.origin, "FEED");
});

test("feed save of an existing researched lead never mutates or downgrades it", async () => {
  const researched: FakeLead = {
    id: "lead-1",
    origin: "RESEARCH",
    website: "https://acme.com",
    score: 92,
    fitReason: "Strong resume match",
    timesFound: 3
  };
  const { transaction, calls } = fakeTransaction(researched);
  const result = await findOrCreateCompanyLead(
    transaction as never,
    "user-1",
    {
      name: "Acme",
      website: "https://acme.com",
      description: "Feed description",
      score: null,
      origin: "FEED"
    }
  );

  assert.equal(result.seenBefore, true);
  assert.equal(result.lead, researched);
  assert.equal(calls.update.length, 0);
  assert.equal(calls.create.length, 0);
  assert.equal(result.lead.origin, "RESEARCH");
});

test("a research save promotes an existing feed bookmark to RESEARCH", async () => {
  const bookmarked: FakeLead = {
    id: "lead-2",
    origin: "FEED",
    website: "https://acme.com",
    score: null,
    fitReason: null,
    timesFound: 1
  };
  const { transaction, calls } = fakeTransaction(bookmarked);
  const result = await findOrCreateCompanyLead(
    transaction as never,
    "user-1",
    {
      name: "Acme",
      website: "https://acme.com",
      score: 88,
      fitReason: "Matches the resume"
    }
  );

  assert.equal(calls.update.length, 1);
  const data = calls.update[0]!.data as Record<string, unknown>;
  assert.equal(data.origin, "RESEARCH");
  assert.equal(data.score, 88);
  assert.equal(data.fitReason, "Matches the resume");
  assert.equal(result.lead.origin, "RESEARCH");
});
