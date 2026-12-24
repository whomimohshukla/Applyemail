import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

type ResumeStorage = typeof import("../src/services/resume-storage.service.js");

let root = "";
let sharedResumes = "";
let storage: ResumeStorage;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "applyemail-resume-"));
  const sharedUploads = path.join(root, "shared", "uploads");
  sharedResumes = path.join(sharedUploads, "resumes");
  await fs.mkdir(sharedResumes, { recursive: true });
  const releaseUploads = path.join(root, "releases", "abc", "server", "uploads");
  await fs.mkdir(path.dirname(releaseUploads), { recursive: true });
  await fs.symlink(sharedUploads, releaseUploads, "dir");
  process.env.RESUME_UPLOAD_DIR = path.join(releaseUploads, "resumes");
  storage = await import("../src/services/resume-storage.service.js");
});

after(async () => {
  if (root) await fs.rm(root, { recursive: true, force: true });
});

test("saveResumeFile stores a canonical shared path and reads back the original PDF", async () => {
  const pdf = Buffer.from("%PDF-1.4\noriginal resume bytes\n");
  const savedPath = await storage.saveResumeFile(
    "user-pdf",
    "Mimoh_Shukla_FullStack_AI_Eng.pdf",
    pdf
  );

  assert.equal(savedPath, path.join(sharedResumes, "user-pdf.pdf"));
  assert.equal(await fs.realpath(savedPath), savedPath);
  assert.equal(await storage.hasReadableResumeFile({ filePath: savedPath }), true);

  const attachment = await storage.readResumeAttachment({
    fileName: "Mimoh_Shukla_FullStack_AI_Eng.pdf",
    filePath: savedPath,
    chunks: ["Converted plain text that must not replace the PDF."]
  });

  assert.equal(attachment?.filename, "Mimoh_Shukla_FullStack_AI_Eng.pdf");
  assert.equal(attachment?.mimeType, "application/pdf");
  assert.deepEqual(attachment?.content, pdf);
});

test("readResumeAttachment finds an original file when the stored path points at a stale release", async () => {
  const pdf = Buffer.from("%PDF-1.4\nstale release path fixture\n");
  const savedPath = await storage.saveResumeFile(
    "user-stale",
    "Mimoh_Shukla_FullStack_AI_Eng.pdf",
    pdf
  );
  const stalePath = `/var/www/applyemail/releases/pruned-release/server/uploads/resumes/${path.basename(savedPath)}`;

  const attachment = await storage.readResumeAttachment({
    fileName: "Mimoh_Shukla_FullStack_AI_Eng.pdf",
    filePath: stalePath,
    chunks: ["Converted plain text."]
  });

  assert.equal(attachment?.filename, "Mimoh_Shukla_FullStack_AI_Eng.pdf");
  assert.equal(attachment?.mimeType, "application/pdf");
  assert.deepEqual(attachment?.content, pdf);
});

test("readResumeAttachment refuses to silently send .txt when the recorded original is missing", async () => {
  await assert.rejects(
    () => storage.readResumeAttachment({
      fileName: "Mimoh_Shukla_FullStack_AI_Eng.pdf",
      filePath: "/missing/server/uploads/resumes/missing-user.pdf",
      chunks: ["Converted plain text that used to be sent as a .txt attachment."]
    }),
    (error: unknown) => {
      assert.ok(error instanceof storage.ResumeFileUnavailableError);
      assert.match(error.message, /Upload your resume again in Settings/i);
      return true;
    }
  );
  assert.equal(
    await storage.hasReadableResumeFile({ filePath: "/missing/server/uploads/resumes/missing-user.pdf" }),
    false
  );
});

test("legacy resumes with no recorded original file still fall back to extracted text", async () => {
  const attachment = await storage.readResumeAttachment({
    fileName: "Legacy_Resume.pdf",
    filePath: null,
    chunks: ["Legacy extracted resume text."]
  });

  assert.equal(attachment?.filename, "Legacy_Resume.txt");
  assert.equal(attachment?.mimeType, "text/plain; charset=utf-8");
  assert.equal(attachment?.content.toString("utf8"), "Legacy extracted resume text.");
});
