import {
  AlignmentType,
  BorderStyle,
  convertMillimetersToTwip,
  Document,
  Footer,
  Header,
  ImageRun,
  Packer,
  PageNumber,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType
} from "docx";
import { TextWatermark } from "docx/watermarks";
import PDFDocument from "pdfkit";
import { prisma } from "../config/database.js";
import { messageRecipientEmail } from "./followup.service.js";
import { APPLYEMAIL_MARK_PNG_BASE64 } from "./brand-mark.js";

/**
 * Flat, export-ready view of every sent outreach email.
 *
 * One row per sent email with the person, company, contact details, resume
 * that went out, and follow-up state. CSV, PDF and Word exports all carry the
 * same numbered columns. PDF/Word exports are watermarked and licensed to the
 * signed-in account so copies stay attributable to ApplyEmail.
 */

export type RecordOwner = {
  name: string;
  email: string;
};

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

type RecordRow = {
  id: string;
  subject: string;
  status: string;
  sentAt: Date | null;
  createdAt: Date;
  repliedAt: Date | null;
  metadata: unknown;
  contact: {
    id: string;
    fullName: string;
    email: string | null;
    emails: string[];
    position: string | null;
    phoneNumber: string | null;
    linkedinUrl: string | null;
    companyLead: { name: string; website: string | null; industry: string | null } | null;
  };
  campaign: { name: string } | null;
  followUps: Array<{
    status: string;
    scheduledFor: Date;
    sentAt: Date | null;
    cancelReason: string | null;
  }>;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function replySkip(followUp: RecordRow["followUps"][number] | null): boolean {
  return Boolean(followUp && followUp.status === "SKIPPED" && /\breply\b/i.test(followUp.cancelReason ?? ""));
}

function followUpStateOf(followUp: RecordRow["followUps"][number] | null): OutreachRecord["followUpState"] {
  if (!followUp) return "none";
  if (followUp.status === "PENDING" || followUp.status === "SCHEDULED") return "scheduled";
  if (followUp.status === "SENT") return "sent";
  if (followUp.status === "CANCELLED") return "cancelled";
  return "skipped";
}

export async function listOutreachRecords(userId: string): Promise<OutreachRecords> {
  const [rows, user] = await Promise.all([
    prisma.outreachMessage.findMany({
      where: { contact: { userId }, sentAt: { not: null } },
      orderBy: { sentAt: "desc" },
      take: 2000,
      select: {
        id: true,
        subject: true,
        status: true,
        sentAt: true,
        createdAt: true,
        repliedAt: true,
        metadata: true,
        contact: {
          select: {
            id: true,
            fullName: true,
            email: true,
            emails: true,
            position: true,
            phoneNumber: true,
            linkedinUrl: true,
            companyLead: { select: { name: true, website: true, industry: true } }
          }
        },
        campaign: { select: { name: true } },
        followUps: {
          orderBy: { scheduledFor: "asc" },
          select: { status: true, scheduledFor: true, sentAt: true, cancelReason: true }
        }
      }
    }) as Promise<RecordRow[]>,
    prisma.user.findUnique({
      where: { id: userId },
      select: { name: true, email: true }
    })
  ]);

  const records: OutreachRecord[] = rows.map((row) => {
    const meta = asRecord(row.metadata);
    const followUp = row.followUps[0] ?? null;
    const sentAt = row.sentAt ?? row.createdAt;
    const replied = row.status === "REPLIED" || Boolean(row.repliedAt) || replySkip(followUp);
    return {
      id: row.id,
      contactId: row.contact.id,
      name: row.contact.fullName,
      position: row.contact.position,
      company: row.contact.companyLead?.name ?? null,
      website: row.contact.companyLead?.website ?? null,
      industry: row.contact.companyLead?.industry ?? null,
      email: messageRecipientEmail(row.metadata, row.contact.email),
      emails: row.contact.emails ?? [],
      phone: row.contact.phoneNumber,
      linkedinUrl: row.contact.linkedinUrl,
      subject: row.subject,
      status: replied ? "REPLIED" : row.status,
      replied,
      repliedAt: row.repliedAt?.toISOString() ?? null,
      sentAt: sentAt.toISOString(),
      followUpState: followUpStateOf(followUp),
      followUpScheduledFor: followUp?.scheduledFor.toISOString() ?? null,
      followUpSentAt: followUp?.sentAt?.toISOString() ?? null,
      resumeAttached: meta.resumeAttached === true
        || (meta.includeResume === true && typeof meta.resumeFileName === "string"),
      resumeFileName: typeof meta.resumeFileName === "string" ? meta.resumeFileName : null,
      campaignName: row.campaign?.name ?? null
    };
  });

  return {
    records,
    totals: {
      records: records.length,
      people: new Set(records.map((record) => record.contactId)).size,
      companies: new Set(records.map((record) => record.company ?? "No company")).size,
      resumes: records.filter((record) => record.resumeAttached).length,
      replies: records.filter((record) => record.replied).length
    },
    owner: {
      name: user?.name ?? "",
      email: user?.email ?? ""
    },
    generatedAt: new Date().toISOString()
  };
}

type ColumnContext = {
  owner: RecordOwner;
};

type RecordColumn = {
  label: string;
  /** Relative width used by the PDF and Word table layouts. */
  weight: number;
  value: (record: OutreachRecord, index: number, context: ColumnContext) => string;
};

function formatDate(value: string | null) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      });
}

