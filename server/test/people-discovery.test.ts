import assert from "node:assert/strict";
import test from "node:test";
import type { ContactOutPerson } from "../src/services/contactout.service.js";
import type { ResumeProfile } from "../src/services/research.schemas.js";
import {
  belongsToTargetCompany,
  buildDiscoveryQueries,
  companyNameMatch,
  contactOutPeopleToCandidates,
  evidenceSaysFormerAtCompany,
  linkedinUrlSupported,
  rankDiscoveryCandidates,
  targetCompanyDomain,
  type DiscoveryCandidate,
  type DiscoveryTarget
} from "../src/services/people-discovery.js";
import {
  apolloPeopleSearchUrl,
  contactOutCompanySearchUrl,
  contactOutPersonSearchUrl
} from "../../client/src/lib/external-search.ts";

const target: DiscoveryTarget = {
  name: "AskVinny",
  website: "https://www.askvinny.com",
  location: "Bengaluru, India"
};

function makePerson(overrides: Partial<ContactOutPerson> = {}): ContactOutPerson {
  return {
    linkedinUrl: "https://www.linkedin.com/in/jane-doe",
    fullName: "Jane Doe",
    position: "CTO",
    headline: "CTO at AskVinny",
    company: "AskVinny",
    companyDomain: "askvinny.com",
    location: "Bengaluru, India",
    photoUrl: null,
    email: null,
    workEmails: [],
    personalEmails: [],
    phoneNumbers: [],
    confidence: 0,
    verified: false,
    skills: [],
    experience: [],
    details: null,
    ...overrides
  };
}

function candidate(overrides: Partial<DiscoveryCandidate> = {}): DiscoveryCandidate {
  return {
    fullName: "Jane Doe",
    position: "CTO",
    company: "AskVinny",
    linkedinUrl: "https://www.linkedin.com/in/jane-doe",
    evidenceUrl: "https://www.linkedin.com/in/jane-doe",
    reason: "Current CTO at AskVinny.",
    ...overrides
  };
}

test("companyNameMatch distinguishes concatenated brands and keys off exact names", () => {
  assert.equal(companyNameMatch("AskVinny", "AskVinny Inc."), true);
  assert.equal(companyNameMatch("AskVinny", "Ask Vinny"), true);
  assert.equal(companyNameMatch("AskVinny", "ASKVINNY"), true);
  assert.equal(companyNameMatch("AskVinny", "Vinny"), false);
  assert.equal(companyNameMatch("AskVinny", ""), null);
  assert.equal(companyNameMatch("Taurgo", "Taurgo Media"), false);
});

test("targetCompanyDomain ignores profile/directory websites", () => {
  assert.equal(targetCompanyDomain("https://www.askvinny.com/team"), "askvinny.com");
  assert.equal(targetCompanyDomain("https://www.linkedin.com/company/askvinny"), null);
  assert.equal(targetCompanyDomain("https://www.crunchbase.com/organization/askvinny"), null);
  assert.equal(targetCompanyDomain(null), null);
});

test("belongsToTargetCompany accepts target-domain evidence with blank company", () => {
  assert.equal(
    belongsToTargetCompany(target, {
      companyName: "",
      evidenceUrl: "https://www.askvinny.com/team",
      evidenceContent: "Jane Doe, CTO"
    }),
    true
  );
});

test("belongsToTargetCompany rejects same-name different-company and sibling TLD", () => {
  assert.equal(
    belongsToTargetCompany(target, {
      companyName: "Vinny",
      evidenceUrl: "https://www.linkedin.com/in/jane-doe",
      evidenceContent: "Jane Doe - CTO at Vinny | LinkedIn"
    }),
    false
  );
  assert.equal(
    belongsToTargetCompany(
      { name: "Taurgo", website: "https://taurgo.in" },
      {
        companyName: "Taurgo",
        companyDomainOrUrl: "https://taurgo.com",
        evidenceUrl: "https://www.linkedin.com/in/jane-doe"
      }
    ),
    false
  );
  assert.equal(
    belongsToTargetCompany(
      { name: "Taurgo", website: "https://taurgo.in" },
      {
        companyName: "Taurgo",
        evidenceUrl: "https://www.linkedin.com/in/jane-doe",
        evidenceContent: "Jane Doe leads engineering at taurgo.com"
      }
    ),
    false
  );
  assert.equal(
    belongsToTargetCompany(target, {
      companyName: "AskVinny",
      evidenceUrl: "https://www.linkedin.com/in/jane-doe",
      evidenceContent: "Jane Doe - CTO at AskVinny | LinkedIn"
    }),
    true
  );
});

