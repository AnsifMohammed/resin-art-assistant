import { extname } from "node:path";
import { nanoid } from "nanoid";
import { AppError } from "./errors.ts";

export const MAX_RESUME_BYTES = 10 * 1024 * 1024; // 10 MB

export type ResumeExt = "pdf" | "doc" | "docx";

const ALLOWED_EXTENSIONS = new Set<ResumeExt>(["pdf", "doc", "docx"]);

const CANONICAL_MIME: Record<ResumeExt, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

const ALLOWED_MIMES: Record<ResumeExt, Set<string>> = {
  pdf: new Set(["application/pdf", "application/x-pdf"]),
  doc: new Set(["application/msword", "application/vnd.ms-word", "application/octet-stream"]),
  docx: new Set([
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/zip",
    "application/octet-stream",
  ]),
};

/** Verify file magic bytes match the expected document format. */
function matchesMagicBytes(buf: Buffer, ext: ResumeExt): boolean {
  if (buf.length < 4) return false;
  if (ext === "pdf") {
    // %PDF-
    return buf.subarray(0, 5).toString("ascii") === "%PDF-";
  }
  if (ext === "doc") {
    // OLE2 Compound File header: D0 CF 11 E0 A1 B1 1A E1
    return (
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0 &&
      buf[4] === 0xa1 &&
      buf[5] === 0xb1 &&
      buf[6] === 0x1a &&
      buf[7] === 0xe1
    );
  }
  if (ext === "docx") {
    // OOXML is a ZIP archive starting with PK\x03\x04 (or PK\x05\x06)
    return (
      buf[0] === 0x50 &&
      buf[1] === 0x4b &&
      ((buf[2] === 0x03 && buf[3] === 0x04) || (buf[2] === 0x05 && buf[3] === 0x06))
    );
  }
  return false;
}

/** Never trust client filenames for storage paths or headers. */
export function sanitizeDisplayFilename(raw: string | undefined, ext: ResumeExt): string {
  const base = (raw ?? "")
    .split(/[/\\]/)
    .pop()
    ?.replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "")
    .replace(/\.\.+/g, ".")
    .trim();
  if (!base) return `candidate-resume.${ext}`;
  const cleaned = base.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 100);
  if (!cleaned) return `candidate-resume.${ext}`;
  return cleaned.toLowerCase().endsWith(`.${ext}`) ? cleaned : `${cleaned}.${ext}`;
}

export interface ValidatedResume {
  ext: ResumeExt;
  mimeType: string;
  displayName: string;
  storageFilename: string;
  sizeBytes: number;
}

export function validateResumeFile(opts: {
  filename: string | undefined;
  mimetype: string | undefined;
  buffer: Buffer;
  truncated?: boolean;
}): ValidatedResume {
  if (opts.truncated || opts.buffer.length > MAX_RESUME_BYTES) {
    throw new AppError(413, "Resume file exceeds the 10 MB size limit", "FILE_TOO_LARGE");
  }
  if (opts.buffer.length === 0) {
    throw new AppError(400, "Uploaded resume file is empty", "VALIDATION_ERROR");
  }

  const rawExt = extname(opts.filename ?? "").replace(/^\./, "").toLowerCase();
  let ext: ResumeExt | null = ALLOWED_EXTENSIONS.has(rawExt as ResumeExt)
    ? (rawExt as ResumeExt)
    : null;

  const mime = (opts.mimetype ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (!ext) {
    if (mime === "application/pdf") ext = "pdf";
    else if (mime === "application/msword") ext = "doc";
    else if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") ext = "docx";
  }

  if (!ext) {
    throw new AppError(
      400,
      "Unsupported file type. Only PDF, DOC, and DOCX files are allowed.",
      "INVALID_FILE_TYPE",
    );
  }

  if (mime && !ALLOWED_MIMES[ext].has(mime)) {
    throw new AppError(
      400,
      `File MIME type (${mime}) does not match .${ext} resume format.`,
      "INVALID_FILE_TYPE",
    );
  }

  if (!matchesMagicBytes(opts.buffer, ext)) {
    throw new AppError(
      400,
      `File content does not match a valid .${ext.toUpperCase()} document.`,
      "INVALID_FILE_SIGNATURE",
    );
  }

  return {
    ext,
    mimeType: CANONICAL_MIME[ext],
    displayName: sanitizeDisplayFilename(opts.filename, ext),
    storageFilename: `resume-${nanoid(16)}.${ext}`,
    sizeBytes: opts.buffer.length,
  };
}
