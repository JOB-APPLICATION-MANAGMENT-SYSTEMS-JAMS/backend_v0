import { all, get, run, tx } from "../core/db";
import { AppError, notFound, validation } from "../core/errors";
import { newId, nowIso } from "../util/id";
import { textPdf, type PdfBlock } from "../lib/simple-pdf";
import { coverLetter } from "../lib/autofill/compose";
import { factsOf, type Ctx } from "../lib/autofill/infer";

/**
 * Files a form asks for. The candidate uploads a résumé once; cover letters are
 * written per job unless they saved their own, and with nothing uploaded a plain
 * résumé is typeset from the profile so the upload box is never left empty.
 */

export const DOCUMENT_KINDS = ["resume", "cover_letter", "transcript", "certificate", "portfolio", "photo", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  rtf: "application/rtf",
  txt: "text/plain",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};
// base64 grows a file by a third and serverless requests stop at 4.5 MB
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_FILES = 12;

export interface DocumentRow {
  id: string;
  kind: DocumentKind;
  filename: string;
  content_type: string;
  size_bytes: number;
  is_default: boolean;
  created_at: string;
}
const COLUMNS = "id, kind, filename, content_type, size_bytes, is_default, created_at";
const shape = (r: any): DocumentRow => ({ ...r, is_default: !!r.is_default });

export const listDocuments = async (userId: string): Promise<DocumentRow[]> =>
  (await all<any>(`SELECT ${COLUMNS} FROM user_documents WHERE user_id = ? ORDER BY kind, is_default DESC, created_at DESC`, userId)).map(shape);