test("former-role and non-employee evidence is rejected while current role after a former role is kept", () => {
  assert.equal(
    evidenceSaysFormerAtCompany(
      "Jane Doe",
      "AskVinny",
      "Jane Doe is a former CTO at AskVinny."
    ),
    true
  );
  assert.equal(
    evidenceSaysFormerAtCompany(
      "Jane Doe",
      "AskVinny",
      "Jane Doe is an advisor at AskVinny."
    ),
    true
  );
  assert.equal(
    evidenceSaysFormerAtCompany(
      "Jane Doe",
      "AskVinny",
      "Jane Doe was previously at OtherCo, now CTO at AskVinny."
    ),
    false
  );
  assert.equal(
    evidenceSaysFormerAtCompany(
      "Jane Doe",
      "AskVinny",
      "Jane Doe was previously at AskVinny, now CTO at OtherCo."
    ),
    true
  );

  const ranked = rankDiscoveryCandidates([
    candidate({ fullName: "Former Person", position: "Former CTO", linkedinUrl: "https://www.linkedin.com/in/former-person", evidenceUrl: "https://www.linkedin.com/in/former-person" }),
    candidate({
      fullName: "Advisor Person",
      position: "Board Member & Advisor",
      linkedinUrl: "https://www.linkedin.com/in/advisor-person",
      evidenceUrl: "https://www.linkedin.com/in/advisor-person"
    }),
    candidate({ fullName: "Current Person", linkedinUrl: "https://www.linkedin.com/in/current-person", evidenceUrl: "https://www.linkedin.com/in/current-person" })
  ], {
    target,
    profile: null
  });
  assert.deepEqual(ranked.map((item) => item.fullName), ["Current Person"]);
});

test("ranking dedupes profiles, excludes existing contacts, and ranks strong alignment first", () => {
  const profile = {
    headline: "Software Engineer",
    roles: ["Full-stack Engineer"],
    skills: ["TypeScript", "React"],
    industries: ["SaaS"]
  } as unknown as ResumeProfile;

  const ranked = rankDiscoveryCandidates([
    candidate({ fullName: "Jane Doe", position: "CTO", company: "AskVinny", evidenceUrl: "https://www.askvinny.com/team", evidenceContent: "Jane Doe, CTO" }),
    candidate({ fullName: "Jane Doe", position: "CTO", company: "AskVinny", source: "contactout", reason: "Found via ContactOut company search as CTO.", evidenceUrl: "https://www.linkedin.com/in/jane-doe" }),
    candidate({
      fullName: "Riya Engineer",
      position: "Software Engineer",
      linkedinUrl: "https://www.linkedin.com/in/riya-engineer",
      evidenceUrl: "https://www.linkedin.com/in/riya-engineer",
      evidenceContent: "Riya Engineer - Software Engineer at AskVinny | LinkedIn"
    }),
    candidate({
      fullName: "Generic Staff",
      position: "Operations Specialist",
      company: "AskVinny",
      linkedinUrl: "https://www.linkedin.com/in/generic-staff",
      evidenceUrl: "https://www.linkedin.com/in/generic-staff",
      evidenceContent: "Generic Staff - Operations at AskVinny | LinkedIn"
    })
  ], { target, profile });

  assert.deepEqual(ranked.map((item) => item.fullName), ["Jane Doe", "Riya Engineer", "Generic Staff"]);
  assert.equal(ranked.filter((item) => item.fullName === "Jane Doe").length, 1);
  assert.equal(ranked[0]!.source, "contactout");

  const withoutExisting = rankDiscoveryCandidates(
    [
      candidate({ fullName: "Jane Doe", linkedinUrl: "https://www.linkedin.com/in/jane-doe" }),
      candidate({
        fullName: "Jane Doe",
        linkedinUrl: "https://www.linkedin.com/in/jane-doe-other",
        evidenceUrl: "https://www.linkedin.com/in/jane-doe-other"
      }),
      candidate({
        fullName: "Jane Doe",
        linkedinUrl: "https://www.linkedin.com/in/jane-doe-other",
        evidenceUrl: "https://www.linkedin.com/in/jane-doe-other"
      })
    ],
    {
      target,
      profile: null,
      existing: [{ fullName: "Jane Doe", linkedinUrl: "https://www.linkedin.com/in/jane-doe" }]
    }
  );
  assert.equal(withoutExisting.length, 1);
  assert.equal(withoutExisting[0]!.linkedinUrl, "https://www.linkedin.com/in/jane-doe-other");
});

