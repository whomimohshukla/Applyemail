import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  Check,
  ChevronDown,
  Expand,
  FileText,
  ListPlus,
  Mail,
  MapPin,
  Paperclip,
  Send,
  Sparkles,
  User,
  Users
} from "lucide-react";
import { createCampaign, generateCampaignTemplate } from "../lib/campaigns-api";
import {
  bulkRecipientCompany,
  formatBulkDuration,
  parseBulkRecipients
} from "../lib/bulk-recipients.js";
import { getContacts, setPrimaryEmail, type Contact } from "../lib/contacts-api";
import { emailsOf } from "../lib/contact-emails.js";
import { getEmailAccount } from "../lib/integrations-api";
import { request } from "../lib/api.js";
import { toast } from "../lib/feedback.js";
import GmailConnectButton from "../components/GmailConnectButton";
import { Glyph } from "../components/Glyph.js";
import { CompanyLogo } from "../components/CompanyLogo.js";
import { BrandCheckbox, BrandSwitch } from "../components/BrandControls.js";
import { BrandSelect } from "../components/BrandSelect.js";
import { GmailIcon } from "../components/Icons.js";
import { PromptEditor } from "../components/PromptEditor.js";
import { WritingSheet } from "../components/StreamingText.js";
import { useWordStream } from "../hooks/useWordStream.js";
import { RECIPIENT_PERSONA_OPTIONS, personaInfoFor } from "../lib/recipient-personas.js";
import type { ResumeRecord } from "../types/research.js";
import type { User as AppUser } from "../types/user.js";

type LeadIntel = {
  name: string;
  website: string | null;
  description: string | null;
  industry: string | null;
  location: string | null;
  fitReason: string | null;
};

const templateVariables = [
  "{{firstName}}",
  "{{lastName}}",
  "{{fullName}}",
  "{{position}}",
  "{{companyName}}",
  "{{companyIndustry}}",
  "{{companyLocation}}",
  "{{myName}}",
  "{{myHeadline}}",
  "{{mySkills}}",
  "{{myExperience}}"
];

/** Professional HR-inbox template used as the bulk-mode starting point. */
const BULK_TEMPLATE_BODY = [
  "Dear {{companyName}} HR team,",
  "",
  "I hope this message finds you well. I am {{myName}}, and I would like to express my interest in opportunities at {{companyName}} that match my background.",
  "",
  "I have attached my resume for your review. I would be grateful if you could consider my profile for a suitable role, or point me to the right person on your team.",
  "",
  "Thank you for your time and consideration. If this is not relevant to you, please feel free to disregard this message.",
  "",
  "Best regards,",
  "{{myName}}"
].join("\n");

function hostOf(website?: string | null) {
  if (!website) return "";
  try {
    return new URL(website.startsWith("http") ? website : `https://${website}`).hostname.replace(/^www\./, "");
  } catch {
    return website;
  }
}

