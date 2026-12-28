import { useEffect, useRef, useState } from "react";
import { companyLogoCdnUrl } from "./CompanyLogo.js";
import { createPortal } from "react-dom";
import {
  Award,
  BookOpen,
  Briefcase,
  Building2,
  Clock,
  ExternalLink,
  FileText,
  FolderKanban,
  GraduationCap,
  HeartHandshake,
  Languages,
  MapPin,
  Phone,
  Users,
  X,
  type LucideIcon
} from "lucide-react";
import { Glyph } from "./Glyph.js";
import {
  FacebookIcon,
  GitHubIcon,
  GmailIcon,
  GlobeIcon,
  LinkedInIcon,
  XIcon
} from "./Icons.js";
import type { OutreachContact } from "../types/research.js";
import { apolloPeopleSearchUrl, contactOutCompanySearchUrl, contactOutPersonSearchUrl } from "../lib/external-search.js";

export type ContactOutCompanyDetails = {
  name?: string | null;
  url?: string | null;
  domain?: string | null;
  emailDomain?: string | null;
  overview?: string | null;
  type?: string | null;
  size?: number | null;
  country?: string | null;
  revenue?: number | null;
  foundedAt?: number | null;
  industry?: string | null;
  headquarter?: string | null;
  website?: string | null;
  logoUrl?: string | null;
  specialties?: string[];
  locations?: string[];
};

export type ContactOutExperience = {
  title?: string | null;
  company?: string | null;
  location?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  current?: boolean;
  description?: string | null;
  linkedinUrl?: string | null;
  domain?: string | null;
};

export type ContactOutEducation = {
  school?: string | null;
  degree?: string | null;
  field?: string | null;
  startYear?: string | null;
  endYear?: string | null;
};

export type ContactOutDetails = {
  fullName?: string | null;
  headline?: string | null;
  summary?: string | null;
  location?: string | null;
  country?: string | null;
  industry?: string | null;
  jobFunction?: string | null;
  seniority?: string | null;
  workStatus?: string | null;
  followers?: number | null;
  updatedAt?: string | null;
  photoUrl?: string | null;
  company?: ContactOutCompanyDetails | null;
  skills?: string[];
  languages?: { name?: string | null; proficiency?: string | null }[];
  certifications?: { name?: string | null; authority?: string | null; license?: string | null; startYear?: number | null; endYear?: number | null }[];
  projects?: { title?: string | null; description?: string | null; startYear?: number | null; endYear?: number | null }[];
  publications?: { title?: string | null; url?: string | null; description?: string | null; publisher?: string | null; authors?: string[]; year?: number | null }[];
  volunteering?: { role?: string | null; companyName?: string | null; companyUrl?: string | null; cause?: string | null; startYear?: number | null; endYear?: number | null }[];
  experience?: ContactOutExperience[];
  education?: ContactOutEducation[];
  emails?: string[];
  workEmails?: string[];
  personalEmails?: string[];
  phones?: string[];
  workEmailStatus?: Record<string, string>;
  contactAvailability?: { personalEmail?: boolean | null; workEmail?: boolean | null; phone?: boolean | null };
};

export type ContactOutProfile = {
  photoUrl?: string | null;
  location?: string | null;
  company?: string | null;
  websiteUrl?: string | null;
  githubUrl?: string | null;
  linkedinUrl?: string | null;
  twitterUrl?: string | null;
  facebookUrl?: string | null;
  confidence?: number | null;
  verified?: boolean | null;
  details?: ContactOutDetails | null;
};

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function sourceLabel(sourceProvider: string) {
  switch (sourceProvider) {
    case "contactout": return "ContactOut";
    case "apollo": return "Apollo";
    case "hunter": return "Hunter";
    case "wellfound": return "Wellfound";
    case "tavily": return "Web search";
    default: return sourceProvider ? sourceProvider.replace(/-/g, " ") : "Web search";
  }
}

