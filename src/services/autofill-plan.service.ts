import { all, get, run, parseJson } from "../core/db";
import { notFound, validation } from "../core/errors";
import { newId, nowIso } from "../util/id";
import { getProfile, updateProfile } from "./profile.service";
import { canTypesetResume, listDocuments, type DocumentKind } from "./documents.service";
import { countryIn, plain } from "../lib/autofill/countries";
import { fit, fromTemplate, toTemplate, type JobContext } from "../lib/autofill/compose";
import { intentOf, isBlocked, questionKey, scopedIntent, type FormField } from "../lib/autofill/intents";
import { formatWhen, guessAnything, inferIntent, parseWhen, type Answer, type Ctx } from "../lib/autofill/infer";
import { isPlaceholder, meaningOf, numbersIn, pickOption } from "../lib/autofill/options";

/**
 * The plan for one page: every field in, one decision per field out.
 *
 *   saved answer → own pre-written answer → profile/intent → best guess → ask
 *
 * The extension only carries the plan out, so better rules ship with the API
 * instead of waiting for people to reinstall.
 */

export interface PlannedFill {
  field_index: number;
  key: string;
  question: string;
  intent: string | null;
  value: string;
  /** other phrasings to look for when a dropdown only loads its options on typing */
  candidates: string[];
  /** which of the field's options to choose; empty for typed answers */
  option_indexes: number[];
  confidence: number;
  method: "saved" | "profile" | "inferred" | "guess" | "written" | "document";
  reason: string;
  /** worth a look before applying */
  review: boolean;
  /** makes sense to remember for next time */
  saveable: boolean;
}

export interface OpenQuestion {
  field_index: number;
  question: string;
  intent: string | null;
  reason: string;
  required: boolean;
}

/** One answer serves every wording of these, so they are looked up by intent too. */
const BY_INTENT = new Set([
  "veteran", "disability", "race", "hispanic", "transgender", "orientation", "pronouns", "gender", "salutation", "marital_status", "religion", "accommodation",
  "work_auth", "sponsorship", "visa_type", "citizenship", "criminal", "terminated", "non_compete", "conflict", "background_check", "drug_test", "security_clearance",
  "over_18", "place_of_birth", "next_of_kin", "notice_period", "start_date", "employment_type", "relocation", "travel", "work_mode", "remote_ready", "onsite", "shifts", "physical", "drivers_license", "own_car", "nysc",
  "english_level", "weakness", "strength", "leaving", "why_company", "why_role", "about_you", "cover_letter", "hobbies", "certifications", "contact_method", "state_of_origin", "lga", "employment_gap",
]);

/** True today and wrong tomorrow, or only true of this one employer. */
const NOT_SAVEABLE = new Set(["signature", "signature_date", "applying_for", "previously_applied", "previously_worked", "consent", "consent_future", "consent_marketing", "work_location", "salary_currency", "phone_country_code", "phone_extension", "street2", "age"]);

/** Facts that belong on the profile itself, so the site shows and edits them. */
const PROFILE_KEY: Record<string, string> = {
  phone: "phone", street: "street", city: "city", state: "state", country: "country", zip: "zip", location: "location", nationality: "nationality", date_of_birth: "date_of_birth", gender: "gender", marital_status: "marital_status", religion: "religion", middle_name: "middle_name", preferred_name: "preferred_name", pronouns: "pronouns", salutation: "salutation",
  notice_period: "notice_period", salary_expectation: "salary_expectation", current_salary: "current_salary", heard_about: "heard_about", school: "school", degree: "degree", field_of_study: "field_of_study", degree_class: "grade", gpa: "cgpa", nysc: "nysc", state_of_origin: "state_of_origin", lga: "lga", languages: "languages", english_level: "english_level",
  drivers_license: "drivers_license", race: "race", veteran: "veteran", disability: "disability", hispanic: "hispanic", hobbies: "hobbies", certifications: "other_qualifications", place_of_birth: "place_of_birth", headline: "headline",
  linkedin: "links.linkedin", github: "links.github", website: "links.website", twitter: "links.twitter", facebook: "links.facebook",
};

const FILE_KIND: Record<string, DocumentKind> = { file_resume: "resume", file_cover_letter: "cover_letter", file_transcript: "transcript", file_certificate: "certificate", file_photo: "photo", file_portfolio: "portfolio", file_other: "other" };

const TLD: Record<string, string> = { ng: "NG", gh: "GH", ke: "KE", za: "ZA", uk: "GB", ca: "CA", au: "AU", ie: "IE", in: "IN", de: "DE", fr: "FR", nl: "NL", ae: "AE" };

