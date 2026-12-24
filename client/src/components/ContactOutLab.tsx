import { useEffect, useMemo, useState } from "react";
import { FlaskConical } from "lucide-react";
import { BrandSelect } from "./BrandSelect.js";
import { request } from "../lib/api.js";
import {
  testContactOut,
  type ContactOutTestAction,
  type ContactOutTestInput,
  type ContactOutTestResult
} from "../lib/integrations-api.js";
import type { CompanyDetail, CompanyLead, OutreachContact } from "../types/research.js";

const ACTIONS: Array<{
  id: ContactOutTestAction;
  label: string;
  endpoint: string;
  description: string;
}> = [
  {
    id: "usage",
    label: "Key & usage",
    endpoint: "GET /v1/stats",
    description: "Check the key, its sandbox status, and remaining credits."
  },
  {
    id: "company",
    label: "Company data",
    endpoint: "POST /v1/domain/enrich",
    description: "Industry, size, location, funding, tech, and specialties for a domain."
  },
  {
    id: "linkedin",
    label: "LinkedIn profile",
    endpoint: "GET /v1/linkedin/enrich",
    description: "Full profile: headline, company, location, experience, education, skills."
  },
  {
    id: "people",
    label: "People search",
    endpoint: "POST /v1/people/search",
    description: "Find people by company and job title, including their emails."
  },
  {
    id: "decision-makers",
    label: "Decision makers",
    endpoint: "GET /v1/people/decision-makers",
    description: "Senior people at a company by domain or name."
  },
  {
    id: "contact",
    label: "Person & email",
    endpoint: "GET /v1/people/linkedin",
    description: "Work email and contact details for one person by LinkedIn URL or name."
  },
  {
    id: "verify",
    label: "Verify email",
    endpoint: "POST /v1/email/verifier",
    description: "Check whether a single email address is valid and deliverable."
  }
];

