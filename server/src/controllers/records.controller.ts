import type { RequestHandler } from "express";
import { prisma } from "../config/database.js";
import { readResumeAttachment, ResumeFileUnavailableError } from "../services/resume-storage.service.js";
import {
  buildRecordsCsv,
  buildRecordsDoc,
  buildRecordsPdf,
  listOutreachRecords
} from "../services/records.service.js";

function fileStamp() {
  return new Date().toISOString().slice(0, 10);
}

/** Flat table of every sent email for the All details page. */
export const getRecords: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    res.json(await listOutreachRecords(userId));
  } catch (error) {
    next(error);
  }
};

/** Download the same table as CSV, PDF or Word (.docx). */
export const exportRecords: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const format = String(req.query.format ?? "csv").toLowerCase();
    const { records, owner, generatedAt } = await listOutreachRecords(userId);
    const base = `applyemail-records-${fileStamp()}`;

    if (format === "pdf") {
      const pdf = await buildRecordsPdf(records, generatedAt, owner);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="${base}.pdf"`);
      res.setHeader("Content-Length", String(pdf.length));
      res.send(pdf);
      return;
    }

    if (format === "doc" || format === "word" || format === "docx") {
      const doc = await buildRecordsDoc(records, generatedAt, owner);
      res.setHeader(
        "Content-Type",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      );
      res.setHeader("Content-Disposition", `attachment; filename="${base}.docx"`);
      res.setHeader("Content-Length", String(doc.length));
      res.send(doc);
      return;
    }

    if (format !== "csv") {
      res.status(400).json({ error: "Choose CSV, PDF or Word." });
      return;
    }

    const csv = buildRecordsCsv(records, owner);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${base}.csv"`);
    res.send(csv);
  } catch (error) {
    next(error);
  }
};

/** Download the resume file that was attached to outreach emails. */
export const downloadResumeFile: RequestHandler = async (req, res, next) => {
  try {
    const userId = req.session.userId;
    if (!userId) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    const resume = await prisma.resume.findUnique({
      where: { userId },
      select: { fileName: true, filePath: true, chunks: true }
    });
    if (!resume) {
      res.status(404).json({ error: "Upload a resume first." });
      return;
    }
    const attachment = await readResumeAttachment(resume);
    if (!attachment) {
      res.status(404).json({ error: "The resume file could not be read. Upload it again in Settings." });
      return;
    }
    res.setHeader("Content-Type", attachment.mimeType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${attachment.filename.replace(/["\r\n]/g, "")}"`
    );
    res.send(Buffer.isBuffer(attachment.content) ? attachment.content : Buffer.from(attachment.content));
  } catch (error) {
    if (error instanceof ResumeFileUnavailableError) {
      res.status(404).json({ error: error.message });
      return;
    }
    next(error);
  }
};
