/**
 * Bulk email-list parsing for campaign creation.
 *
 * Accepts the shapes people actually paste from spreadsheets and HR lists:
 *   hr@alarayan.com
 *   1- Hr@alarayan.com                  (numbered lists)
 *   Sara Khan <sara@acme.com>           (name + address)
 *   careers@acme.com, Acme Ltd          (address + company)
 *   jobs@acme.com (Acme)                (address + company in parens)
 *
 * Mirrors the server-side derivation in campaign.service.ts — keep the
 * company-from-domain rules in sync when either side changes.
 */

export type BulkRecipient = {
  email: string;
  name?: string;
  company?: string;
};

export type BulkParseResult = {
  recipients: BulkRecipient[];
  duplicateCount: number;
  invalidLines: string[];
  totalNonEmptyLines: number;
};

const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9._-]+\.[A-Za-z]{2,}/;

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "outlook.com",
  "live.com",
  "yahoo.com",
  "icloud.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "gmx.com",
  "mail.com"
]);

const TWO_PART_DOMAIN_SUFFIXES = new Set([
  "com.sa", "co.uk", "com.au", "co.in", "com.br", "com.mx", "co.za", "com.tr",
  "com.sg", "com.hk", "co.jp", "com.tw", "com.ar", "com.eg", "com.ng", "com.pk",
  "com.bd", "com.ph", "com.vn", "com.my", "co.nz", "com.pl", "com.cn", "co.kr"
]);

function titleCaseWords(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

/** "abdulla-fouad.com" -> "Abdulla Fouad", "alesayi_motors.com" -> "Alesayi Motors". Empty for free-mail domains. */
export function companyNameFromEmailDomain(email: string): string {
  const domain = email.split("@")[1]?.trim().toLowerCase() ?? "";
  if (!domain || FREE_EMAIL_DOMAINS.has(domain)) return "";
  const parts = domain.split(".").filter(Boolean);
  if (parts.length === 0) return "";
  let label: string;
  if (parts.length <= 2) {
    label = parts[0];
  } else if (TWO_PART_DOMAIN_SUFFIXES.has(parts.slice(-2).join("."))) {
    label = parts[parts.length - 3];
  } else if (parts[parts.length - 2].length === 2 && ["com", "net", "org", "edu", "biz"].includes(parts[parts.length - 1])) {
    label = parts[parts.length - 3];
  } else {
    label = parts[parts.length - 2];
  }
  return titleCaseWords(label ?? "");
}

/** The company a recipient will be greeted as: explicit company, else derived, else "". */
export function bulkRecipientCompany(recipient: BulkRecipient): string {
  return recipient.company?.trim() || companyNameFromEmailDomain(recipient.email);
}

export function parseBulkRecipients(text: string): BulkParseResult {
  const recipients: BulkRecipient[] = [];
  const invalidLines: string[] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;
  let totalNonEmptyLines = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const original = rawLine.trim();
    if (!original) continue;
    totalNonEmptyLines += 1;

    // Strip list numbering: "1-", "12.", "3)".
    const line = original.replace(/^\d+\s*[-.)]\s*/, "");
    const match = line.match(EMAIL_PATTERN);
    if (!match || match.index === undefined) {
      invalidLines.push(original);
      continue;
    }

    const email = match[0].toLowerCase();
    let before = line.slice(0, match.index).replace(/[<,;:\-–—]+$/, "").trim();
    let after = line.slice(match.index + match[0].length).trim();

    let name: string | undefined;
    let company: string | undefined;

    if (before) {
      name = before.replace(/\s+/g, " ").slice(0, 120);
    }

    after = after.replace(/^>+\s*/, "").trim();
    const parenthesised = after.match(/^\(([^)]+)\)/);
    if (parenthesised) {
      company = parenthesised[1].trim();
    } else {
      const rest = after.replace(/^[,;:\-–—]+\s*/, "").trim();
      // A second address on the same line is left for its own line.
      if (rest && !rest.includes("@")) {
        company = rest.replace(/\s+/g, " ");
      }
    }
    if (company) company = company.slice(0, 120);

    if (seen.has(email)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(email);
    recipients.push({
      email,
      ...(name ? { name } : {}),
      ...(company ? { company } : {})
    });
  }

  return { recipients, duplicateCount, invalidLines, totalNonEmptyLines };
}

/** Human-friendly duration for the sending-rhythm estimate ("59 emails × 120s ≈ 1h 58m"). */
export function formatBulkDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes > 0 ? `${hours}h ${restMinutes}m` : `${hours}h`;
}