function domainFromWebsite(website: string | null): string {
  if (!website) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`);
    return url.hostname.replace(/^www\./i, "");
  } catch {
    return website.replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0] ?? "";
  }
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <div className="mt-3">
      <p className="mb-1 text-[10px] font-semibold uppercase tracking-[.14em] text-neutral-500">{label}</p>
      <pre className="max-h-80 overflow-auto rounded-lg border border-slate-200 bg-white p-3 text-[11px] leading-5 text-neutral-800">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

export function ContactOutLab({ hasSavedKey }: { hasSavedKey: boolean }) {
  const [action, setAction] = useState<ContactOutTestAction>("company");
  const [domain, setDomain] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [jobTitles, setJobTitles] = useState("founder, CTO, VP Engineering, head of people");
  const [location, setLocation] = useState("");
  const [linkedinUrl, setLinkedinUrl] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");

  const [leads, setLeads] = useState<CompanyLead[]>([]);
  const [selectedLeadId, setSelectedLeadId] = useState("");
  const [contacts, setContacts] = useState<OutreachContact[]>([]);
  const [selectedContactId, setSelectedContactId] = useState("");
  const [loadingLead, setLoadingLead] = useState(false);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ContactOutTestResult | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const data = await request<{ leads: CompanyLead[] }>("/research/leads");
        setLeads(data.leads);
      } catch {
        // The lab still works with manual input if research leads fail to load.
      }
    })();
  }, []);

  const active = useMemo(() => ACTIONS.find((item) => item.id === action) ?? ACTIONS[0], [action]);
  const selectedContact = contacts.find((contact) => contact.id === selectedContactId) ?? null;

  async function loadLead(leadId: string) {
    setSelectedLeadId(leadId);
    setContacts([]);
    setSelectedContactId("");
    if (!leadId) return;

    const lead = leads.find((item) => item.id === leadId);
    if (lead) {
      setCompanyName(lead.name);
      setDomain(domainFromWebsite(lead.website));
      setLocation(lead.location ?? "");
    }

    setLoadingLead(true);
    try {
      const detail = await request<CompanyDetail>(`/research/leads/${encodeURIComponent(leadId)}`);
      setContacts(detail.contacts);
      if (detail.contacts.length === 1) applyContact(detail.contacts[0]);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load researched people.");
    } finally {
      setLoadingLead(false);
    }
  }

  function applyContact(contact: OutreachContact) {
    setSelectedContactId(contact.id);
    setFirstName(contact.firstName);
    setLastName(contact.lastName);
    setLinkedinUrl(contact.linkedinUrl ?? "");
    if (contact.email) setEmail(contact.email);
  }

  function buildInput(): ContactOutTestInput {
    const base: ContactOutTestInput = { action };
    if (action === "company") base.domain = domain.trim();
    if (action === "linkedin") base.linkedinUrl = linkedinUrl.trim();
    if (action === "people") {
      base.companyName = companyName.trim();
      base.companyDomain = domain.trim();
      base.jobTitles = jobTitles
        .split(",")
        .map((title) => title.trim())
        .filter(Boolean);
      base.location = location.trim();
      base.pageSize = 10;
    }
    if (action === "decision-makers") {
      base.domain = domain.trim();
      base.companyName = companyName.trim();
    }
    if (action === "contact") {
      base.linkedinUrl = linkedinUrl.trim();
      base.firstName = firstName.trim();
      base.lastName = lastName.trim();
      base.companyName = companyName.trim();
      base.companyDomain = domain.trim();
    }
    if (action === "verify") base.email = email.trim();
    return base;
  }

  async function runTest() {
    setRunning(true);
    setError("");
    setResult(null);
    try {
      setResult(await testContactOut(buildInput()));
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : "The ContactOut test failed.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="settings-lab-note rounded-xl border border-slate-200 bg-[#f6f2e9] p-3 text-[11px] leading-5 text-neutral-600 shadow-sm">
        <p>
          Run any ContactOut endpoint against your saved key and inspect the complete response. Tests use the saved key,
          so save a new key above before testing. Lookups can consume ContactOut credits.
        </p>
        {!hasSavedKey && <p className="mt-1 font-semibold text-amber-700">No key saved yet — add one above first.</p>}
      </div>

      <div className="co-lab-actions flex flex-wrap gap-1.5">
        {ACTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setAction(item.id);
              setResult(null);
              setError("");
            }}
            className={`co-lab-action inline-flex min-h-11 items-center justify-center rounded-full border px-3 py-1.5 text-[11.5px] font-semibold transition sm:min-h-0 sm:text-[11px] ${
              action === item.id
                ? "border-neutral-900 bg-neutral-900 text-white"
                : "border-slate-200 bg-white text-neutral-600 hover:border-slate-300 hover:bg-neutral-50"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <p className="text-xs font-semibold text-neutral-900">{active.label}</p>
        <p className="mt-0.5 break-all font-mono text-[10px] text-neutral-500">{active.endpoint}</p>
        <p className="mt-1 text-[11px] leading-5 text-neutral-600">{active.description}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-lead">
            Load a researched company
          </label>
          <BrandSelect
            id="co-lab-lead"
            value={selectedLeadId}
            onChange={(next) => void loadLead(next)}
            className="field-input"
            options={[
              { value: "", label: "Choose a saved lead (optional)" },
              ...leads.map((lead) => ({
                value: lead.id,
                label: `${lead.name}${lead.location ? ` — ${lead.location}` : ""}`
              }))
            ]}
            menuMinWidth={300}
          />
        </div>

        {action !== "usage" && action !== "verify" && (
          <>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-company">
                Company name
              </label>
              <input
                id="co-lab-company"
                value={companyName}
                onChange={(event) => setCompanyName(event.target.value)}
                placeholder="Maze"
                className="field-input"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-domain">
                Company domain
              </label>
              <input
                id="co-lab-domain"
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                placeholder="maze.co"
                className="field-input"
              />
            </div>
          </>
        )}

        {(action === "linkedin" || action === "contact" || action === "decision-makers") && (
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-linkedin">
              LinkedIn profile URL {action === "decision-makers" ? "(optional company URL)" : ""}
            </label>
            <input
              id="co-lab-linkedin"
              value={linkedinUrl}
              onChange={(event) => setLinkedinUrl(event.target.value)}
              placeholder="https://www.linkedin.com/in/..."
              className="field-input"
            />
          </div>
        )}

        {action === "people" && (
          <>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-titles">
                Job titles (comma separated)
              </label>
              <input
                id="co-lab-titles"
                value={jobTitles}
                onChange={(event) => setJobTitles(event.target.value)}
                className="field-input"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-location">
                Location (optional)
              </label>
              <input
                id="co-lab-location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                placeholder="Amsterdam, Netherlands"
                className="field-input"
              />
            </div>
          </>
        )}

        {action === "contact" && (
          <>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-first">
                First name
              </label>
              <input
                id="co-lab-first"
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
                className="field-input"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-last">
                Last name
              </label>
              <input
                id="co-lab-last"
                value={lastName}
                onChange={(event) => setLastName(event.target.value)}
                className="field-input"
              />
            </div>
          </>
        )}

        {action === "verify" && (
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-email">
              Email to verify
            </label>
            <input
              id="co-lab-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@company.com"
              className="field-input"
            />
          </div>
        )}

        {action === "contact" && contacts.length > 0 && (
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium text-neutral-600" htmlFor="co-lab-contact">
              People extracted from research
            </label>
            <BrandSelect
              id="co-lab-contact"
              value={selectedContactId}
              onChange={(next) => {
                const contact = contacts.find((item) => item.id === next);
                if (contact) applyContact(contact);
              }}
              className="field-input"
              options={[
                { value: "", label: "Choose a researched person" },
                ...contacts.map((contact) => ({
                  value: contact.id,
                  label: `${contact.fullName}${contact.position ? ` — ${contact.position}` : ""}${contact.email ? ` — ${contact.email}` : ""}`
                }))
              ]}
              menuMinWidth={300}
            />
            {selectedContact?.email ? (
              <p className="mt-1 text-[11px] text-neutral-500">
                Saved email: <span className="font-mono">{selectedContact.email}</span>
                {selectedContact.emailVerified ? " (verified)" : ""}
              </p>
            ) : null}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void runTest()}
          disabled={running || !hasSavedKey || loadingLead}
          className="co-lab-run btn-primary btn-sm max-sm:w-full max-sm:justify-center"
        >
          {`Run ${active.label.toLowerCase()}`}
        </button>
        {loadingLead && <span className="text-[11px] text-neutral-500">Loading researched people...</span>}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900" role="alert">
          {error}
        </div>
      )}

      {result && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[10px] font-semibold text-neutral-700">
              {result.request.method} {result.request.path}
            </span>
            <span
              className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                result.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"
              }`}
            >
              HTTP {result.httpStatus}
            </span>
            {result.sandbox && (
              <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[10px] font-semibold text-amber-900">
                Sandbox key — sample data
              </span>
            )}
          </div>

          {result.message && <p className="mt-2 text-xs leading-5 text-neutral-600">{result.message}</p>}
          {result.normalizedError && (
            <p className="mt-2 text-xs leading-5 text-amber-700">
              Could not normalize this response: {result.normalizedError}
            </p>
          )}

          {(result.request.query || result.request.body) && (
            <JsonBlock
              label="Request sent"
              value={{ query: result.request.query, body: result.request.body }}
            />
          )}
          <JsonBlock label="Normalized details" value={result.normalized} />
          <JsonBlock label="Raw ContactOut response" value={result.raw} />
        </div>
      )}

      <p className="flex items-start gap-1.5 text-[11px] leading-5 text-neutral-500">
        <FlaskConical size={13} className="mt-1 shrink-0" /> Test output is shown here only and is never saved to a lead or contact.
      </p>
    </div>
  );
}

export default ContactOutLab;