test("linkedinUrlSupported rejects guessed profile URLs", () => {
  const evidence = [{ url: "https://www.askvinny.com/team", title: "Team", content: "Jane is CTO" }];
  assert.equal(linkedinUrlSupported("https://www.linkedin.com/in/jane-doe", evidence), false);
  assert.equal(
    linkedinUrlSupported("https://www.linkedin.com/in/jane-doe", [
      ...evidence,
      { url: "https://www.linkedin.com/in/jane-doe", title: "Jane Doe", content: "CTO at AskVinny" }
    ]),
    true
  );
});

test("buildDiscoveryQueries spans the target website, LinkedIn and profile-relevant roles", () => {
  const profile = {
    headline: "Product Designer",
    roles: ["Designer"],
    skills: ["Figma", "UX"],
    industries: ["SaaS"]
  } as unknown as ResumeProfile;
  const queries = buildDiscoveryQueries({
    companyName: "AskVinny",
    website: "https://www.askvinny.com",
    industry: "Software",
    location: "Bengaluru",
    profile
  });
  assert.ok(queries.length > 8 && queries.length <= 12);
  assert.ok(queries.some((query) => query.includes("site:askvinny.com") && query.includes("team")));
  assert.ok(queries.some((query) => query.includes("site:linkedin.com/in") && query.includes("AskVinny")));
  assert.ok(queries.some((query) => query.includes("design") && query.includes("AskVinny")));
  assert.ok(queries.every((query) => !/\bVinny\b/i.test(query)));

  const directoryQueries = buildDiscoveryQueries({
    companyName: "AskVinny",
    website: "https://www.linkedin.com/company/askvinny",
    industry: "Software",
    location: "Bengaluru",
    profile: null
  });
  assert.ok(!directoryQueries.some((query) => query.startsWith("site:www.linkedin.com (")));
  assert.ok(directoryQueries.some((query) => query.includes("site:linkedin.com/in")));
});

test("contactOutPeopleToCandidates applies strict identity checks", () => {
  const mapped = contactOutPeopleToCandidates([
    makePerson(),
    makePerson({
      linkedinUrl: "https://www.linkedin.com/in/vinny-other",
      fullName: "Vinny Other",
      company: "Vinny",
      companyDomain: "vinny.ai",
      headline: "CEO at Vinny"
    }),
    makePerson({
      linkedinUrl: "https://www.linkedin.com/in/former-exec",
      fullName: "Former Exec",
      position: "Former CEO",
      headline: "Former CEO at AskVinny"
    }),
    makePerson({
      linkedinUrl: "https://www.linkedin.com/in/blank-company",
      fullName: "Blank Company",
      company: null,
      companyDomain: null,
      headline: "VP Engineering"
    })
  ], target, { anchoredByCompanySearch: true, anchorDomain: "askvinny.com" });

  assert.deepEqual(mapped.map((item) => item.fullName), ["Jane Doe", "Blank Company"]);

  const unanchored = contactOutPeopleToCandidates([
    makePerson({ company: null, companyDomain: null, headline: "VP Engineering" })
  ], target, { anchoredByCompanySearch: false });
  assert.equal(unanchored.length, 0);
});

test("ContactOut manual URLs use name-only person search, company-only fallback, and no forced location", () => {
  const person = new URL(contactOutPersonSearchUrl("Vinny", "AskVinny", "Bengaluru, India"));
  assert.equal(person.searchParams.get("nm"), "Vinny");
  assert.equal(person.searchParams.get("company"), null);
  assert.equal(person.searchParams.get("location"), null);

  const fallback = new URL(contactOutPersonSearchUrl("contact", "AskVinny", "Bengaluru, India"));
  assert.equal(fallback.searchParams.get("nm"), null);
  assert.equal(fallback.searchParams.get("company"), "AskVinny");
  assert.equal(fallback.searchParams.get("location"), null);

  const company = new URL(contactOutCompanySearchUrl("AskVinny", "Bengaluru, India"));
  assert.equal(company.searchParams.get("company"), "AskVinny");
  assert.equal(company.searchParams.get("location"), null);

  const apollo = new URL(apolloPeopleSearchUrl("Vinny", "AskVinny", "Bengaluru, India").replace("#/people?", "?"));
  assert.equal(apollo.searchParams.get("keywords"), "Vinny AskVinny");
  assert.equal(apollo.searchParams.get("person_locations[]"), "Bengaluru, India");
});
