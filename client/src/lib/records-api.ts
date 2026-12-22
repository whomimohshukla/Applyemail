/**
 * All details (outreach records) API client.
 * One flat row per sent email plus CSV / PDF / Word exports.
 */

const API_BASE = "/api/v1";

export type OutreachRecord = {
  id: string;
  contactId: string;
  name: string;
  position: string | null;
  company: string | null;
  website: string | null;
  industry: string | null;
  email: string | null;
  emails: string[];
  phone: string | null;
  linkedinUrl: string | null;
  subject: string;
  status: string;
  replied: boolean;
  repliedAt: string | null;
  sentAt: string;
  followUpState: "none" | "scheduled" | "sent" | "cancelled" | "skipped";
  followUpScheduledFor: string | null;
  followUpSentAt: string | null;
  resumeAttached: boolean;
  resumeFileName: string | null;
  campaignName: string | null;
};

export type RecordOwner = {
  name: string;
  email: string;
};

export type OutreachRecords = {
  records: OutreachRecord[];
  totals: {
    records: number;
    people: number;
    companies: number;
    resumes: number;
    replies: number;
  };
  owner: RecordOwner;
  generatedAt: string;
};

export type RecordsExportFormat = "csv" | "pdf" | "doc";

async function errorMessage(response: Response, fallback: string) {
  const body = await response.json().catch(() => null) as { error?: string } | null;
  return body?.error || fallback;
}

export async function getRecords(): Promise<OutreachRecords> {
  const response = await fetch(`${API_BASE}/research/records`, {
    credentials: "include"
  });
  if (!response.ok) throw new Error(await errorMessage(response, "Could not load your records."));
  return response.json();
}

/** Ask the server for a file and hand it to the browser as a download. */
export async function downloadRecords(format: RecordsExportFormat): Promise<void> {
  const response = await fetch(`${API_BASE}/research/records/export?format=${format}`, {
    credentials: "include"
  });
  if (!response.ok) throw new Error(await errorMessage(response, "Could not export your records."));

  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/i.exec(disposition);
  const fallback = `applyemail-records.${format === "doc" ? "docx" : format}`;
  const filename = match?.[1] || fallback;

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** The resume file currently attached to outreach emails. */
export const resumeDownloadUrl = `${API_BASE}/research/resume/file`;