function Avatar({ name, photoUrl }: { name: string; photoUrl?: string | null }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [photoUrl]);
  if (photoUrl && !failed) {
    return (
      <img
        src={photoUrl}
        alt=""
        className="size-20 rounded-2xl border border-neutral-200 object-cover shadow-sm"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span className="grid size-20 shrink-0 place-items-center rounded-2xl border border-[#b1eecd] bg-[#dff5e9] font-display text-2xl font-semibold text-[#218a5f]">
      {initials(name)}
    </span>
  );
}

function SocialLink({ href, label, children }: { href: string; label: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={label}
      aria-label={label}
      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 text-xs font-semibold text-neutral-700 shadow-sm transition hover:-translate-y-0.5 hover:border-neutral-300 hover:shadow"
    >
      {children}
    </a>
  );
}

function Chip({ children, tone = "neutral" }: { children: React.ReactNode; tone?: "neutral" | "sage" | "gold" }) {
  const tones = {
    neutral: "border-neutral-200 bg-white text-neutral-700",
    sage: "border-[#b1eecd] bg-[#dff5e9] text-[#218a5f]",
    gold: "border-[#f2d588] bg-[#fceecd] text-[#7e6119]"
  };
  return <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${tones[tone]}`}>{children}</span>;
}

function Section({ icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <section>
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
        <Glyph icon={icon} size={12} /> {title}
      </p>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function dateRange(start?: string | number | null, end?: string | number | null, current?: boolean) {
  const from = start ? String(start) : null;
  const to = current ? "Present" : end ? String(end) : null;
  if (from && to) return `${from} – ${to}`;
  return from ?? to ?? null;
}

/**
 * Full person card shown when a decision-maker is clicked. Surfaces every
 * scraped field (contact details, company, experience, education, skills,
 * languages, certifications, projects, publications, volunteering, socials and
 * provenance) and keeps brand icons in their original colors.
 */
export function PersonModal({
  contact,
  companyName,
  companyLocation,
  photoUrl,
  profile,
  evidenceUrl,
  reason,
  findingEmail,
  onClose,
  onFindEmail,
  onWrite,
  onSaveManualEmails,
  onSavePhone,
  onSelectEmail
}: {
  contact: OutreachContact;
  companyName: string;
  companyLocation: string | null;
  photoUrl?: string | null;
  profile: ContactOutProfile | null;
  evidenceUrl?: string | null;
  reason?: string | null;
  findingEmail: boolean;
  onClose: () => void;
  onFindEmail: () => void;
  onWrite: () => void;
  onSaveManualEmails?: (emails: string[]) => void;
  onSavePhone?: (phone: string) => Promise<boolean>;
  onSelectEmail?: (email: string) => void;
}) {
  const [manualEmail, setManualEmail] = useState("");
  const [manualPhone, setManualPhone] = useState("");
  const [savingPhone, setSavingPhone] = useState(false);
  const [phoneError, setPhoneError] = useState("");
  const details = profile?.details ?? null;
  const company = details?.company ?? null;
  const location = profile?.location ?? details?.location ?? companyLocation ?? null;
  const companyLabel = company?.name ?? profile?.company ?? companyName;
  const website = profile?.websiteUrl ?? company?.website ?? company?.url ?? null;
  const linkedin = profile?.linkedinUrl ?? contact.linkedinUrl ?? null;
  const github = profile?.githubUrl ?? null;
  const twitter = profile?.twitterUrl ?? null;
  const facebook = profile?.facebookUrl ?? null;
  const photo = photoUrl ?? profile?.photoUrl ?? details?.photoUrl ?? null;

  const emails = [...new Set([
    ...(contact.email ? [contact.email] : []),
    ...(contact.emails ?? []),
    ...(details?.workEmails ?? []),
    ...(details?.personalEmails ?? []),
    ...(details?.emails ?? [])
  ])];
  const phones = [...new Set([...(contact.phoneNumber ? [contact.phoneNumber] : []), ...(details?.phones ?? [])])];
  const experience = details?.experience ?? [];
  const education = details?.education ?? [];
  const skills = details?.skills ?? [];
  const languages = details?.languages ?? [];
  const certifications = details?.certifications ?? [];
  const projects = details?.projects ?? [];
  const publications = details?.publications ?? [];
  const volunteering = details?.volunteering ?? [];
  const hasDeepProfile = Boolean(
    details?.summary || company || experience.length || education.length || skills.length ||
    languages.length || certifications.length || projects.length || publications.length || volunteering.length
  );

  const closeRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => closeRef.current?.focus(), 40);
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onCloseRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      if (previousFocus && document.contains(previousFocus)) previousFocus.focus();
    };
  }, []);

  return createPortal(
    <div
      className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-neutral-950/40 p-4 backdrop-blur-sm"
      onMouseDown={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`${contact.fullName} profile`}
    >
      <div
        className="my-auto w-full max-w-3xl overflow-hidden rounded-2xl border border-neutral-200 bg-[#fcf9f4] shadow-2xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="relative border-b border-neutral-200 bg-white px-5 py-5 sm:px-6">
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="absolute right-4 top-4 grid size-8 place-items-center rounded-lg border border-neutral-200 bg-white text-neutral-500 transition hover:bg-neutral-50"
            aria-label="Close profile"
          >
            <Glyph icon={X} size={15} />
          </button>
          <div className="flex items-start gap-4 pr-8">
            <Avatar name={contact.fullName} photoUrl={photo} />
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[9px] font-medium tracking-[.14em] text-neutral-500">DECISION MAKER</p>
              <h2 className="mt-1 text-xl font-semibold tracking-[-.02em] text-neutral-900">{contact.fullName}</h2>
              <p className="mt-0.5 text-sm text-neutral-600">
                {details?.headline || contact.position || "Senior team member"} · {companyLabel}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {contact.emailVerified && <Chip tone="sage">Verified email</Chip>}
                {contact.confidence !== null && <Chip>{contact.confidence}% confidence</Chip>}
                <Chip>{sourceLabel(contact.sourceProvider)}</Chip>
                {details?.seniority && <Chip tone="gold">{details.seniority}</Chip>}
                {details?.workStatus && <Chip>{details.workStatus.replace(/_/g, " ")}</Chip>}
                {typeof details?.followers === "number" && <Chip>{details.followers.toLocaleString()} followers</Chip>}
                {location && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-[10px] font-medium text-neutral-600">
                    <Glyph icon={MapPin} size={11} /> {location}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="grid gap-4 p-5 sm:p-6">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-xl border border-neutral-200 bg-white p-3">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                <GmailIcon className="size-3.5" /> Email
              </p>
              {emails.length > 0 ? (
                <>
                  <ul className="mt-1 grid gap-0.5">
                    {emails.map((address) => (
                      <li key={address} className="flex flex-wrap items-center gap-1.5">
                        <span className="break-all text-sm font-medium text-neutral-900">{address}</span>
                        {address === contact.email ? (
                          <span className="rounded-full bg-[#dff5e9] px-1.5 py-0.5 text-[9px] font-semibold text-[#218a5f]">Sending</span>
                        ) : onSelectEmail ? (
                          <button
                            type="button"
                            disabled={findingEmail}
                            onClick={() => onSelectEmail(address)}
                            className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-[#218a5f] transition hover:bg-[#d5f2e3] disabled:opacity-50"
                            aria-label={`Send to ${address}`}
                          >
                            Use this
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-0.5 text-[10px] text-neutral-500">
                    {contact.emailSource === "manual" ? "Manual entry" : sourceLabel(contact.emailSource)}
                    {contact.emailVerified ? " · verified" : ""}
                  </p>
                </>
              ) : (
                <div className="mt-1">
                  <p className="text-sm text-neutral-500">Not found automatically yet — search manually with your remaining credits, then paste it here:</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <a href={contactOutPersonSearchUrl(contact.fullName, companyLabel, location)} target="_blank" rel="noreferrer" className="btn-secondary btn-sm" title="Search by name on ContactOut (no company/location filter)">
                      ContactOut <Glyph icon={ExternalLink} size={11} />
                    </a>
                    <a href={contactOutCompanySearchUrl(companyLabel, location)} target="_blank" rel="noreferrer" className="btn-secondary btn-sm" title="Search the company on ContactOut (no location filter)">
                      Company on ContactOut <Glyph icon={ExternalLink} size={11} />
                    </a>
                    <a href={apolloPeopleSearchUrl(contact.fullName, companyLabel, location)} target="_blank" rel="noreferrer" className="btn-secondary btn-sm" title="Search by name and company on Apollo">
                      Apollo <Glyph icon={ExternalLink} size={11} />
                    </a>
                  </div>
                  {onSaveManualEmails && (
                    <form
                      className="mt-2.5 flex gap-1.5"
                      onSubmit={(event) => {
                        event.preventDefault();
                        const values = [...new Set(manualEmail.split(/[\s,;]+/).map((v) => v.trim().toLowerCase()).filter(Boolean))];
                        if (values.length > 0 && values.every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))) {
                          onSaveManualEmails(values);
                        }
                      }}
                    >
                      <input
                        type="text"
                        inputMode="email"
                        autoComplete="off"
                        value={manualEmail}
                        onChange={(event) => setManualEmail(event.target.value)}
                        placeholder="Paste the email you found"
                        aria-label="Email address found"
                        className="field-input !h-9 min-w-0 flex-1 text-xs"
                      />
                      <button type="submit" disabled={!manualEmail.trim() || !manualEmail.split(/[\s,;]+/).filter(Boolean).every((v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()))} className="btn-primary btn-sm shrink-0">
                        Save & draft
                      </button>
                    </form>
                  )}
                </div>
              )}
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-3">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                <Glyph icon={Phone} size={12} /> Phone
              </p>
              {phones[0] ? (
                <p className="mt-1 text-sm font-medium text-neutral-900">{phones[0]}</p>
              ) : onSavePhone ? (
                <div>
                  <p className="mt-1 text-sm text-neutral-500">Not provided yet — after searching ContactOut / Apollo above, paste it here:</p>
                  <form
                    className="mt-2 flex gap-1.5"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const value = manualPhone.trim();
                      if (value.replace(/\D/g, "").length < 7) {
                        setPhoneError("Enter a valid phone number, including the country code if you have it.");
                        return;
                      }
                      setPhoneError("");
                      setSavingPhone(true);
                      const ok = await onSavePhone(value);
                      setSavingPhone(false);
                      if (ok) setManualPhone("");
                    }}
                  >
                    <input
                      type="tel"
                      inputMode="tel"
                      autoComplete="off"
                      value={manualPhone}
                      onChange={(event) => { setManualPhone(event.target.value); setPhoneError(""); }}
                      placeholder="+91 … or +1 …"
                      aria-label="Phone number found"
                      className="field-input !h-9 min-w-0 flex-1 text-xs"
                    />
                    <button type="submit" disabled={savingPhone || manualPhone.trim().length < 7} className="btn-secondary btn-sm shrink-0">
                      {savingPhone ? "Saving…" : "Save"}
                    </button>
                  </form>
                  {phoneError && <p className="mt-1 text-[10px] font-medium text-[#882316]" role="alert">{phoneError}</p>}
                </div>
              ) : (
                <p className="mt-1 text-sm font-medium text-neutral-900">Not provided</p>
              )}
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-3">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                <Glyph icon={FileText} size={12} /> Role
              </p>
              <p className="mt-1 text-sm font-medium text-neutral-900">{details?.headline || contact.position || "Senior team member"}</p>
              {details?.jobFunction && <p className="mt-0.5 text-[10px] text-neutral-500">{details.jobFunction}</p>}
            </div>
            <div className="rounded-xl border border-neutral-200 bg-white p-3">
              <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-500">
                <Glyph icon={MapPin} size={12} /> Location
              </p>
              <p className="mt-1 text-sm font-medium text-neutral-900">{[location, details?.country].filter(Boolean).join(", ") || "Not provided"}</p>
            </div>
          </div>

          {details?.summary && (
            <Section icon={FileText} title="About">
              <p className="text-xs leading-6 text-neutral-700">{details.summary}</p>
            </Section>
          )}

          {company && (
            <Section icon={Building2} title="Company">
              <div className="rounded-xl border border-neutral-200 bg-white p-3">
                <div className="flex items-start gap-3">
                  {company.logoUrl && !/linkedin\.com|licdn\.com/i.test(company.logoUrl) ? (
                    <img src={companyLogoCdnUrl(company.logoUrl)} alt="" className="size-10 shrink-0 rounded-lg border border-neutral-200 object-contain p-1" loading="lazy" decoding="async" referrerPolicy="no-referrer" />
                  ) : (
                    <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-neutral-900 text-[11px] font-bold text-white">{initials(company.name ?? companyLabel)}</span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-neutral-900">{company.name ?? companyLabel}</p>
                    <p className="truncate text-[11px] text-neutral-500">
                      {[company.industry, company.size ? `${company.size} people` : "", company.country].filter(Boolean).join(" · ") || "Company profile"}
                    </p>
                  </div>
                  {(company.website || company.url) && (
                    <a href={company.website ?? company.url ?? "#"} target="_blank" rel="noreferrer" className="shrink-0 rounded-md border border-neutral-200 px-2 py-1 text-[10px] font-semibold text-[#218a5f] transition hover:bg-[#ebf8f1]">Website</a>
                  )}
                </div>
                {company.overview && <p className="mt-2 text-xs leading-5 text-neutral-600">{company.overview}</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {company.type && <Chip>{company.type}</Chip>}
                  {company.foundedAt && <Chip>Founded {company.foundedAt}</Chip>}
                  {company.headquarter && <Chip>{company.headquarter}</Chip>}
                  {company.specialties?.slice(0, 6).map((item) => <Chip key={item} tone="sage">{item}</Chip>)}
                </div>
              </div>
            </Section>
          )}

          {experience.length > 0 && (
            <Section icon={Briefcase} title="Experience">
              <ul className="grid gap-2">
                {experience.slice(0, 6).map((item, index) => (
                  <li key={`${item.title}-${item.company}-${index}`} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-xs font-semibold text-neutral-900">{item.title ?? "Role"}{item.company ? ` · ${item.company}` : ""}</p>
                      {dateRange(item.startDate, item.endDate, item.current) && (
                        <span className="text-[10px] font-medium tabular-nums text-neutral-500">{dateRange(item.startDate, item.endDate, item.current)}</span>
                      )}
                    </div>
                    {item.location && <p className="mt-0.5 text-[10px] text-neutral-500">{item.location}</p>}
                    {item.description && <p className="mt-1 text-[11px] leading-5 text-neutral-600">{item.description}</p>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {education.length > 0 && (
            <Section icon={GraduationCap} title="Education">
              <ul className="grid gap-2">
                {education.map((item, index) => (
                  <li key={`${item.school}-${index}`} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-xs font-semibold text-neutral-900">{item.school ?? "School"}</p>
                      {dateRange(item.startYear, item.endYear) && <span className="text-[10px] tabular-nums text-neutral-500">{dateRange(item.startYear, item.endYear)}</span>}
                    </div>
                    {(item.degree || item.field) && <p className="mt-0.5 text-[10px] text-neutral-500">{[item.degree, item.field].filter(Boolean).join(" · ")}</p>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {skills.length > 0 && (
            <Section icon={Award} title="Skills">
              <div className="flex flex-wrap gap-1.5">
                {skills.map((skill) => <Chip key={skill} tone="sage">{skill}</Chip>)}
              </div>
            </Section>
          )}

          {languages.length > 0 && (
            <Section icon={Languages} title="Languages">
              <div className="flex flex-wrap gap-1.5">
                {languages.map((language, index) => (
                  <Chip key={`${language.name}-${index}`}>
                    {language.name}{language.proficiency ? ` · ${language.proficiency}` : ""}
                  </Chip>
                ))}
              </div>
            </Section>
          )}

          {certifications.length > 0 && (
            <Section icon={Award} title="Certifications">
              <ul className="grid gap-2">
                {certifications.map((item, index) => (
                  <li key={`${item.name}-${index}`} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <p className="text-xs font-semibold text-neutral-900">{item.name ?? "Certification"}</p>
                    <p className="mt-0.5 text-[10px] text-neutral-500">
                      {[item.authority, item.license ? `License ${item.license}` : "", dateRange(item.startYear, item.endYear)].filter(Boolean).join(" · ")}
                    </p>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {projects.length > 0 && (
            <Section icon={FolderKanban} title="Projects">
              <ul className="grid gap-2">
                {projects.map((item, index) => (
                  <li key={`${item.title}-${index}`} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-xs font-semibold text-neutral-900">{item.title ?? "Project"}</p>
                      {dateRange(item.startYear, item.endYear) && <span className="text-[10px] tabular-nums text-neutral-500">{dateRange(item.startYear, item.endYear)}</span>}
                    </div>
                    {item.description && <p className="mt-1 text-[11px] leading-5 text-neutral-600">{item.description}</p>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {publications.length > 0 && (
            <Section icon={BookOpen} title="Publications">
              <ul className="grid gap-2">
                {publications.map((item, index) => (
                  <li key={`${item.title}-${index}`} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <p className="text-xs font-semibold text-neutral-900">
                      {item.url ? <a className="underline decoration-neutral-300 underline-offset-2 hover:decoration-neutral-600" href={item.url} target="_blank" rel="noreferrer">{item.title ?? "Publication"}</a> : item.title ?? "Publication"}
                    </p>
                    <p className="mt-0.5 text-[10px] text-neutral-500">
                      {[item.publisher, item.year ? String(item.year) : "", item.authors?.slice(0, 3).join(", ")].filter(Boolean).join(" · ")}
                    </p>
                    {item.description && <p className="mt-1 text-[11px] leading-5 text-neutral-600">{item.description}</p>}
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {volunteering.length > 0 && (
            <Section icon={HeartHandshake} title="Volunteering">
              <ul className="grid gap-2">
                {volunteering.map((item, index) => (
                  <li key={`${item.role}-${index}`} className="rounded-xl border border-neutral-200 bg-white p-3">
                    <p className="text-xs font-semibold text-neutral-900">{item.role ?? "Volunteer"}{item.companyName ? ` · ${item.companyName}` : ""}</p>
                    <p className="mt-0.5 text-[10px] text-neutral-500">
                      {[item.cause, dateRange(item.startYear, item.endYear)].filter(Boolean).join(" · ")}
                    </p>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          {(details?.contactAvailability || emails.length > 1 || phones.length > 1 || Object.keys(details?.workEmailStatus ?? {}).length > 0) && (
            <Section icon={Users} title="Contact availability">
              <div className="rounded-xl border border-neutral-200 bg-white p-3">
                <div className="flex flex-wrap gap-1.5">
                  {details?.contactAvailability?.workEmail !== null && details?.contactAvailability?.workEmail !== undefined && (
                    <Chip tone={details.contactAvailability.workEmail ? "sage" : "neutral"}>Work email {details.contactAvailability.workEmail ? "available" : "unavailable"}</Chip>
                  )}
                  {details?.contactAvailability?.personalEmail !== null && details?.contactAvailability?.personalEmail !== undefined && (
                    <Chip tone={details.contactAvailability.personalEmail ? "sage" : "neutral"}>Personal email {details.contactAvailability.personalEmail ? "available" : "unavailable"}</Chip>
                  )}
                  {details?.contactAvailability?.phone !== null && details?.contactAvailability?.phone !== undefined && (
                    <Chip tone={details.contactAvailability.phone ? "sage" : "neutral"}>Phone {details.contactAvailability.phone ? "available" : "unavailable"}</Chip>
                  )}
                </div>
                {emails.length > 1 && (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">All emails</p>
                    <ul className="mt-1 grid gap-1">
                      {emails.map((email) => (
                        <li key={email} className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-700">
                          <span className="break-all">{email}</span>
                          {details?.workEmailStatus?.[email] && <Chip tone="sage">{details.workEmailStatus[email]}</Chip>}
                          {email === contact.email ? (
                            <span className="rounded-full bg-[#dff5e9] px-1.5 py-0.5 text-[9px] font-semibold text-[#218a5f]">Sending</span>
                          ) : onSelectEmail ? (
                            <button
                              type="button"
                              disabled={findingEmail}
                              onClick={() => onSelectEmail(email)}
                              className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-[#218a5f] transition hover:bg-[#d5f2e3] disabled:opacity-50"
                            >
                              Use this
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {phones.length > 1 && (
                  <div className="mt-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">All phones</p>
                    <p className="mt-1 text-[11px] text-neutral-700">{phones.join(" · ")}</p>
                  </div>
                )}
              </div>
            </Section>
          )}

          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-neutral-500">Links</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {linkedin && (
                <SocialLink href={linkedin} label="LinkedIn">
                  <LinkedInIcon /> LinkedIn
                </SocialLink>
              )}
              {github && (
                <SocialLink href={github} label="GitHub">
                  <GitHubIcon /> GitHub
                </SocialLink>
              )}
              {twitter && (
                <SocialLink href={twitter} label="X">
                  <XIcon /> X
                </SocialLink>
              )}
              {facebook && (
                <SocialLink href={facebook} label="Facebook">
                  <FacebookIcon /> Facebook
                </SocialLink>
              )}
              {website && (
                <SocialLink href={website} label="Website">
                  <span className="text-neutral-600"><GlobeIcon /></span> Website
                </SocialLink>
              )}
              {!linkedin && !github && !twitter && !facebook && !website && (
                <p className="text-xs text-neutral-500">No public social profiles were found for this person.</p>
              )}
            </div>
          </div>

          {(evidenceUrl || reason) && (
            <div className="rounded-xl border border-[#d3eddc] bg-[#ebf8f1] p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[#26a16e]">How we found them</p>
              {reason && <p className="mt-1 text-xs leading-5 text-neutral-700">{reason}</p>}
              {evidenceUrl && (
                <a className="mt-1 block truncate text-[11px] font-medium text-[#218a5f] underline decoration-[#8fe4b9] underline-offset-2" href={evidenceUrl} target="_blank" rel="noreferrer">
                  {evidenceUrl}
                </a>
              )}
            </div>
          )}

          {details?.updatedAt && (
            <p className="flex items-center gap-1 text-[10px] text-neutral-400">
              <Glyph icon={Clock} size={10} /> ContactOut profile updated {details.updatedAt}
            </p>
          )}

          {!hasDeepProfile && !details && (
            <p className="rounded-xl border border-dashed border-neutral-300 bg-[#fffdfa] px-4 py-3 text-xs leading-5 text-neutral-500">
              ContactOut has not returned a full profile for this person yet. Use “Find work email” to enrich them.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2 border-t border-neutral-200 pt-4">
            {!contact.email && (
              <button
                type="button"
                onClick={onFindEmail}
                disabled={findingEmail}
                className="btn-primary btn-sm"
              >
                {findingEmail ? "Looking up email…" : "Find work email"}
              </button>
            )}
            <button type="button" onClick={onWrite} className={contact.email ? "btn-primary btn-sm" : "btn-secondary btn-sm"}>
              {contact.email ? "Write outreach email" : "Write email anyway"}
            </button>
            <button type="button" onClick={onClose} className="btn-ghost btn-sm ml-auto">Close</button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}