function initialsOf(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export default function CampaignCreatePage({
  navigate,
  locationState
}: {
  navigate: (path: string) => void;
  locationState?: { contactIds?: string[]; mode?: string };
}) {
  const preselectedContactIds = locationState?.contactIds ?? [];
  const initialRecipientMode: "contacts" | "bulk" =
    locationState?.mode === "bulk" ||
    new URLSearchParams(window.location.search).get("mode") === "bulk"
      ? "bulk"
      : "contacts";

  const [name, setName] = useState("");
  const [subject, setSubject] = useState(
    initialRecipientMode === "bulk" ? "Application enquiry — {{myName}}" : ""
  );
  const [templateBody, setTemplateBody] = useState(
    initialRecipientMode === "bulk" ? BULK_TEMPLATE_BODY : ""
  );
  const [includeResume, setIncludeResume] = useState(true);
  const [delayBetweenEmails, setDelayBetweenEmails] = useState(300);
  const [followUpEnabled, setFollowUpEnabled] = useState(false);
  const [followUpDays, setFollowUpDays] = useState(7);
  const [followUpTemplate, setFollowUpTemplate] = useState("");

  const [contacts, setContacts] = useState<Contact[]>([]);
  // Recipient source: hand-picked saved contacts for one company (classic
  // flow), or a pasted bulk email list matched to many companies at once.
  const [recipientMode, setRecipientMode] = useState<"contacts" | "bulk">(initialRecipientMode);
  const [bulkText, setBulkText] = useState("");
  const isBulk = recipientMode === "bulk";
  const bulkParsed = useMemo(() => parseBulkRecipients(bulkText), [bulkText]);
  const bulkFirst = bulkParsed.recipients[0] ?? null;
  const bulkFirstCompany = bulkFirst ? bulkRecipientCompany(bulkFirst) : "";
  const bulkEta = formatBulkDuration(bulkParsed.recipients.length * delayBetweenEmails);
  const [selectedCompanyId, setSelectedCompanyId] = useState("");
  const [selectedContactIds, setSelectedContactIds] = useState<Set<string>>(new Set(preselectedContactIds));
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [primarySavingId, setPrimarySavingId] = useState("");
  const [generating, setGenerating] = useState(false);
  const [generationNote, setGenerationNote] = useState("");
  const [recipientPersonaOverride, setRecipientPersonaOverride] = useState("");
  const [templateReveal, setTemplateReveal] = useState({ key: 0, active: false });
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailAddress, setGmailAddress] = useState("");
  const [user, setUser] = useState<AppUser | null>(null);
  const [resume, setResume] = useState<ResumeRecord | null>(null);
  const [leadIntel, setLeadIntel] = useState<LeadIntel | null>(null);
  const [error, setError] = useState("");
  const [showVariables, setShowVariables] = useState(true);
  const [fullScreenField, setFullScreenField] = useState<null | "body" | "followUp">(null);

  const subjectRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const autoKey = useRef("");
  const autoValues = useRef({ subject: "", body: "" });
  const subjectStream = useWordStream(subject, {
    enabled: templateReveal.active,
    resetKey: templateReveal.key,
    msPerWord: 16,
    minMsPerWord: 8,
    maxDurationMs: 900
  });
  const templateBodyStream = useWordStream(templateBody, {
    enabled: templateReveal.active,
    resetKey: templateReveal.key,
    msPerWord: 8,
    minMsPerWord: 4,
    maxDurationMs: 2400,
    onComplete: () => setTemplateReveal((current) => ({ ...current, active: false }))
  });

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const [contactsResult, emailResult, meResult, resumeResult] = await Promise.allSettled([
        getContacts(),
        getEmailAccount(),
        request<{ user: AppUser }>("/auth/me"),
        request<{ resume: ResumeRecord | null }>("/research/resume")
      ]);
      if (cancelled) return;
      if (contactsResult.status === "fulfilled") setContacts(contactsResult.value.contacts);
      if (emailResult.status === "fulfilled") {
        setGmailConnected(emailResult.value.connected);
        setGmailAddress(emailResult.value.account?.email ?? "");
      }
      if (meResult.status === "fulfilled") setUser(meResult.value.user);
      if (resumeResult.status === "fulfilled") setResume(resumeResult.value.resume);
      setLoading(false);
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  // One campaign targets one company. Group the saved contacts by company so
  // the builder can never mix companies into a single send.
  const companies = useMemo(() => {
    const map = new Map<string, { id: string; name: string; website: string | null; contacts: Contact[] }>();
    for (const contact of contacts) {
      const lead = contact.companyLead;
      if (!lead) continue;
      const entry = map.get(lead.id) ?? {
        id: lead.id,
        name: lead.name,
        website: lead.website ?? null,
        contacts: []
      };
      entry.contacts.push(contact);
      map.set(lead.id, entry);
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [contacts]);

  const selectedCompany = companies.find((company) => company.id === selectedCompanyId) ?? null;

  useEffect(() => {
    if (selectedCompanyId || companies.length === 0) return;
    const preselected = contacts.find(
      (contact) => selectedContactIds.has(contact.id) && contact.companyLeadId
    );
    setSelectedCompanyId(preselected?.companyLeadId ?? companies[0]!.id);
  }, [companies, contacts, selectedCompanyId, selectedContactIds]);

  const companyContacts = useMemo(
    () => selectedCompany?.contacts ?? [],
    [selectedCompany]
  );

  const selectedContacts = useMemo(
    () => contacts.filter(
      (contact) =>
        selectedContactIds.has(contact.id) &&
        Boolean(selectedCompanyId) &&
        contact.companyLeadId === selectedCompanyId
    ),
    [contacts, selectedContactIds, selectedCompanyId]
  );
  const primary = selectedContacts[0] ?? null;
  const templatePersona = primary
    ? personaInfoFor(primary.position ?? null, recipientPersonaOverride, null)
    : null;
  const companyName = selectedCompany?.name ?? "";
  const companyWebsite = selectedCompany?.website ?? null;

  function chooseCompany(companyId: string) {
    setSelectedCompanyId(companyId);
    setSelectedContactIds((current) => {
      const next = new Set<string>();
      for (const contact of contacts) {
        if (contact.companyLeadId === companyId && current.has(contact.id)) next.add(contact.id);
      }
      return next;
    });
    setGenerationNote("");
  }

  useEffect(() => {
    let cancelled = false;
    const leadId = primary?.companyLeadId;
    if (!leadId) {
      setLeadIntel(null);
      return;
    }
    setLeadIntel(null);
    request<{ lead: LeadIntel }>(`/research/leads/${encodeURIComponent(leadId)}`)
      .then((result) => {
        if (!cancelled) setLeadIntel(result.lead);
      })
      .catch(() => {
        if (!cancelled) setLeadIntel(null);
      });
    return () => {
      cancelled = true;
    };
  }, [primary?.companyLeadId]);

  function toggleContact(contactId: string) {
    setSelectedContactIds((current) => {
      const next = new Set(current);
      if (next.has(contactId)) next.delete(contactId);
      else next.add(contactId);
      return next;
    });
  }

  function switchRecipientMode(mode: "contacts" | "bulk") {
    setRecipientMode(mode);
    setError("");
    if (mode === "bulk") {
      // Start from a professional HR template, but never overwrite writing.
      setSubject((current) => (current.trim() ? current : "Application enquiry — {{myName}}"));
      setTemplateBody((current) => (current.trim() ? current : BULK_TEMPLATE_BODY));
    }
  }

  const profile = resume?.profile ?? null;
  const myName = user?.name?.trim() || profile?.fullName?.trim() || "";
  const firstName = primary?.firstName?.trim() || primary?.fullName?.trim().split(/\s+/)[0] || "";
  const industry = leadIntel?.industry || "";
  const description = leadIntel?.description || "";
  const location = leadIntel?.location || "";
  const role = primary?.position?.trim() || "";
  const skills = profile?.skills?.slice(0, 4).join(", ") || "";
  const years = profile?.yearsExperience ?? null;

  // Auto-compose subject + body from the company, the selected employee, and
  // the signed-in user. Re-runs only while the user has not edited by hand.
  useEffect(() => {
    if (!primary) return;
    const key = [
      primary.id,
      selectedCompanyId,
      user?.id ?? "",
      resume?.updatedAt ?? "",
      leadIntel?.description ?? "",
      leadIntel?.industry ?? "",
      gmailAddress
    ].join("|");
    if (autoKey.current === key) return;

    const company = companyName || "your team";
    const person = firstName || "";
    // Turn the researched description into one plain sentence. Descriptions
    // arrive in several shapes ("A cloud-based platform…", "Builds AI-powered
    // software…"), so adapt the grammar instead of pasting a fragment.
    const descriptionText = description.replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
    const descriptionSentence = (() => {
      if (!descriptionText) return "";
      const lower = descriptionText.charAt(0).toLowerCase() + descriptionText.slice(1);
      if (/^(a|an|the)\s/i.test(descriptionText)) return `It's ${lower}.`;
      if (/^(builds|provides|helps|creates|offers|designs|develops|makes|delivers|enables|powers|operates|runs|connects|automates|speciali[sz]es)\b/i.test(descriptionText)) {
        return `${company} ${lower}.`;
      }
      return `${company}: ${descriptionText}.`;
    })();
    const proof = profile?.achievements?.[0]?.replace(/\s+/g, " ").trim().replace(/[.]+$/, "") ?? "";
    const proofLead = proof && !/^[A-Z]{2,}/.test(proof.split(" ")[0] ?? "")
      ? proof.charAt(0).toLowerCase() + proof.slice(1)
      : proof;
    const proofClause = proof
      ? `A recent example: ${proofLead}.`
      : years
        ? `I've spent ${years}+ years building products${skills ? ` with ${skills}` : ""}, mostly taking features from first sketch through production.`
        : skills
          ? `I work mostly with ${skills}, and I like taking a feature from first sketch through production.`
          : "I like taking a feature from first sketch through production and staying close to how it performs for users.";
    const askClause = "Would you be open to a short conversation about where the team is heading, or could you point me to the right person?";

    const nextSubject = person ? `${person}, a note on ${company}` : `A note on engineering at ${company}`;
    const nextBody = [
      `Hi {{firstName}},`,
      "",
      `I'm ${myName || "{{myName}}"}, writing about engineering work at ${company}.${descriptionSentence ? ` ${descriptionSentence}` : ""}`,
      "",
      proofClause,
      "",
      `${askClause} I've attached my resume in case it's useful.`,
      "",
      "Best regards,",
      myName || "{{myName}}"
    ].join("\n");

    const previous = autoValues.current;
    setSubject((current) => (!current.trim() || current === previous.subject ? nextSubject : current));
    setTemplateBody((current) => (!current.trim() || current === previous.body ? nextBody : current));
    if (!name.trim() && company) {
      setName((current) => current.trim() ? current : `${company}${primary.position ? ` · ${primary.position}` : ""} outreach`);
    }
    autoKey.current = key;
    autoValues.current = { subject: nextSubject, body: nextBody };
  }, [primary, user?.id, resume?.updatedAt, leadIntel, gmailAddress, companyName, firstName, role, industry, description, skills, years, myName, name]);

  // Live preview follows the first recipient: the picked person in contacts
  // mode, or the first parsed address (with its derived company) in bulk mode.
  const bulkPreviewPerson: Contact | null = isBulk && bulkFirst ? ({
    id: "bulk-preview",
    fullName: bulkFirst.name || (bulkFirstCompany ? `${bulkFirstCompany} HR Team` : bulkFirst.email),
    firstName: bulkFirst.name?.trim().split(/\s+/)[0] || "HR Team",
    lastName: "",
    email: bulkFirst.email,
    emails: [bulkFirst.email],
    position: "HR Team",
    companyLeadId: null
  } as unknown as Contact) : null;
  const previewPerson: Contact | null = bulkPreviewPerson ?? primary;
  const previewCompanyName = isBulk ? bulkFirstCompany : companyName;
  const previewCompanyWebsite = isBulk && bulkFirst
    ? `https://${bulkFirst.email.split("@")[1] ?? ""}`
    : companyWebsite;

  const previewValues: Record<string, string> = {
    firstName: isBulk ? (bulkFirst?.name?.trim().split(/\s+/)[0] ?? "HR Team") : firstName,
    lastName: isBulk ? "" : primary?.lastName ?? "",
    fullName: isBulk ? (previewPerson?.fullName ?? "") : primary?.fullName ?? "",
    position: isBulk ? "HR Team" : role,
    email: isBulk ? (bulkFirst?.email ?? "") : primary?.email ?? "",
    companyName: isBulk ? (bulkFirstCompany || "the company") : companyName || "the company",
    companyWebsite: isBulk
      ? (bulkFirst?.email.split("@")[1] ?? "")
      : hostOf(companyWebsite),
    companyIndustry: isBulk ? "" : industry,
    companyLocation: isBulk ? "" : location,
    companyDescription: isBulk ? "" : description,
    myName: myName || "Your name",
    myHeadline: profile?.headline ?? "",
    mySkills: skills,
    myExperience: years !== null ? String(years) : ""
  };

  function resolve(template: string) {
    return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) => {
      const value = previewValues[key];
      return value && value.trim() ? value : `{{${key}}}`;
    });
  }

  function insertVariable(token: string, target: "subject" | "body") {
    const element = target === "subject" ? subjectRef.current : bodyRef.current;
    const value = target === "subject" ? subject : templateBody;
    const setter = target === "subject" ? setSubject : setTemplateBody;
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? value.length;
    const next = `${value.slice(0, start)}${token}${value.slice(end)}`;
    setter(next);
    window.requestAnimationFrame(() => {
      element?.focus();
      const cursor = start + token.length;
      element?.setSelectionRange(cursor, cursor);
    });
  }

  async function generateWithAi() {
    setError("");
    setGenerationNote("");
    if (isBulk) {
      setError("AI writing is tailored to one company at a time. In bulk mode, the {{companyName}} template personalizes itself for every company instead.");
      return;
    }
    if (!selectedCompanyId) {
      setError("Choose the company for this campaign first.");
      return;
    }
    if (!primary) {
      setError("Select at least one person at this company so we know who the email is for.");
      return;
    }

    setGenerating(true);
    setTemplateReveal((current) => ({ ...current, active: false }));
    try {
      const result = await generateCampaignTemplate({
        leadId: selectedCompanyId,
        contactId: primary.id,
        ...(recipientPersonaOverride ? { recipientType: recipientPersonaOverride } : {})
      });
      setSubject(result.draft.subject);
      setTemplateBody(result.draft.body);
      setTemplateReveal((current) => ({ key: current.key + 1, active: true }));
      if (result.draft.followUpBody?.trim()) {
        setFollowUpTemplate(result.draft.followUpBody);
        setFollowUpEnabled(true);
      }
      autoKey.current = "";
      setGenerationNote(
        `Written for ${result.companyName}, with ${primary.fullName.split(/\s+/)[0]}'s greeting and name turned into variables. Every selected person gets their own copy, and you can edit each one after creating the campaign.`
      );
      toast.success("Campaign email written and aligned to the company.");
    } catch (generateError) {
      const message = generateError instanceof Error ? generateError.message : "Could not write the campaign email.";
      setError(message);
      toast.error(message);
    } finally {
      setGenerating(false);
    }
  }

  async function changeSendingEmail(contact: Contact, email: string) {
    if (email === contact.email || primarySavingId) return;
    setPrimarySavingId(contact.id);
    try {
      const { contact: updated } = await setPrimaryEmail(contact.id, email);
      setContacts((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item));
      toast.success(`Sending to ${contact.fullName} now uses ${email}.`);
    } catch (changeError) {
      const message = changeError instanceof Error ? changeError.message : "Could not change the sending email.";
      setError(message);
      toast.error(message);
    } finally {
      setPrimarySavingId("");
    }
  }

  async function handleCreate() {
    setError("");
    if (isBulk) {
      if (bulkParsed.recipients.length === 0) {
        return setError(bulkText.trim()
          ? "No valid email addresses found in that list. Paste one email per line, for example hr@company.com."
          : "Paste at least one email address to send to.");
      }
      if (bulkParsed.recipients.length > 200) {
        return setError("Bulk campaigns take up to 200 recipients at a time. Split your list into smaller campaigns.");
      }
    } else {
      if (!selectedCompanyId) return setError("Choose the company this campaign is for.");
      if (selectedContacts.length === 0) return setError("Select at least one person at this company to email.");
      const missingEmail = selectedContacts.find((contact) => !contact.email);
      if (missingEmail) {
        return setError(`${missingEmail.fullName} has no email yet. Find an email for them, or remove them from this campaign.`);
      }
    }
    if (!name.trim()) return setError("Give this campaign a name so you can find it later.");
    if (!subject.trim()) return setError("Add an email subject.");
    if (!templateBody.trim()) return setError("Write the email body.");
    if (!gmailConnected) return setError("Connect Gmail before creating the campaign.");

    setCreating(true);
    try {
      const result = await createCampaign({
        name: name.trim(),
        subject: subject.trim(),
        templateBody,
        includeResume,
        delayBetweenEmails,
        followUpEnabled,
        followUpDays,
        followUpTemplate: followUpEnabled ? followUpTemplate : undefined,
        contactIds: isBulk ? [] : selectedContacts.map((contact) => contact.id),
        ...(isBulk ? { bulkRecipients: bulkParsed.recipients } : {})
      });
      toast.success("Campaign created.");
      navigate(`/campaigns/${result.campaign.id}`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not create the campaign.");
      toast.error(createError instanceof Error ? createError.message : "Could not create the campaign.");
    } finally {
      setCreating(false);
    }
  }

  if (loading) {
    return (
      <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
        <div className="mx-auto grid max-w-3xl gap-4 px-4 py-10 sm:px-6">
          <WritingSheet
            title="Setting up your campaign builder"
            subtitle="Loading your contacts, Gmail connection and resume."
            lines={["Reading your saved contacts…", "Checking your Gmail connection…", "Loading your resume and profile…"]}
            scribbleLines={7}
          />
        </div>
      </main>
    );
  }

  const checklist = [
    { label: "Campaign name", done: Boolean(name.trim()) },
    { label: "Recipients ready", done: isBulk ? bulkParsed.recipients.length > 0 : selectedContacts.length > 0 },
    { label: "Subject line", done: Boolean(subject.trim()) },
    { label: "Email body", done: Boolean(templateBody.trim()) },
    { label: "Gmail connected", done: gmailConnected }
  ];
  const readyCount = checklist.filter((item) => item.done).length;

  return (
    <main className="workspace-ui app-aurora min-h-screen pb-24 text-neutral-900 sm:pb-0">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Campaign builder</p>
            <h1 className="page-title mt-1">Create a campaign</h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-[#163a2a]">
              Pick one company, choose the people to contact, then let ApplyEmail write a company-aligned email from your resume. Every recipient gets an editable copy before anything sends. Or switch to <strong className="font-semibold text-neutral-800">Bulk email list</strong> and paste HR addresses from many companies at once — each email is personalized with its own company and sent individually from your Gmail.
            </p>
          </div>
          <button type="button" onClick={() => navigate("/campaigns")} className="btn-secondary btn-sm max-sm:w-full max-sm:justify-center">
            <Glyph icon={ArrowLeft} size={14} /> Back to campaigns
          </button>
        </div>

        {!loading && !gmailConnected && (
          <div className="alert alert-warning mt-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-semibold">Gmail is not connected</p>
              <p className="mt-0.5 text-xs">Connect your own Gmail to send and schedule follow-ups.</p>
            </div>
            <GmailConnectButton />
          </div>
        )}
        {error && <div className="alert alert-error mt-5" role="alert">{error}</div>}

        <div className="mt-6 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="grid gap-5">
            <section className="card-dark p-5" data-reveal>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="eyebrow">01 · Setup</p>
                  <h2 className="mt-1 text-xl font-semibold tracking-[-0.02em] text-neutral-900">Name &amp; recipients</h2>
                </div>
                <span className="pill pill-sage">
                  {isBulk
                    ? `${bulkParsed.recipients.length} recipient${bulkParsed.recipients.length === 1 ? "" : "s"}`
                    : `${selectedContacts.length} selected`}
                </span>
              </div>

              <label className="mt-4 grid gap-1.5 text-[11px] font-medium text-neutral-600">
                Campaign name
                <input
                  className="field-input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={`${companyName || "Company"} outreach`}
                  maxLength={160}
                />
              </label>

              <div className="mt-4 grid gap-2">
                <span className="text-[11px] font-medium text-neutral-600">Who is this campaign for?</span>
                <div className="inline-flex w-fit max-w-full flex-wrap gap-1 rounded-2xl border border-neutral-200 bg-[#fcf9f4] p-1" role="tablist" aria-label="Recipient source">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!isBulk}
                    onClick={() => switchRecipientMode("contacts")}
                    className={`inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${!isBulk ? "bg-[#26a16e] text-white shadow-sm" : "text-neutral-600 hover:bg-white"}`}
                  >
                    <Glyph icon={Users} size={13} /> Saved contacts
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isBulk}
                    onClick={() => switchRecipientMode("bulk")}
                    className={`inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${isBulk ? "bg-[#26a16e] text-white shadow-sm" : "text-neutral-600 hover:bg-white"}`}
                  >
                    <Glyph icon={ListPlus} size={13} /> Bulk email list
                    <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide ${isBulk ? "bg-white/20 text-white" : "bg-[#fcd571] text-[#7e5e16]"}`}>New</span>
                  </button>
                </div>
                <p className="text-[11px] leading-5 text-neutral-500">
                  {isBulk
                    ? "Paste HR or careers addresses from any number of companies. We dedupe the list, match each address to its company, and send one personal email at a time."
                    : "Hand-picked people at one saved company, with AI writing tailored to that company."}
                </p>
              </div>

              {!isBulk && (<>
              <div className="mt-4 grid gap-2">
                <label htmlFor="campaign-company" className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                  Company
                </label>
                {companies.length === 0 ? (
                  <div className="empty-state p-4 text-center text-xs text-neutral-500">
                    No companies with contacts yet. <a className="font-semibold underline" href="/companies">Find a company</a> first.
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-3">
                      <BrandSelect
                        id="campaign-company"
                        className="field-input max-w-sm"
                        value={selectedCompanyId}
                        onChange={chooseCompany}
                        placeholder="Choose a company"
                        options={companies.map((company) => ({
                          value: company.id,
                          label: `${company.name} · ${company.contacts.length} ${company.contacts.length === 1 ? "person" : "people"}`
                        }))}
                        menuMinWidth={288}
                      />
                      {selectedCompany && (
                        <span className="inline-flex min-w-0 items-center gap-2 rounded-xl border border-neutral-200 bg-[#fcf9f4] px-3 py-2">
                          <CompanyLogo name={selectedCompany.name} website={selectedCompany.website} size="xs" />
                          <span className="min-w-0">
                            <span className="block truncate text-xs font-semibold text-neutral-800">{selectedCompany.name}</span>
                            <span className="block truncate text-[10px] text-neutral-500">
                              {selectedCompany.contacts.length} saved {selectedCompany.contacts.length === 1 ? "person" : "people"}
                            </span>
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] leading-5 text-neutral-500">
                      One campaign targets one company, so every email can be written around that company instead of a generic template.
                    </p>
                  </>
                )}
              </div>

              <div className="mt-4 flex items-center justify-between gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">People to email</p>
                <div className="flex items-center gap-3">
                  {companyContacts.some((contact) => !contact.email) && (
                    <span className="hidden text-[10px] text-neutral-400 sm:inline">People without an email can be selected after you find one</span>
                  )}
                  {companyContacts.some((contact) => contact.email) && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedContactIds(
                          new Set(companyContacts.filter((contact) => contact.email).map((contact) => contact.id))
                        )
                      }
                      className="text-[11px] font-medium text-[#218a5f] hover:underline"
                    >
                      Select everyone with an email
                    </button>
                  )}
                </div>
              </div>

              {companyContacts.length === 0 ? (
                <div className="empty-state mt-3 p-6 text-center text-xs text-neutral-500">
                  No people saved for this company yet. <a className="font-semibold underline" href="/companies">Find people first</a>.
                </div>
              ) : (
                <ul className="mt-2 grid max-h-72 grid-cols-1 gap-2 overflow-y-auto pr-1">
                  {companyContacts.map((contact) => {
                    const checked = selectedContactIds.has(contact.id);
                    const hasEmail = Boolean(contact.email);
                    const contactEmails = emailsOf(contact);
                    return (
                      <li
                        key={contact.id}
                        className={`flex items-center gap-2 rounded-xl border p-2 transition ${
                          !hasEmail
                            ? "cursor-not-allowed border-neutral-200 bg-neutral-50/70 opacity-70"
                            : checked
                              ? "border-[#7bdead] bg-[#f3f7ef]"
                              : "border-neutral-200 bg-white hover:border-neutral-300"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleContact(contact.id)}
                          aria-pressed={checked}
                          disabled={!hasEmail}
                          title={hasEmail ? undefined : "No email on file — find one from the company page before adding this person."}
                          className="flex min-w-0 flex-1 items-center gap-3 p-1 text-left"
                        >
                          <span className={`grid size-5 shrink-0 place-items-center rounded-md border ${checked ? "border-[#26a16e] bg-[#26a16e] text-white" : "border-neutral-300 bg-white"}`}>
                            {checked && <Glyph icon={Check} size={12} />}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium text-neutral-900">{contact.fullName}</span>
                            <span className="block truncate text-[11px] text-neutral-500">
                              {contact.position || "Team member"}
                            </span>
                          </span>
                        </button>
                        {contactEmails.length > 1 ? (
                          <BrandSelect
                            value={contact.email ?? ""}
                            disabled={primarySavingId === contact.id}
                            onChange={(next) => void changeSendingEmail(contact, next)}
                            aria-label={`Sending email for ${contact.fullName}`}
                            className="max-w-40 shrink-0 rounded-lg border border-[#b1eecd] bg-white px-2 py-1 text-[10px] font-medium text-[#1d7552] outline-none focus:border-[#26a665] disabled:opacity-50"
                            options={contactEmails.map((email) => ({ value: email, label: email }))}
                            menuMinWidth={248}
                            menuAlign="right"
                          />
                        ) : hasEmail ? (
                          <span className="hidden max-w-[160px] shrink-0 truncate text-[10px] font-medium text-neutral-500 sm:block">{contact.email}</span>
                        ) : (
                          <span className="shrink-0 rounded-full bg-[#fceecd] px-2 py-0.5 text-[10px] font-semibold text-[#7e6119]">No email</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {companyContacts.length > 0 && !companyContacts.some((contact) => contact.email) && (
                <div className="mt-3 rounded-xl border border-[#fcd571] bg-[#fefaee] px-3 py-2.5 text-[11px] leading-5 text-[#7e5e16]">
                  None of these people have a work email yet. Open the company to find emails first, then come back to build the campaign.
                  <button
                    type="button"
                    onClick={() => navigate(`/companies?lead=${encodeURIComponent(selectedCompanyId)}`)}
                    className="ml-1 inline-flex min-h-10 items-center font-semibold underline underline-offset-2"
                  >
                    Find emails
                  </button>
                </div>
              )}
              </>
              )}

              {isBulk && (
                <div className="mt-4 grid gap-3">
                  <label htmlFor="bulk-email-list" className="text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                    Email addresses — one per line
                  </label>
                  <textarea
                    id="bulk-email-list"
                    value={bulkText}
                    onChange={(event) => setBulkText(event.target.value)}
                    rows={9}
                    spellCheck={false}
                    placeholder={"hr@alarayan.com\nrecruitment@acme.com\nSara Khan <sara@acme.com>\ncareers@acme.com, Acme Ltd"}
                    className="w-full resize-y rounded-xl border border-neutral-200 bg-white p-3.5 font-mono text-xs leading-5 text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15"
                  />
                  <p className="text-[11px] leading-5 text-neutral-500">
                    Numbered lists (1- hr@…), “Name &lt;email&gt;” and “email, Company” all work. Duplicates are
                    removed automatically and each company is picked up from its domain — use{" "}
                    <span className="font-mono font-semibold text-neutral-700">{"{{companyName}}"}</span> in your
                    message and it fills in per recipient.
                  </p>

                  {bulkText.trim() && (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="pill pill-sage">
                        {bulkParsed.recipients.length} recipient{bulkParsed.recipients.length === 1 ? "" : "s"}
                      </span>
                      {bulkParsed.duplicateCount > 0 && (
                        <span className="rounded-full bg-[#e3f6ea] px-2.5 py-1 text-[10px] font-semibold text-[#218a5f]">
                          {bulkParsed.duplicateCount} duplicate{bulkParsed.duplicateCount === 1 ? "" : "s"} removed
                        </span>
                      )}
                      {bulkParsed.invalidLines.length > 0 && (
                        <span className="rounded-full bg-[#fceecd] px-2.5 py-1 text-[10px] font-semibold text-[#7e5e16]">
                          {bulkParsed.invalidLines.length} line{bulkParsed.invalidLines.length === 1 ? "" : "s"} skipped
                        </span>
                      )}
                      {bulkParsed.recipients.length > 200 && (
                        <span className="rounded-full bg-[#fdecea] px-2.5 py-1 text-[10px] font-semibold text-[#b81911]">
                          Maximum 200 per campaign — split your list
                        </span>
                      )}
                    </div>
                  )}

                  {bulkParsed.invalidLines.length > 0 && (
                    <p className="break-words text-[11px] leading-5 text-[#7e5e16]">
                      Skipped (no valid email): {bulkParsed.invalidLines.slice(0, 3).join(" · ")}
                      {bulkParsed.invalidLines.length > 3 ? " …" : ""}
                    </p>
                  )}

                  {bulkParsed.recipients.length > 0 && (
                    <ul className="grid max-h-56 gap-1.5 overflow-y-auto pr-1">
                      {bulkParsed.recipients.slice(0, 12).map((recipient) => {
                        const company = bulkRecipientCompany(recipient);
                        return (
                          <li key={recipient.email} className="flex items-center gap-2.5 rounded-xl border border-neutral-200 bg-white px-2.5 py-1.5">
                            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#dff5e9] text-[10px] font-bold text-[#218a5f]">
                              {initialsOf(company || recipient.name || recipient.email)}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-xs font-medium text-neutral-900">
                                {recipient.name || recipient.email}
                              </span>
                              <span className="block truncate text-[10px] text-neutral-500">
                                {recipient.name ? recipient.email : company || "No company from this domain"}
                              </span>
                            </span>
                            {company && (
                              <span className="shrink-0 rounded-full bg-[#fcf9f4] px-2 py-0.5 text-[10px] font-semibold text-[#218a5f] ring-1 ring-[#cdedda]">
                                {company}
                              </span>
                            )}
                          </li>
                        );
                      })}
                      {bulkParsed.recipients.length > 12 && (
                        <li className="px-1 text-[11px] text-neutral-400">
                          + {bulkParsed.recipients.length - 12} more recipient{bulkParsed.recipients.length - 12 === 1 ? "" : "s"}
                        </li>
                      )}
                    </ul>
                  )}

                  <div className="rounded-xl border border-[#fcd571] bg-[#fefaee] px-3 py-2.5 text-[11px] leading-5 text-[#7e5e16]">
                    <span className="font-semibold">Professional sending:</span> each recipient gets their own
                    individual email from your Gmail — never a CC/BCC blast. Keep the delay at 120 seconds or
                    more in Delivery below so Gmail doesn't flag your account.
                    {bulkParsed.recipients.length > 0 && (
                      <> Your list of {bulkParsed.recipients.length} at {delayBetweenEmails}s per email takes about {bulkEta}.</>
                    )}
                  </div>
                </div>
              )}
            </section>

            <section className="card-dark p-5" data-reveal>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="eyebrow">02 · Message</p>
                  <h2 className="mt-1 text-xl font-semibold tracking-[-0.02em] text-neutral-900">Subject &amp; body</h2>
                  <p className="mt-1 text-xs leading-5 text-neutral-500">
                    {isBulk
                      ? `One template for ${bulkParsed.recipients.length > 0 ? `${bulkParsed.recipients.length} companies` : "many companies"} — {{companyName}} fills in each company name per recipient, from ${myName || "your profile"}.`
                      : <>Written for {primary ? `${primary.fullName}${companyName ? ` at ${companyName}` : ""}` : "your first selected person"}, from {myName || "your profile"}.</>}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void generateWithAi()}
                    disabled={generating || !primary || !selectedCompanyId || isBulk}
                    title={isBulk ? "AI writing is tailored to one company at a time — in bulk mode, {{companyName}} personalizes the template for each company." : undefined}
                    className="btn-primary btn-xs disabled:opacity-50"
                  >
                    <Glyph icon={Sparkles} size={13} />
                    {isBulk ? "Per-company writing" : generating ? "Writing for the company…" : "Write the best email"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowVariables((value) => !value)}
                    className="btn-ghost btn-xs"
                  >
                    <Glyph icon={ChevronDown} size={13} /> Variables
                  </button>
                </div>
              </div>

              {!isBulk && primary && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#d9ebe0] bg-[#f7fbf8] px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#4d7a64]">Writing for</p>
                    <p className="mt-0.5 text-[12px] font-semibold text-neutral-900">
                      {templatePersona?.label}
                      <span className="ml-2 text-[11px] font-normal text-neutral-500">
                        {recipientPersonaOverride
                          ? "you chose this"
                          : templatePersona?.source === "generic"
                            ? "balanced email"
                            : "auto-detected from their title"}
                      </span>
                    </p>
                  </div>
                  <label className="inline-flex shrink-0 items-center gap-1.5 text-[11px] text-neutral-500">
                    <span className="hidden sm:inline">Adjust role</span>
                    <select
                      aria-label="Recipient type the email is written for"
                      value={recipientPersonaOverride}
                      disabled={generating}
                      onChange={(event) => setRecipientPersonaOverride(event.target.value)}
                      className="rounded-lg border border-neutral-200 bg-white px-2 py-1.5 text-[11px] font-medium text-neutral-800 outline-none transition focus:border-[#26a665] focus:ring-2 focus:ring-[#26a665]/20 disabled:opacity-50"
                    >
                      <option value="">Auto — {templatePersona?.label}</option>
                      {RECIPIENT_PERSONA_OPTIONS.map((option) => (
                        <option key={option.id} value={option.id}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              {generating && (
                <div className="mt-3">
                  <WritingSheet
                    title="Writing your campaign email"
                    subtitle={`For ${primary ? `${primary.fullName}${companyName ? ` at ${companyName}` : ""}` : "your first recipient"} · ${templatePersona?.label ?? "general contact"}`}
                    lines={[
                      "Reading the company and your resume…",
                      `Tailoring the angle for ${primary?.fullName.split(/\s+/)[0] ?? "the recipient"} (${templatePersona?.label ?? "general contact"})…`,
                      "Drafting the message and follow-up…",
                      "Turning their name into reusable variables…"
                    ]}
                    steps={[
                      "Reading the company and resume",
                      "Matching the recipient's role",
                      "Writing the message",
                      "Adding the follow-up"
                    ]}
                    scribbleLines={7}
                  />
                </div>
              )}

              {templateReveal.active && !generating && (
                <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] font-medium text-[#1d7552]" role="status" aria-live="polite">
                  <span className="size-1.5 animate-pulse rounded-full bg-[#26a16e]" aria-hidden="true" />
                  Writing your campaign email word by word…
                </p>
              )}

              {generationNote && (
                <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#b1eecd] bg-[#f3f7ef] px-3 py-2 text-[11px] leading-5 text-[#197740]">
                  <Glyph icon={Sparkles} size={13} className="mt-0.5 shrink-0" />
                  <span>{generationNote}</span>
                </div>
              )}

              {showVariables && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {templateVariables.map((token) => (
                    <button
                      key={token}
                      type="button"
                      onClick={() => insertVariable(token, "body")}
                      className="inline-flex min-h-10 items-center rounded-md border border-neutral-200 bg-white px-2.5 py-1 font-mono text-[10px] text-neutral-600 transition hover:border-[#7bdead] hover:bg-[#f3f7ef]"
                    >
                      {token}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => insertVariable("{{firstName}}", "subject")}
                    className="inline-flex min-h-10 items-center rounded-md border border-neutral-200 bg-white px-2.5 py-1 font-mono text-[10px] text-neutral-600 transition hover:border-[#7bdead] hover:bg-[#f3f7ef]"
                  >
                    + subject
                  </button>
                </div>
              )}

              <label className="mt-4 grid gap-1.5 text-[11px] font-medium text-neutral-600">
                Subject
                <input
                  ref={subjectRef}
                  className="field-input"
                  value={templateReveal.active ? subjectStream.displayed : subject}
                  onChange={(event) => setSubject(event.target.value)}
                  placeholder="Quick question about {{companyName}}"
                  maxLength={200}
                  disabled={generating || templateReveal.active}
                />
              </label>

              <div className="mt-3 grid gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-neutral-600">Body</span>
                  <button
                    type="button"
                    onClick={() => setFullScreenField("body")}
                    className="inline-flex min-h-10 items-center gap-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[10px] font-medium text-neutral-600 transition hover:border-[#26a665] hover:bg-[#f3f7ef] hover:text-[#218a5f]"
                  >
                    <Glyph icon={Expand} size={11} /> Full screen
                  </button>
                </div>
                <textarea
                  ref={bodyRef}
                  aria-label="Email body"
                  className="min-h-64 w-full resize-y rounded-xl border border-neutral-200 bg-white p-3.5 text-sm leading-6 text-neutral-800 outline-none transition [field-sizing:content] focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15"
                  value={templateReveal.active ? templateBodyStream.displayed : templateBody}
                  onChange={(event) => setTemplateBody(event.target.value)}
                  placeholder="Hi {{firstName}}, …"
                  maxLength={12000}
                  disabled={generating || templateReveal.active}
                  aria-busy={templateReveal.active}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[10px] text-neutral-400">
                <span>Variables are filled per recipient when the campaign sends.</span>
                <span className="tabular-nums">{templateBody.length}/12,000</span>
              </div>

              <div className="mt-4 grid gap-2 rounded-xl border border-neutral-200 bg-[#fcf9f4] p-3">
                <div className="flex items-center justify-between gap-3 text-xs font-medium text-neutral-700">
                  <span className="inline-flex items-center gap-2"><Glyph icon={Paperclip} size={13} /> Attach my resume</span>
                  <BrandCheckbox checked={includeResume} onChange={setIncludeResume} label="Attach my resume" />
                </div>
                <p className="text-[10px] leading-4 text-neutral-500">
                  {resume?.fileName ? `Will attach ${resume.fileName}.` : "Upload a resume in Research to attach the original file."}
                </p>
              </div>
            </section>

            <section className="card-dark p-5" data-reveal>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="eyebrow">03 · Delivery</p>
                  <h2 className="mt-1 text-xl font-semibold tracking-[-0.02em] text-neutral-900">Sending rhythm &amp; follow-up</h2>
                </div>
                <span className="flex items-center gap-2 text-xs font-medium text-neutral-700">
                  Follow-ups
                  <BrandSwitch checked={followUpEnabled} onChange={setFollowUpEnabled} label="Follow-ups" />
                </span>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-[11px] font-medium text-neutral-600">
                  Delay between emails (seconds)
                  <input
                    type="number"
                    className="field-input"
                    value={delayBetweenEmails}
                    onChange={(event) => setDelayBetweenEmails(Number(event.target.value))}
                    min={60}
                    max={3600}
                  />
                  <span className="text-[10px] font-normal text-neutral-400">
                    {isBulk && bulkParsed.recipients.length > 0
                      ? `${bulkParsed.recipients.length} emails at this delay takes about ${bulkEta}. 120s+ is safest for Gmail.`
                      : "300 seconds (5 minutes) avoids spam flags."}
                  </span>
                </label>
                {followUpEnabled && (
                  <label className="grid gap-1.5 text-[11px] font-medium text-neutral-600">
                    Follow-up after (days)
                    <input
                      type="number"
                      className="field-input"
                      value={followUpDays}
                      onChange={(event) => setFollowUpDays(Number(event.target.value))}
                      min={1}
                      max={30}
                    />
                  </label>
                )}
              </div>

              {followUpEnabled && (
                <div className="mt-3 grid gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="follow-up-template" className="text-[11px] font-medium text-neutral-600">Follow-up template</label>
                    <button
                      type="button"
                      onClick={() => setFullScreenField("followUp")}
                      className="inline-flex min-h-10 items-center gap-1 rounded-md border border-neutral-200 bg-white px-2.5 py-1 text-[10px] font-medium text-neutral-600 transition hover:border-[#26a665] hover:bg-[#f3f7ef] hover:text-[#218a5f]"
                    >
                      <Glyph icon={Expand} size={11} /> Full screen
                    </button>
                  </div>
                  <textarea
                    id="follow-up-template"
                    className="min-h-24 w-full rounded-xl border border-neutral-200 bg-white p-3 text-xs leading-5 outline-none focus:border-[#26a665] focus:ring-4 focus:ring-[#26a665]/15"
                    value={followUpTemplate}
                    onChange={(event) => setFollowUpTemplate(event.target.value)}
                    disabled={generating}
                    placeholder={"Hi {{firstName}},\n\nJust checking you saw my note — no rush at all. Is there anything else I can do on my end?\n\nBest,\n{{myName}}"}
                    maxLength={4000}
                  />
                </div>
              )}
            </section>
          </div>

          <aside className="grid gap-4 lg:sticky lg:top-6">
            <section className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm" data-reveal>
              <div className="flex items-center justify-between gap-2 border-b border-neutral-200 bg-[#fcf9f4] px-4 py-3">
                <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-neutral-500">Live preview</p>
                <span className="inline-flex items-center gap-1 rounded-full bg-[#d5f2e3] px-2 py-0.5 text-[10px] font-semibold text-[#218a5f]">
                  <Glyph icon={Sparkles} size={11} /> Auto-filled
                </span>
              </div>

              <div className="p-4">
                {previewPerson ? (
                  <div className="flex items-center gap-2.5 border-b border-neutral-100 pb-3">
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-[#dff5e9] text-[11px] font-bold text-[#218a5f]">{initialsOf(previewPerson.fullName)}</span>
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-neutral-900">{previewPerson.fullName}</p>
                      <p className="truncate text-[10px] text-neutral-500">{previewPerson.email || emailsOf(previewPerson).join(' · ') || "No email yet"}</p>
                    </div>
                  </div>
                ) : (
                  <p className="border-b border-neutral-100 pb-3 text-[11px] text-neutral-500">
                    {isBulk ? "Paste your email list to preview the first recipient." : "Select a person to preview the email."}
                  </p>
                )}

                <div className="mt-3 grid gap-1 text-[11px] text-neutral-500">
                  <p className="flex items-center gap-1 truncate"><GmailIcon className="size-3 shrink-0" /><span className="font-semibold text-neutral-700">From:</span> {gmailAddress || "your Gmail"}</p>
                  <p className="truncate"><span className="font-semibold text-neutral-700">To:</span> {previewPerson?.email || previewPerson?.fullName || "recipient"}</p>
                </div>

                <p className="mt-3 text-sm font-semibold leading-5 text-neutral-900">
                  {resolve(subject) || "Your subject line appears here"}
                </p>
                <div className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-neutral-100 bg-[#fffdfa] p-3 text-xs leading-5 text-neutral-700">
                  {resolve(templateBody) || "Your message appears here as you type."}
                </div>

                {previewPerson && previewCompanyName && (
                  <div className="mt-3 flex items-center gap-2 rounded-xl border border-neutral-200 bg-[#fcf9f4] p-2.5">
                    <CompanyLogo name={previewCompanyName} website={previewCompanyWebsite} size="xs" />
                    <div className="min-w-0">
                      <p className="truncate text-[11px] font-semibold text-neutral-800">{previewCompanyName}</p>
                      <p className="truncate text-[10px] text-neutral-500">{isBulk ? hostOf(previewCompanyWebsite) : [industry, location || hostOf(previewCompanyWebsite)].filter(Boolean).join(" · ") || "Company"}</p>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <section className="card-dark p-4" data-reveal>
              <div className="flex items-center justify-between">
                <p className="text-[10px] font-semibold uppercase tracking-[.14em] text-neutral-500">Ready to send</p>
                <span className="text-[11px] font-bold text-neutral-800">{readyCount}/{checklist.length}</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-neutral-200">
                <div className="h-full rounded-full bg-[#28a46e] transition-all" style={{ width: `${(readyCount / checklist.length) * 100}%` }} />
              </div>
              <ul className="mt-3 grid gap-1.5">
                {checklist.map((item) => (
                  <li key={item.label} className="flex items-center gap-2 text-[11px]">
                    <span className={`grid size-4 shrink-0 place-items-center rounded-full ${item.done ? "bg-[#26a16e] text-white" : "border border-neutral-300 bg-white text-transparent"}`}>
                      <Glyph icon={Check} size={10} />
                    </span>
                    <span className={item.done ? "text-neutral-700" : "text-neutral-400"}>{item.label}</span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => void handleCreate()}
                disabled={creating || !gmailConnected}
                className="btn-primary btn-md mt-4 w-full"
              >
                <Glyph icon={Send} size={14} />
                Create campaign
              </button>
              <p className="mt-2 text-center text-[10px] leading-4 text-neutral-500">
                You review and start sending from the campaign page.
              </p>
            </section>
          </aside>
        </div>
      </div>

      <PromptEditor
        open={fullScreenField === "body"}
        onClose={() => setFullScreenField(null)}
        onSave={(value) => {
          setTemplateBody(value);
          setFullScreenField(null);
        }}
        title="Write your campaign email"
        eyebrow="EMAIL BODY"
        subtitle="This is the message every recipient receives. Template variables are filled in per person when the campaign sends."
        value={templateBody}
        maxLength={12000}
        saveLabel="Use this email"
        placeholder="Hi {{firstName}}, …"
      />

      <PromptEditor
        open={fullScreenField === "followUp"}
        onClose={() => setFullScreenField(null)}
        onSave={(value) => {
          setFollowUpTemplate(value);
          setFullScreenField(null);
        }}
        title="Write your follow-up"
        eyebrow="FOLLOW-UP"
        subtitle="Sent automatically only if there is no reply. Keep it to 2–3 short sentences: a gentle check-in, then an offer to help or ask for an update."
        value={followUpTemplate}
        maxLength={4000}
        saveLabel="Use this follow-up"
        placeholder={"Hi {{firstName}},\n\nJust checking you saw my note — no rush at all. Is there anything else I can do on my end?\n\nBest,\n{{myName}}"}
      />
    </main>
  );
}
