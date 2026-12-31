import { Router } from "express";
import { z } from "zod";
import { ok } from "../core/envelope";
import { rateLimit } from "../core/middleware";
import { requireAuth, type AuthedRequest } from "../core/security";
import * as autofill from "../services/autofill.service";
import * as plan from "../services/autofill-plan.service";
import * as documents from "../services/documents.service";
import { parseResume } from "../services/resume-import.service";

/** Everything the browser extension and the /autofill page talk to (Express 5 forwards rejections). */
export const autofillRouter = Router();
autofillRouter.use(requireAuth);

const text = (max: number) => z.string().max(max);
const fieldSchema = z.object({
  name: text(300).optional(),
  id: text(300).optional(),
  label: text(2000).optional(),
  autocomplete: text(100).optional(),
  placeholder: text(500).optional(),
  type: text(40).optional(),
  section: text(300).optional(),
  options: z.array(text(400)).max(6000).optional(),
  required: z.boolean().optional(),
  maxlength: z.number().int().positive().max(100_000).optional(),
  accept: text(300).optional(),
});
const jobSchema = z.object({
  title: text(300).optional(),
  company: text(200).optional(),
  location: text(300).optional(),
  url: text(2000).optional(),
  description: text(12_000).optional(),
  salary_text: text(200).optional(),
  source: text(80).optional(),
});
const host = text(255).default("unknown");

autofillRouter.get("/schema", async (req: AuthedRequest, res) => {
  ok(res, "Autofill schema", await autofill.autofillSchema(req.userId!));
});

/** Strict matching only: nothing is guessed (extension 0.3 and older). */
autofillRouter.post("/match", async (req: AuthedRequest, res) => {
  const body = z.object({ host, fields: z.array(fieldSchema).max(400) }).parse(req.body);
  ok(res, "Field mappings", await autofill.matchFields(req.userId!, body.host, body.fields));
});

autofillRouter.post("/confirm", async (req: AuthedRequest, res) => {
  const body = z.object({ host, field_signature: text(600), profile_key: text(120) }).parse(req.body);
  ok(res, "Mapping learned", await autofill.confirmMapping(req.userId!, body.host, body.field_signature, body.profile_key));
});

/** Every field on the page in, one decision per field out. */
autofillRouter.post("/plan", async (req: AuthedRequest, res) => {
  const body = z.object({ host, job: jobSchema.optional(), fields: z.array(fieldSchema).max(400) }).parse(req.body);
  ok(res, "Fill plan", await plan.planFill(req.userId!, body));
});

/** The bytes for one upload box. */
autofillRouter.post("/file", async (req: AuthedRequest, res) => {
  const body = z.object({ kind: z.enum(documents.DOCUMENT_KINDS), host, job: jobSchema.optional() }).parse(req.body);
  const ctx = await plan.buildContext(req.userId!, body.host, body.job ?? {});
  ok(res, "File ready", await documents.fileFor(req.userId!, body.kind, ctx));
});

/* saved answers */
autofillRouter.get("/answers", async (req: AuthedRequest, res) => {
  ok(res, "Saved answers", { items: await plan.listAnswers(req.userId!) });
});
autofillRouter.post("/answers", async (req: AuthedRequest, res) => {
  const body = z
    .object({
      host: host.optional(),
      job: jobSchema.optional(),
      answers: z.array(z.object({ question: z.string().trim().min(1).max(2000), answer: z.string().trim().min(1).max(8000), type: text(40).optional(), options: z.array(text(400)).max(3000).optional() })).min(1).max(150),
    })
    .parse(req.body);
  ok(res, "Answers saved", await plan.saveAnswers(req.userId!, body), 201);
});
autofillRouter.put("/answers/:id", async (req: AuthedRequest, res) => {
  const body = z.object({ answer: z.string().trim().min(1).max(8000) }).parse(req.body);
  ok(res, "Answer updated", await plan.updateAnswer(req.userId!, String(req.params.id), body.answer));
});
autofillRouter.delete("/answers/:id", async (req: AuthedRequest, res) => {
  ok(res, "Answer deleted", await plan.deleteAnswer(req.userId!, String(req.params.id)));
});

/* files kept for upload boxes */
const uploads = rateLimit("autofill-upload", 40, 60 * 60_000);
autofillRouter.get("/documents", async (req: AuthedRequest, res) => {
  ok(res, "Documents", { items: await documents.listDocuments(req.userId!) });
});
autofillRouter.post("/documents", uploads, async (req: AuthedRequest, res) => {
  const body = z.object({ kind: z.enum(documents.DOCUMENT_KINDS), filename: z.string().trim().min(1).max(200), content_base64: z.string().min(1).max(6_000_000) }).parse(req.body);
  ok(res, "Document saved", await documents.saveDocument(req.userId!, body), 201);
});
autofillRouter.post("/documents/:id/default", async (req: AuthedRequest, res) => {
  ok(res, "Default changed", await documents.makeDefault(req.userId!, String(req.params.id)));
});
autofillRouter.get("/documents/:id/content", async (req: AuthedRequest, res) => {
  ok(res, "Document", await documents.readDocument(req.userId!, String(req.params.id)));
});
autofillRouter.delete("/documents/:id", async (req: AuthedRequest, res) => {
  ok(res, "Document deleted", await documents.deleteDocument(req.userId!, String(req.params.id)));
});

/** Résumé upload → profile answers (§35): PDF/txt in, reviewed identity out. */
autofillRouter.post("/parse-resume", uploads, async (req: AuthedRequest, res) => {
  const body = z.object({ filename: z.string().min(1).max(200), content_base64: z.string().min(1).max(6_000_000) }).parse(req.body);
  ok(res, "Resume parsed", await parseResume(Buffer.from(body.content_base64, "base64"), body.filename));
});