function licensedTo(owner: RecordOwner) {
  const name = owner.name.trim();
  const email = owner.email.trim();
  if (name && email) return `${name} <${email}>`;
  return name || email;
}

function followUpStatusLabel(state: OutreachRecord["followUpState"]) {
  switch (state) {
    case "scheduled": return "Scheduled";
    case "sent": return "Sent";
    case "cancelled": return "Cancelled";
    case "skipped": return "Skipped";
    default: return "Not scheduled";
  }
}

function followUpDate(record: OutreachRecord) {
  if (record.followUpState === "scheduled") return formatDate(record.followUpScheduledFor);
  if (record.followUpState === "sent") return formatDate(record.followUpSentAt);
  return "";
}

const RECORD_COLUMNS: RecordColumn[] = [
  { label: "S.No", weight: 0.65, value: (_record, index) => String(index + 1) },
  { label: "Name", weight: 1.35, value: (record) => record.name },
  { label: "Role", weight: 1.4, value: (record) => record.position ?? "" },
  { label: "Company", weight: 1.35, value: (record) => record.company ?? "" },
  { label: "Industry", weight: 1.15, value: (record) => record.industry ?? "" },
  { label: "Website", weight: 1.9, value: (record) => record.website ?? "" },
  { label: "Email", weight: 2.7, value: (record) => record.email ?? "" },
  {
    label: "Other emails",
    weight: 1.85,
    value: (record) => record.emails.filter((email) => email !== record.email).join(", ")
  },
  { label: "Phone", weight: 1.25, value: (record) => record.phone ?? "" },
  { label: "LinkedIn", weight: 2.25, value: (record) => record.linkedinUrl ?? "" },
  { label: "Subject", weight: 1.75, value: (record) => record.subject },
  { label: "Status", weight: 1.1, value: (record) => record.status },
  { label: "Replied", weight: 0.9, value: (record) => record.replied ? "Yes" : "No" },
  { label: "Replied date", weight: 1.2, value: (record) => formatDate(record.repliedAt) },
  { label: "Sent date", weight: 1.25, value: (record) => formatDate(record.sentAt) },
  { label: "Resume attached", weight: 0.95, value: (record) => record.resumeAttached ? "Yes" : "No" },
  {
    label: "Resume file",
    weight: 2.05,
    value: (record) => record.resumeAttached ? record.resumeFileName ?? "Attached" : ""
  },
  { label: "Follow-up status", weight: 1.15, value: (record) => followUpStatusLabel(record.followUpState) },
  { label: "Follow-up date", weight: 1.2, value: (record) => followUpDate(record) },
  { label: "Campaign", weight: 1.15, value: (record) => record.campaignName ?? "" },
  { label: "Source", weight: 1.45, value: () => "ApplyEmail" },
  { label: "Licensed to", weight: 2.6, value: (_record, _index, context) => licensedTo(context.owner) }
];

function rowValues(record: OutreachRecord, index: number, owner: RecordOwner) {
  return RECORD_COLUMNS.map((column) => column.value(record, index, { owner }));
}