export async function saveDocument(userId: string, input: { kind: DocumentKind; filename: string; content_base64: string }): Promise<DocumentRow> {
  const filename = input.filename.replace(/[\\/\u0000-\u001f"<>|:*?]+/g, " ").trim().slice(0, 160);
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  // the type comes from the extension, never from the caller: these bytes are handed back out later
  const type = TYPES[ext];
  if (!type) throw new AppError("UNSUPPORTED_FILE", 415, "Use a PDF, Word, RTF, text, PNG or JPG file.");
  const bytes = Buffer.from(input.content_base64.replace(/^data:[^,]+,/, ""), "base64");
  if (!bytes.length) throw new AppError("EMPTY_UPLOAD", 400, "That file came through empty. Try again.");
  if (bytes.length > MAX_BYTES) throw new AppError("FILE_TOO_LARGE", 413, "That file is over 3 MB. Export a smaller one and try again.");
  if (ext === "pdf" && !bytes.subarray(0, 1024).includes("%PDF")) throw new AppError("UNSUPPORTED_FILE", 415, "That file is named .pdf but is not a PDF.");

  const count = await get<any>("SELECT count(*) AS n FROM user_documents WHERE user_id = ?", userId);
  if (Number(count?.n ?? 0) >= MAX_FILES) throw validation(`You can keep up to ${MAX_FILES} files. Delete one you no longer use.`);

  const id = newId();
  await tx(async () => {
    await run("UPDATE user_documents SET is_default = 0 WHERE user_id = ? AND kind = ?", userId, input.kind);
    await run(
      `INSERT INTO user_documents (id, user_id, kind, filename, content_type, size_bytes, content_b64, is_default, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      id, userId, input.kind, filename, type, bytes.length, bytes.toString("base64"), nowIso()
    );
  });
  return shape(await get<any>(`SELECT ${COLUMNS} FROM user_documents WHERE id = ?`, id));
}

export async function makeDefault(userId: string, id: string): Promise<DocumentRow> {
  const doc = await get<any>(`SELECT ${COLUMNS} FROM user_documents WHERE id = ? AND user_id = ?`, id, userId);
  if (!doc) throw notFound("Document");
  await run("UPDATE user_documents SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE user_id = ? AND kind = ?", id, userId, doc.kind);
  return { ...shape(doc), is_default: true };
}

export async function deleteDocument(userId: string, id: string) {
  const doc = await get<any>("SELECT kind, is_default FROM user_documents WHERE id = ? AND user_id = ?", id, userId);
  if (!doc) throw notFound("Document");
  await run("DELETE FROM user_documents WHERE id = ? AND user_id = ?", id, userId);
  if (doc.is_default) {
    const next = await get<any>("SELECT id FROM user_documents WHERE user_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1", userId, doc.kind);
    if (next) await run("UPDATE user_documents SET is_default = 1 WHERE id = ?", next.id);
  }
  return { deleted: true };
}

export interface FilePayload {
  filename: string;
  content_type: string;
  content_base64: string;
  source: "saved" | "generated";
}

export async function readDocument(userId: string, id: string): Promise<FilePayload> {
  const row = await get<any>("SELECT filename, content_type, content_b64 FROM user_documents WHERE id = ? AND user_id = ?", id, userId);
  if (!row) throw notFound("Document");
  return { filename: row.filename, content_type: row.content_type, content_base64: row.content_b64, source: "saved" };
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_+|_+$/g, "") || "JAMS";

/** Enough in the profile for a résumé someone would want to send. */
export const canTypesetResume = (ctx: Ctx): boolean => !!ctx.identity.full_name && (ctx.experiences.length > 0 || (ctx.education.length > 0 && ctx.skills.length > 0));

function resumeBlocks(ctx: Ctx): PdfBlock[] {
  const id = ctx.identity;
  const f = factsOf(ctx);
  const dates = (a?: string | null, b?: string | null) => [a, b || (a ? "Present" : "")].filter(Boolean).join(" - ");
  const out: PdfBlock[] = [
    { text: id.full_name, bold: true, size: 20 },
    ...(f.headline ? [{ text: f.headline, size: 12.5 }] : []),
    { text: [id.email, id.phone, f.place, id.links?.linkedin, id.links?.github, id.links?.website].filter(Boolean).join("  |  "), size: 10, gap: 3 },
  ];
  const heading = (text: string) => out.push({ text, bold: true, size: 13, gap: 14 });
  if (f.pitch) {
    heading("Summary");
    out.push({ text: f.pitch, size: 11, gap: 2 });
  }
  if (ctx.experiences.length) heading("Experience");
  for (const e of ctx.experiences) {
    out.push({ text: [e.title, e.company].filter(Boolean).join(", "), bold: true, size: 11, gap: 5 });
    const meta = [dates(e.start_date, e.end_date), e.location].filter(Boolean).join("  |  ");
    if (meta) out.push({ text: meta, size: 10 });
    for (const b of e.bullets) out.push({ text: b, bullet: true, size: 11, gap: 1 });
  }
  if (ctx.education.length) heading("Education");
  for (const e of ctx.education) {
    out.push({ text: e.school, bold: true, size: 11, gap: 5 });
    out.push({ text: [[e.degree, e.field].filter(Boolean).join(", "), dates(e.start_date, e.end_date)].filter(Boolean).join("  |  "), size: 11 });
  }
  if (ctx.skills.length) {
    heading("Skills");
    out.push({ text: ctx.skills.map((s) => s.name).join(", "), size: 11, gap: 2 });
  }
  return out;
}

/** The file for one upload box: the saved default, else one made for this job. */
export async function fileFor(userId: string, kind: DocumentKind, ctx: Ctx): Promise<FilePayload> {
  const own = await get<any>("SELECT id FROM user_documents WHERE user_id = ? AND kind = ? ORDER BY is_default DESC, created_at DESC LIMIT 1", userId, kind);
  if (own) return readDocument(userId, own.id);
  const name = ctx.identity.full_name || "";
  if (kind === "cover_letter") {
    const contact = [ctx.identity.email, ctx.identity.phone].filter(Boolean).join("  |  ");
    const body = coverLetter(factsOf(ctx)).split("\n\n");
    const pdf = textPdf(`Cover letter, ${name}`, [{ text: name, bold: true, size: 16 }, { text: contact, size: 10.5 }, ...body.map((text, i) => ({ text, gap: i === 0 ? 26 : 10 }))]);
    return { filename: `${safeName(name)}_Cover_Letter${ctx.job.company ? `_${safeName(ctx.job.company)}` : ""}.pdf`, content_type: "application/pdf", content_base64: pdf.toString("base64"), source: "generated" };
  }
  if (kind === "resume" && canTypesetResume(ctx)) {
    return { filename: `${safeName(name)}_Resume.pdf`, content_type: "application/pdf", content_base64: textPdf(`${name}, resume`, resumeBlocks(ctx)).toString("base64"), source: "generated" };
  }
  throw notFound(kind === "resume" ? "Résumé" : "Document");
}