export async function buildContext(userId: string, host: string, job: JobContext, fields: FormField[] = []): Promise<Ctx> {
  const p = await getProfile(userId);
  const identity: any = p.identity;
  const company = plain(job.company ?? "");
  const earlier = company
    ? await get<any>("SELECT id FROM applications WHERE user_id = ? AND lower(company_name) = ? AND status <> 'saved' LIMIT 1", userId, String(job.company).trim().toLowerCase())
    : undefined;
  return {
    identity,
    prefs: p.prefs,
    skills: p.skills as Ctx["skills"],
    experiences: p.experiences as Ctx["experiences"],
    education: p.education as Ctx["education"],
    job,
    today: new Date(),
    home: countryIn(identity.country) ?? countryIn(identity.location) ?? countryIn(identity.city) ?? countryIn(identity.nationality) ?? (/^\+?234/.test(String(identity.phone ?? "").replace(/\s/g, "")) ? "NG" : null),
    // the posting itself, else a country the form keeps asking about ("Are you a Singapore citizen?")
    jobCountry: countryIn(job.location) ?? countryIn(job.title) ?? countryIn(fields.filter((f) => /^(work_auth|sponsorship|citizenship|located_in)$/.test(intentOf(f) ?? "")).map((f) => f.label).join(" ")) ?? TLD[host.split(":")[0].split(".").pop() ?? ""] ?? null,
    appliedBefore: !!earlier,
    splitPhone: fields.some((f) => intentOf(f) === "phone_country_code"),
  };
}

interface SavedRow {
  id: string;
  question_key: string;
  intent: string | null;
  answer: string;
}

/** Country-scoped facts are keyed by the country, everything else by the wording. */
const storeKey = (question: string, scoped: string | null, job: JobContext) => (scoped?.includes(":") ? scoped : questionKey(toTemplate(question, job)));

const label = (f: FormField) => (f.label || f.placeholder || f.name || f.id || "Unnamed field").replace(/\s+/g, " ").trim().slice(0, 300);