function csvCell(value: string) {
  const clean = value.replace(/\r?\n/g, " ").trim();
  // Spreadsheet apps treat these prefixes as formulas; keep exported text inert.
  const guarded = /^[=+\-@\t]/.test(clean) ? `'${clean}` : clean;
  return /[",]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export function buildRecordsCsv(records: OutreachRecord[], owner: RecordOwner): string {
  const lines = [
    RECORD_COLUMNS.map((column) => csvCell(column.label)).join(","),
    ...records.map((record, index) =>
      rowValues(record, index, owner).map(csvCell).join(",")
    )
  ];
  // BOM keeps Excel happy with UTF-8 names (é, ü, …).
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function applyEmailMarkRun(size: number) {
  return new ImageRun({
    type: "png",
    data: Buffer.from(APPLYEMAIL_MARK_PNG_BASE64, "base64"),
    transformation: { width: size, height: size },
    altText: { name: "ApplyEmail mark", description: "ApplyEmail", title: "ApplyEmail" }
  });
}

/**
 * Real .docx (OOXML) export: A3 landscape, fixed column grid in twips (so
 * Word, LibreOffice and Google Docs all keep the 22 columns aligned), a
 * repeating shaded header row, and the ApplyEmail diagonal watermark plus
 * license header/footer on every page.
 */
export async function buildRecordsDoc(
  records: OutreachRecord[],
  generatedAt: string,
  owner: RecordOwner
): Promise<Buffer> {
  const ownerLabel = licensedTo(owner);
  const totalWeight = RECORD_COLUMNS.reduce((sum, column) => sum + column.weight, 0);
  const pageWidthTwips = convertMillimetersToTwip(420);
  const sideMarginsTwips = convertMillimetersToTwip(16);
  const usableTwips = pageWidthTwips - sideMarginsTwips;
  const columnWidths = RECORD_COLUMNS.map((column) =>
    Math.max(280, Math.round((column.weight / totalWeight) * usableTwips))
  );
  const widthDrift = usableTwips - columnWidths.reduce((sum, width) => sum + width, 0);
  columnWidths[columnWidths.length - 1] = (columnWidths[columnWidths.length - 1] ?? 0) + widthDrift;

  const border = { style: BorderStyle.SINGLE, size: 4, color: "D8D3C7", space: 0 };
  const headerBorder = { style: BorderStyle.SINGLE, size: 4, color: "33472C", space: 0 };

  const headerRow = new TableRow({
    tableHeader: true,
    children: RECORD_COLUMNS.map((column, columnIndex) =>
      new TableCell({
        width: { size: columnWidths[columnIndex] ?? 0, type: WidthType.DXA },
        shading: { fill: "435E3A", type: ShadingType.CLEAR },
        borders: {
          top: headerBorder,
          left: headerBorder,
          bottom: headerBorder,
          right: headerBorder
        },
        children: [
          new Paragraph({
            alignment: column.label === "S.No" ? AlignmentType.CENTER : AlignmentType.LEFT,
            children: [
              new TextRun({
                text: column.label,
                bold: true,
                size: 13,
                font: "Calibri",
                color: "FFFFFF"
              })
            ]
          })
        ]
      })
    )
  });

  const bodyRows = records.map((record, index) =>
    new TableRow({
      children: rowValues(record, index, owner).map((value, columnIndex) =>
        new TableCell({
          width: { size: columnWidths[columnIndex] ?? 0, type: WidthType.DXA },
          ...(index % 2 === 1 ? { shading: { fill: "FAF8F3", type: ShadingType.CLEAR } } : {}),
          borders: { top: border, left: border, bottom: border, right: border },
          children: [
            new Paragraph({
              alignment: columnIndex === 0 ? AlignmentType.CENTER : AlignmentType.LEFT,
              children: [
                new TextRun({
                  text: value,
                  bold: columnIndex === 0,
                  size: 13,
                  font: "Calibri",
                  color: columnIndex === 0 ? "435E3A" : "24211C"
                })
              ]
            })
          ]
        })
      )
    })
  );

  const document = new Document({
    creator: "ApplyEmail",
    title: "ApplyEmail — Outreach Records (Confidential)",
    subject: `Licensed to ${ownerLabel || "ApplyEmail account"}`,
    keywords: "ApplyEmail, outreach records, confidential, watermarked",
    styles: {
      default: {
        document: { run: { font: "Calibri", size: 22 } }
      }
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              // docx swaps w/h when orientation is landscape, so pass portrait dims.
              width: convertMillimetersToTwip(297),
              height: convertMillimetersToTwip(420),
              orientation: PageOrientation.LANDSCAPE
            },
            margin: {
              top: convertMillimetersToTwip(14),
              bottom: convertMillimetersToTwip(14),
              left: convertMillimetersToTwip(8),
              right: convertMillimetersToTwip(8),
              header: convertMillimetersToTwip(7),
              footer: convertMillimetersToTwip(7)
            }
          }
        },
        headers: {
          default: new Header({
            children: [
              new Paragraph({
                children: [
                  new TextWatermark({
                    text: "ApplyEmail",
                    font: "Calibri",
                    bold: true,
                    color: "435E3A",
                    opacity: 0.1,
                    layout: "diagonal",
                    width: 1050
                  })
                ]
              }),
              new Paragraph({
                children: [
                  applyEmailMarkRun(18),
                  new TextRun({
                    text: "  ApplyEmail",
                    bold: true,
                    size: 18,
                    font: "Georgia",
                    color: "435E3A"
                  }),
                  new TextRun({
                    text: "  ·  Outreach Records — Confidential",
                    size: 16,
                    font: "Calibri",
                    color: "6B6656"
                  })
                ]
              })
            ]
          })
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                children: [
                  new TextRun({
                    text: `ApplyEmail · Confidential export licensed to ${ownerLabel || "the signed-in ApplyEmail account"} · Unauthorized copying, sharing or resale prohibited. · Page `,
                    size: 15,
                    font: "Calibri",
                    color: "6B6656"
                  }),
                  new TextRun({
                    size: 15,
                    font: "Calibri",
                    color: "435E3A",
                    children: [PageNumber.CURRENT]
                  }),
                  new TextRun({
                    text: " of ",
                    size: 15,
                    font: "Calibri",
                    color: "6B6656"
                  }),
                  new TextRun({
                    size: 15,
                    font: "Calibri",
                    color: "435E3A",
                    children: [PageNumber.TOTAL_PAGES]
                  })
                ]
              })
            ]
          })
        },
        children: [
          new Paragraph({
            spacing: { after: 60 },
            children: [
              applyEmailMarkRun(30),
              new TextRun({
                text: "  ApplyEmail",
                bold: true,
                size: 40,
                font: "Georgia",
                color: "1F2C1A"
              }),
              new TextRun({
                text: "  Outreach Records",
                bold: true,
                size: 36,
                font: "Georgia",
                color: "435E3A"
              })
            ]
          }),
          new Paragraph({
            spacing: { after: 40 },
            children: [
              new TextRun({
                text: "Official register — every sent email with person, company, contact details, resume sent and follow-up state.",
                size: 18,
                font: "Calibri",
                color: "6B6656"
              })
            ]
          }),
          new Paragraph({
            spacing: { after: 160 },
            children: [
              new TextRun({
                text: `CONFIDENTIAL EXPORT · Generated ${formatDate(generatedAt)} · Licensed to ${ownerLabel || "the signed-in ApplyEmail account"} · OFFICIAL APPLYEMAIL RECORD — DO NOT COPY`,
                bold: true,
                size: 17,
                font: "Calibri",
                color: "435E3A"
              })
            ]
          }),
          new Table({
            width: { size: usableTwips, type: WidthType.DXA },
            columnWidths,
            layout: "fixed",
            borders: {
              top: border,
              left: border,
              bottom: border,
              right: border,
              insideHorizontal: border,
              insideVertical: border
            },
            margins: { top: 50, bottom: 50, left: 60, right: 60 },
            rows: [headerRow, ...bodyRows]
          }),
          new Paragraph({
            spacing: { before: 120 },
            children: [
              new TextRun({
                text: `This export is watermarked and licensed to ${ownerLabel || "the signed-in ApplyEmail account"}. It contains ${records.length} record${records.length === 1 ? "" : "s"} with all 22 numbered columns. Redistribution, resale or public sharing without written permission from ApplyEmail is prohibited.`,
                size: 16,
                font: "Calibri",
                color: "6B6656"
              })
            ]
          })
        ]
      }
    ]
  });

  return Packer.toBuffer(document);
}

