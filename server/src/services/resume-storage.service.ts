import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const defaultResumeDirectory = fileURLToPath(new URL("../../uploads/resumes", import.meta.url));
const resumeDirectory = process.env.RESUME_UPLOAD_DIR
  ? path.resolve(process.env.RESUME_UPLOAD_DIR)
  : defaultResumeDirectory;

export class ResumeFileUnavailableError extends Error {
  constructor(
    message = "Your original resume file could not be read from storage. Upload your resume again in Settings before sending."
  ) {
    super(message);
    this.name = "ResumeFileUnavailableError";
  }
}

export function resumeMimeType(fileName: string) {
  return /\.pdf$/i.test(fileName)
    ? "application/pdf"
    : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
}

export async function saveResumeFile(userId: string, fileName: string, content: Buffer) {
  await fs.mkdir(resumeDirectory, { recursive: true });
  const extension = path.extname(fileName).toLowerCase() || ".pdf";
  const filePath = path.join(resumeDirectory, `${userId}${extension}`);
  await fs.writeFile(filePath, content);
  // Store the canonical path. In production uploads live behind a symlink to
  // the shared uploads directory; resolving it keeps the saved path readable
  // even after older release directories are pruned.
  return fs.realpath(filePath);
}

export async function deleteResumeFile(filePath: string) {
  await fs.rm(filePath, { force: true });
}

function resumeAttachmentPaths(filePath: string) {
  const candidates = [path.resolve(filePath)];
  const baseName = path.basename(filePath);
  if (baseName) {
    // Older uploads stored a release-specific or dev-machine absolute path.
    // The bytes themselves live in the current uploads directory under the
    // same file name, so try that location too.
    candidates.push(path.join(resumeDirectory, baseName));
  }
  return [...new Set(candidates)];
}

export async function hasReadableResumeFile(resume: { filePath: string | null }) {
  if (!resume.filePath) return false;
  for (const candidate of resumeAttachmentPaths(resume.filePath)) {
    try {
      await fs.access(candidate);
      return true;
    } catch {
      // Try the next location.
    }
  }
  return false;
}

/**
 * Return the user's original resume as an attachment. Older uploads only
 * stored extracted text, so fall back to a plain-text resume only when no
 * original file was ever recorded. If an original file was recorded but is
 * no longer readable, fail instead of silently sending converted text.
 */
export async function readResumeAttachment(resume: {
  fileName: string;
  filePath: string | null;
  chunks: unknown;
}) {
  if (resume.filePath) {
    const candidates = resumeAttachmentPaths(resume.filePath);
    let lastError: unknown;
    for (const candidate of candidates) {
      try {
        const content = await fs.readFile(candidate);
        return {
          filename: resume.fileName,
          content,
          mimeType: resumeMimeType(resume.fileName)
        };
      } catch (error) {
        lastError = error;
      }
    }
    console.error("Could not read the saved resume file.", { candidates, error: lastError });
    throw new ResumeFileUnavailableError();
  }

  const text = Array.isArray(resume.chunks) && typeof resume.chunks[0] === "string"
    ? resume.chunks[0]
    : null;
  if (!text) return null;

  const baseName = resume.fileName.replace(/\.[^.]+$/, "") || "resume";
  return {
    filename: `${baseName}.txt`,
    content: Buffer.from(text, "utf8"),
    mimeType: "text/plain; charset=utf-8"
  };
}