/** Turn an answer into something this control can hold, or null when it cannot. */
function fitToField(f: FormField, a: Extract<Answer, { kind: "answer" }>): { value: string; option_indexes: number[] } | null {
  const options = f.options ?? [];
  if (f.type === "checkboxes" && options.length) {
    const wanted = (a as any).multi?.length ? ((a as any).multi as string[]) : a.value.split(/\n|, /);
    const hits = new Set<number>();
    for (const w of wanted) {
      const i = pickOption(options, [w]);
      if (i >= 0) hits.add(i);
    }
    if (!hits.size) {
      const i = pickOption(options, a.candidates);
      if (i >= 0) hits.add(i);
    }
    return hits.size ? { value: [...hits].map((i) => options[i]).join(", "), option_indexes: [...hits] } : null;
  }
  if (f.type === "checkbox") {
    const m = meaningOf(a.value) ?? (plain(a.value) && plain(f.label ?? "").includes(plain(a.value)) ? "yes" : null);
    return m === "yes" || m === "no" ? { value: m === "yes" ? "Yes" : "No", option_indexes: [] } : null;
  }
  if (options.filter((o) => !isPlaceholder(o)).length) {
    const i = pickOption(options, a.candidates);
    return i >= 0 ? { value: options[i], option_indexes: [i] } : null;
  }
  if (f.type === "radio") return null;
  let value = a.value;
  if (f.type === "number") {
    const n = numbersIn(value)[0];
    return n == null ? null : { value: String(n), option_indexes: [] };
  }
  if (f.type === "date" || f.type === "month") {
    const w = parseWhen(value);
    return w ? { value: formatWhen(w, f, { jobCountry: null }), option_indexes: [] } : null;
  }
  if (f.type === "url" && !/^https?:\/\//i.test(value)) value = `https://${value.replace(/^\/+/, "")}`;
  if (f.type === "text" && value.includes("\n")) value = value.replace(/\s*\n+\s*/g, " ");
  return { value: fit(value, f.maxlength), option_indexes: [] };
}

export async function planFill(userId: string, input: { host: string; job?: JobContext; fields: FormField[] }) {
  const job = input.job ?? {};
  const [ctx, rows, docs, profileRow] = await Promise.all([
    buildContext(userId, input.host, job, input.fields),
    all<SavedRow>("SELECT id, question_key, intent, answer FROM autofill_answers WHERE user_id = ? ORDER BY updated_at", userId),
    listDocuments(userId),
    get<any>("SELECT aliases FROM profiles WHERE user_id = ?", userId),
  ]);
  const byKey = new Map(rows.map((r) => [r.question_key, r.answer]));
  const byIntent = new Map(rows.filter((r) => r.intent).map((r) => [r.intent!, r.answer]));
  const own = (Array.isArray(ctx.identity.autofill_answers) ? ctx.identity.autofill_answers : [])
    .map((a: any) => ({ match: plain(String(a?.match ?? "")), answer: String(a?.answer ?? "").trim() }))
    .filter((a: { match: string; answer: string }) => a.match.length >= 6 && a.answer);
  // phrasings the candidate taught the profile page: "reach me at" → identity.email
  const aliases = Object.entries(parseJson<Record<string, string[]>>(profileRow?.aliases, {})).flatMap(([key, list]) => (Array.isArray(list) ? list : []).map((a) => ({ key: key.replace(/^identity\./, ""), phrase: plain(a) })));

  const mappings: PlannedFill[] = [];
  const needs_you: OpenQuestion[] = [];
  const skipped: { field_index: number; field: string; reason: string }[] = [];

  input.fields.forEach((f, field_index) => {
    const question = label(f);
    if (isBlocked(f)) return void skipped.push({ field_index, field: question, reason: "Sensitive, never filled" });
    const intent = intentOf(f);

    if (f.type === "file") {
      const kind = FILE_KIND[intent ?? "file_other"] ?? "other";
      const doc = docs.find((d) => d.kind === kind);
      const make = !doc && (kind === "cover_letter" || (kind === "resume" && canTypesetResume(ctx)));
      if (doc || make) {
        mappings.push({
          field_index, key: `document.${kind}`, question, intent, value: doc?.filename ?? (kind === "resume" ? "Résumé from your profile" : "Cover letter for this job"), candidates: [], option_indexes: [],
          confidence: doc ? 0.97 : 0.6, method: "document", reason: doc ? "Your saved file" : kind === "resume" ? "Typeset from your profile. Upload your own CV to JAMS to use that instead" : "Written for this job from your profile", review: !doc, saveable: false,
        });
      } else if (f.required) needs_you.push({ field_index, question, intent, reason: "Choose the file once and JAMS will attach it next time", required: true });
      else skipped.push({ field_index, field: question, reason: "Optional file, none saved" });
      return;
    }

    const scoped = intent ? scopedIntent(intent, f, ctx.jobCountry) : null;
    const base = { field_index, question, intent: scoped, saveable: !NOT_SAVEABLE.has(intent ?? "") };
    const place = (a: Extract<Answer, { kind: "answer" }>, method: PlannedFill["method"], key: string): boolean => {
      const put = fitToField(f, a);
      if (!put) return false;
      const review = method === "guess" || method === "written" || a.confidence < 0.85;
      mappings.push({ ...base, ...put, key, candidates: a.candidates.slice(0, 12), confidence: a.confidence, method, reason: a.reason, review, saveable: base.saveable && method !== "saved" && method !== "profile" });
      return true;
    };
    const literal = (value: string, reason: string): Extract<Answer, { kind: "answer" }> => ({ kind: "answer", value: fromTemplate(value, job), candidates: [fromTemplate(value, job)], confidence: 0.97, source: "profile", reason });

    // 1. approved before, for this wording and then for this meaning
    const exact = byKey.get(storeKey(f.label ?? "", scoped, job));
    if (exact && place(literal(exact, "Your saved answer"), "saved", "saved.answer")) return;
    const q = plain(f.label ?? "");
    const mine = own.find((a: { match: string }) => q.includes(a.match));
    if (mine && place(literal(mine.answer, "Your saved answer"), "saved", "custom.answer")) return;
    const same = scoped && BY_INTENT.has(intent!) ? byIntent.get(scoped) : undefined;
    if (same && place(literal(same, "Your saved answer to a similar question"), "saved", "saved.answer")) return;

    // 2. what the question means, answered from the profile
    const taught = aliases.find((a) => a.phrase.length >= 4 && (q === a.phrase || ` ${q} `.includes(` ${a.phrase} `)))?.key;
    const effective = taught && !intent ? (Object.keys(PROFILE_KEY).find((k) => PROFILE_KEY[k] === taught) ?? taught) : intent;
    let open: OpenQuestion | null = null;
    if (effective) {
      const a = inferIntent(effective, f, ctx);
      if (a?.kind === "answer") {
        if (place(a, a.source, `identity.${effective}`)) return;
        // the form offers nothing that says what the profile says
        const other = pickOption(f.options ?? [], ["Other", "Not listed", "None of the above", "Not applicable", "N/A"]);
        if (other >= 0) return void mappings.push({ ...base, key: `identity.${effective}`, value: f.options![other], candidates: [], option_indexes: [other], confidence: 0.5, method: "guess", reason: `"${a.value.slice(0, 60)}" is not one of the choices`, review: true, saveable: base.saveable });
        if (f.type === "checkbox") return void skipped.push({ field_index, field: question, reason: "Optional box, left unticked" });
        open = { field_index, question, intent: scoped, reason: `None of the choices match "${a.value.slice(0, 60)}"`, required: !!f.required };
      } else if (a?.kind === "ask") open = { field_index, question, intent: scoped, reason: a.reason, required: !!f.required };
      else if (a?.kind === "blank") return void skipped.push({ field_index, field: question, reason: a.reason });
      else if (PROFILE_KEY[effective] || ["employer", "job_title", "email", "full_name", "first_name", "last_name"].includes(effective)) {
        if (f.required) open = { field_index, question, intent: scoped, reason: "Not in your profile yet. Answer once and JAMS will remember it", required: true };
        else return void skipped.push({ field_index, field: question, reason: "Not in your profile yet" });
      }
    }
    if (open) return void needs_you.push(open);

    // 3. nothing recognised: the most sensible attempt, clearly marked
    const g = guessAnything(f, ctx);
    if (g.kind === "answer" && place(g, g.source, "guess")) return;
    if (g.kind === "blank") return void skipped.push({ field_index, field: question, reason: g.reason });
    needs_you.push({ field_index, question, intent: scoped, reason: g.kind === "ask" ? g.reason : "JAMS could not match a choice here", required: !!f.required });
  });

  return { mappings, needs_you, skipped };
}

/* ---------------------------------------------------------- saved answers */

export interface AnswerInput {
  question: string;
  answer: string;
  type?: string;
  options?: string[];
}

/** "Yes, save these": facts go to the profile, everything else to the answer bank. */
export async function saveAnswers(userId: string, input: { host?: string; job?: JobContext; answers: AnswerInput[] }) {
  const job = input.job ?? {};
  const jobCountry = countryIn(job.location) ?? TLD[(input.host ?? "").split(":")[0].split(".").pop() ?? ""] ?? null;
  const identity: any = (await getProfile(userId)).identity;
  const patch: any = {};
  let answers = 0;
  let profile = 0;

  for (const a of input.answers) {
    const f: FormField = { label: a.question, type: a.type, options: a.options };
    const answer = a.answer.trim();
    if (!answer || isBlocked(f) || a.type === "file") continue;
    const intent = intentOf(f);
    if (intent && NOT_SAVEABLE.has(intent)) continue;
    const key = intent ? PROFILE_KEY[intent] : undefined;
    const isRef = intent === "referee";
    if (key && !isRef) {
      if (key.startsWith("links.")) patch.links = { ...(patch.links ?? identity.links ?? {}), [key.slice(6)]: answer };
      else patch[key] = answer;
      profile++;
      continue;
    }
    const scoped = intent ? scopedIntent(intent, f, jobCountry) : null;
    const question_key = storeKey(a.question, scoped, job);
    if (!question_key) continue;
    const now = nowIso();
    await run(
      `INSERT INTO autofill_answers (id, user_id, question_key, intent, question, answer, host, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, question_key) DO UPDATE SET intent = excluded.intent, question = excluded.question, answer = excluded.answer, host = excluded.host, updated_at = excluded.updated_at`,
      newId(), userId, question_key, scoped && BY_INTENT.has(intent!) ? scoped : null, toTemplate(a.question.trim(), job), toTemplate(answer, job), input.host ?? null, now, now
    );
    answers++;
  }
  if (Object.keys(patch).length) await updateProfile(userId, { identity: patch });
  return { saved: answers + profile, answers, profile };
}

export const listAnswers = (userId: string) => all<any>("SELECT id, question, answer, intent, host, updated_at FROM autofill_answers WHERE user_id = ? ORDER BY updated_at DESC LIMIT 500", userId);

export async function updateAnswer(userId: string, id: string, answer: string) {
  if (!answer.trim()) throw validation("An answer cannot be empty. Delete it instead.");
  const n = await run("UPDATE autofill_answers SET answer = ?, updated_at = ? WHERE id = ? AND user_id = ?", answer.trim(), nowIso(), id, userId);
  if (!n) throw notFound("Answer");
  return get<any>("SELECT id, question, answer, intent, host, updated_at FROM autofill_answers WHERE id = ?", id);
}

export async function deleteAnswer(userId: string, id: string) {
  const n = await run("DELETE FROM autofill_answers WHERE id = ? AND user_id = ?", id, userId);
  if (!n) throw notFound("Answer");
  return { deleted: true };
}