function pdfSafe(value: string) {
  return value
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[^\x09\x0A\x0D\x20-\xFF]/g, "?");
}

/**
 * Display-only wrapping for the PDF: give pdfkit clean break points inside
 * emails, URLs and file names so lines wrap at "@", "/" or "_" instead of
 * splitting a word mid-character. CSV/Word keep the original values.
 */
const PDF_LONG_TOKEN_COLUMNS = new Set([
  "Email",
  "Other emails",
  "Website",
  "LinkedIn",
  "Resume file",
  "Licensed to"
]);

function pdfDisplayValue(label: string, value: string) {
  let text = value;
  if (label === "Replied date" || label === "Sent date" || label === "Follow-up date") {
    text = text.replace(", ", "\n");
  }
  if (label === "Licensed to") {
    text = text.replace(" <", "\n<");
  }
  if (PDF_LONG_TOKEN_COLUMNS.has(label)) {
    text = text.replace(/@/g, "@ ").replace(/\//g, "/ ").replace(/_/g, "_ ");
  }
  return text;
}

type TableColumn = RecordColumn & { width: number };

function drawPdfBrand(doc: PDFKit.PDFDocument, generatedAt: string, owner: RecordOwner) {
  const left = doc.page.margins.left;
  const top = 24;
  const pageWidth = doc.page.width;
  const right = pageWidth - doc.page.margins.right;

  // Brand glyph: the 3D ApplyEmail tile — glossy pine square, gold rim and
  // sculpted cream/orange paper plane.
  const tile = 28;
  const s = tile / 64;
  const px = (x: number) => left + x * s;
  const py = (y: number) => top + y * s;

  doc.save();
  doc.roundedRect(left + 0.8, top + 1.4, tile, tile, 7.4).fillOpacity(0.08).fill("#07150a");
  doc.restore();

  const tileGradient = doc.linearGradient(px(14), py(4), px(50), py(60));
  tileGradient.stop(0, "#43764a").stop(0.5, "#234929").stop(1, "#0f2517");
  doc.roundedRect(left, top, tile, tile, 7.2).fill(tileGradient);

  // Glass gloss on the upper-left + depth in the lower-right.
  doc.save();
  doc.roundedRect(left, top, tile, tile, 7.2).clip();
  const gloss = doc.radialGradient(px(19), py(11), 0, px(19), py(11), 24);
  gloss.stop(0, "#ffffff", 0.42).stop(0.55, "#ffffff", 0.06).stop(1, "#ffffff", 0);
  doc.rect(left, top, tile, tile).fill(gloss);
  doc.circle(px(54), py(52), 10).fillOpacity(0.25).fill("#081c0e");
  doc.restore();

  const rim = doc.linearGradient(px(7), py(4), px(57), py(60));
  rim.stop(0, "#f9e9b8").stop(0.42, "#bad29a").stop(1, "#6d905a");
  doc.lineWidth(0.7).roundedRect(left + 0.4, top + 0.4, tile - 0.8, tile - 0.8, 6.9).stroke(rim);

  // Seal ring + dotted flight trail.
  doc.save();
  doc.circle(px(32), py(31.5), 11).lineWidth(0.35).strokeOpacity(0.22).strokeColor("#fffdfa").stroke();
  doc.circle(px(11), py(42.2), 0.9).fillOpacity(0.9).fill("#f6dfa0");
  doc.restore();

  // Sculpted origami plane.
  doc.save();
  doc.polygon([px(51.4), py(10.6)], [px(11.8), py(25.9)], [px(31.3), py(35.2)]).fill("#fffaf0");
  const orangeWing = doc.linearGradient(px(34), py(35), px(50), py(49));
  orangeWing.stop(0, "#ffd7ad").stop(0.44, "#f79a63").stop(1, "#d55d2c");
  doc.polygon([px(51.4), py(10.6)], [px(31.3), py(35.2)], [px(37.9), py(49.8)]).fill(orangeWing);
  doc.polygon([px(51.4), py(10.6)], [px(33.6), py(31.7)], [px(37.9), py(49.8)]).fillOpacity(0.32).fill("#c85527");
  doc.restore();
  doc.save();
  doc.moveTo(px(51.4), py(10.6)).lineTo(px(31.3), py(35.2)).lineWidth(0.4).strokeColor("#fffdfa").strokeOpacity(0.75).stroke();
  doc.moveTo(px(51.4), py(10.6)).lineTo(px(11.8), py(25.9)).lineWidth(0.35).strokeColor("#ffffff").strokeOpacity(0.5).stroke();
  doc.restore();

  doc.font("Helvetica-Bold").fontSize(16).fillColor("#17150f")
    .text("ApplyEmail", left + 36, top + 1, { lineBreak: false });
  doc.font("Helvetica").fontSize(8).fillColor("#6b6656")
    .text("Outreach Records — Confidential Export", left + 36, top + 18, { lineBreak: false });

  const ownerLabel = licensedTo(owner) || "ApplyEmail account";
  doc.font("Helvetica-Bold").fontSize(8).fillColor("#435e3a")
    .text("CONFIDENTIAL · APPLYEMAIL OFFICIAL RECORD", left, top + 2, {
      width: right - left,
      align: "right",
      lineBreak: false
    });
  doc.font("Helvetica").fontSize(7.5).fillColor("#6b6656")
    .text(`Generated ${formatDate(generatedAt)}`, left, top + 13, {
      width: right - left,
      align: "right",
      lineBreak: false
    });
  doc.font("Helvetica").fontSize(7).fillColor("#6b6656")
    .text(`Licensed to ${ownerLabel}`, left, top + 23, {
      width: right - left,
      align: "right",
      lineBreak: false
    });
  return top + 38;
}

function drawPdfWatermark(doc: PDFKit.PDFDocument, owner: RecordOwner) {
  const width = doc.page.width;
  const height = doc.page.height;
  const ownerLabel = licensedTo(owner);
  doc.save();
  doc.translate(width / 2, height / 2);
  doc.rotate(-28);
  doc.opacity(0.075);
  doc.font("Helvetica-Bold").fontSize(112).fillColor("#2f4a28")
    .text("ApplyEmail", 0, -95, {
      width: width * 0.9,
      align: "center",
      lineBreak: false
    });
  doc.opacity(0.11);
  doc.font("Helvetica-Bold").fontSize(19).fillColor("#2f4a28")
    .text("CONFIDENTIAL · DO NOT COPY", 0, 28, {
      width: width * 0.9,
      align: "center",
      lineBreak: false
    });
  if (ownerLabel) {
    doc.opacity(0.1);
    doc.font("Helvetica").fontSize(10).fillColor("#2f4a28")
      .text(`Licensed to ${pdfSafe(ownerLabel)}`, 0, 55, {
        width: width * 0.9,
        align: "center",
        lineBreak: false
      });
  }
  doc.restore();
}

/**
 * A3 landscape table containing every numbered column. Rows wrap and pages
 * carry the ApplyEmail brand header, diagonal watermark, license and footer.
 */
export async function buildRecordsPdf(
  records: OutreachRecord[],
  generatedAt: string,
  owner: RecordOwner
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A3",
    layout: "landscape",
    margins: { top: 26, bottom: 34, left: 24, right: 24 },
    bufferPages: true,
    info: {
      Title: "ApplyEmail — Outreach Records (Confidential)",
      Author: "ApplyEmail",
      Subject: `Licensed to ${licensedTo(owner) || "ApplyEmail account"}`,
      Keywords: "ApplyEmail, outreach records, confidential, watermarked"
    }
  });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const tableWidth = right - left;
  const totalWeight = RECORD_COLUMNS.reduce((sum, column) => sum + column.weight, 0);
  const columns: TableColumn[] = RECORD_COLUMNS.map((column) => ({
    ...column,
    width: (column.weight / totalWeight) * tableWidth
  }));
  const bottomLimit = doc.page.height - doc.page.margins.bottom - 18;
  const fontSize = 6.8;
  const headerFontSize = 6.6;
  const cellPad = 2.4;

  const drawHeaderRow = (y: number) => {
    let x = left;
    const headerHeight = 22;
    doc.rect(left, y, tableWidth, headerHeight).fill("#435e3a");
    doc.font("Helvetica-Bold").fontSize(headerFontSize).fillColor("#ffffff");
    for (const column of columns) {
      doc.text(pdfSafe(column.label), x + cellPad, y + 3, {
        width: column.width - cellPad * 2,
        lineGap: 0
      });
      x += column.width;
    }
    return y + headerHeight;
  };

  const startPage = (firstPage: boolean) => {
    if (!firstPage) doc.addPage();
    drawPdfWatermark(doc, owner);
    const top = firstPage ? drawPdfBrand(doc, generatedAt, owner) : doc.page.margins.top + 2;
    if (!firstPage) {
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#435e3a")
        .text("ApplyEmail · Outreach Records (continued)", left, top, { lineBreak: false });
      return top + 14;
    }
    return top + 6;
  };

  let y = startPage(true);
  y = drawHeaderRow(y);

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;
    const values = rowValues(record, index, owner);
    const columnFontSize = (label: string) => (PDF_LONG_TOKEN_COLUMNS.has(label) ? 6.2 : fontSize);
    const heights = values.map((value, columnIndex) => {
      const label = columns[columnIndex]!.label;
      return doc
        .font("Helvetica")
        .fontSize(columnFontSize(label))
        .heightOfString(pdfSafe(pdfDisplayValue(label, value)) || " ", {
          width: columns[columnIndex]!.width - cellPad * 2,
          lineGap: 0
        });
    });
    const rowHeight = Math.max(14, Math.min(120, Math.max(...heights) + cellPad * 2 + 1));

    if (y + rowHeight > bottomLimit) {
      y = startPage(false);
      y = drawHeaderRow(y);
    }

    if (index % 2 === 1) {
      doc.rect(left, y, tableWidth, rowHeight).fill("#faf8f3");
    }

    let x = left;
    for (let columnIndex = 0; columnIndex < columns.length; columnIndex += 1) {
      const column = columns[columnIndex]!;
      const rawValue = values[columnIndex] ?? "";
      const text = pdfSafe(pdfDisplayValue(column.label, rawValue));
      const label = column.label;
      const link = label === "Website" || label === "LinkedIn"
        ? rawValue
        : label === "Email" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawValue)
          ? `mailto:${rawValue}`
          : undefined;
      const options: PDFKit.Mixins.TextOptions = {
        width: column.width - cellPad * 2,
        lineGap: 0
      };
      if (link && /^https?:\/\//i.test(rawValue)) options.link = link;
      else if (link && link.startsWith("mailto:")) options.link = link;
      if (label === "S.No") options.align = "center";
      doc
        .font("Helvetica")
        .fontSize(columnFontSize(label))
        .fillColor("#24211c")
        .text(text || " ", x + cellPad, y + cellPad, options);
      x += column.width;
    }

    // Light cell grid.
    doc.strokeColor("#e5e1d7").lineWidth(0.35);
    let gx = left;
    doc.moveTo(left, y).lineTo(left + tableWidth, y).stroke();
    for (const column of columns) {
      gx += column.width;
      doc.moveTo(gx, y).lineTo(gx, y + rowHeight).stroke();
    }
    doc.moveTo(left, y + rowHeight).lineTo(left + tableWidth, y + rowHeight).stroke();

    y += rowHeight;
  }

  // Footer on every buffered page.
  const range = doc.bufferedPageRange();
  const totalPages = range.count;
  for (let i = 0; i < totalPages; i += 1) {
    doc.switchToPage(range.start + i);
    const marginBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const footerY = doc.page.height - 22;
    doc.strokeColor("#d8d3c7").lineWidth(0.5)
      .moveTo(left, footerY - 4).lineTo(right, footerY - 4).stroke();
    const ownerLabel = licensedTo(owner) || "ApplyEmail account";
    doc.font("Helvetica").fontSize(6.8).fillColor("#6b6656")
      .text(
        `ApplyEmail · Confidential export licensed to ${pdfSafe(ownerLabel)} · Unauthorized copying, sharing or resale prohibited.`,
        left,
        footerY,
        { width: tableWidth - 70, lineBreak: false, ellipsis: true }
      );
    doc.font("Helvetica-Bold").fontSize(6.8).fillColor("#435e3a")
      .text(`Page ${i + 1} of ${totalPages}`, left, footerY, {
        width: tableWidth,
        align: "right",
        lineBreak: false
      });
    doc.page.margins.bottom = marginBottom;
  }

  doc.end();
  return finished;
}
