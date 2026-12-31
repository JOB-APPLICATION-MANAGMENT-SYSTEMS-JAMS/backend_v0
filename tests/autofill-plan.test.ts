import "./setup";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import { intentOf, isBlocked } from "../src/lib/autofill/intents";
import { meaningOf, pickOption, pickRange } from "../src/lib/autofill/options";
import { countryIn, splitPhone } from "../src/lib/autofill/countries";
import { parseWhen } from "../src/lib/autofill/infer";
import { textPdf } from "../src/lib/simple-pdf";

let server: Server;
let base: string;
let token: string;

async function api(path: string, opts: { method?: string; body?: any; token?: string } = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method: opts.method ?? "GET",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.token ?? token}` },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}
async function signUp(email: string) {
  const reg = await api("/auth/register", { method: "POST", body: { email, password: "password123", first_name: "Tobi", last_name: "Adeyemi" }, token: "" });
  await api("/auth/verify-email", { method: "POST", body: { token: reg.json.data.verification_token }, token: "" });
  const login = await api("/auth/login", { method: "POST", body: { email, password: "password123" }, token: "" });
  return login.json.data.access_token as string;
}

before(async () => {
  const { createApp } = await import("../src/app");
  await new Promise<void>((r) => {
    server = createApp().listen(0, () => r());
  });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
  token = await signUp(`plan-${Date.now()}@test.local`);
  const put = await api("/profile", {
    method: "PUT",
    body: {
      identity: { headline: "Frontend Developer", phone: "+2348012345678", location: "Lagos, Nigeria", date_of_birth: "2004-05-14", links: { linkedin: "https://linkedin.com/in/tobi" } },
      skills: [{ name: "React", years: 3 }, { name: "TypeScript", years: 2 }, { name: "Node.js" }],
      experiences: [{ company: "Paystall", title: "Frontend Developer", start_date: "2023-01", end_date: null, bullets: ["Rebuilt the checkout page in React and cut load time by 40%"] }],
      education: [{ school: "University of Lagos", degree: "B.Sc.", field: "Computer Science", start_date: "2020", end_date: "2024" }],
    },
  });
  assert.equal(put.status, 200);
});
after(() => server?.close());

const YN = ["Select...", "Yes", "No"];
const plan = async (fields: any[], job: any = {}, host = "boards.greenhouse.io") => {
  const res = await api("/autofill/plan", { method: "POST", body: { host, job, fields } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const at = new Map<number, any>(res.json.data.mappings.map((m: any) => [m.field_index, m]));
  return { ...res.json.data, at };
};

test("questions resolve to what they mean, not to a shared word", () => {
  const cases: [string, string | null][] = [
    ["First Name *", "first_name"], ["Legal last name", "last_name"], ["Email address", "email"], ["Referee email 2", "referee"],
    ["Are you legally authorized to work in the United States?", "work_auth"],
    ["Will you now or in the future require sponsorship for employment visa status (e.g. H-1B)?", "sponsorship"],
    ["Are you authorized to work in the UK without visa sponsorship?", "work_auth"],
    ["How many years of experience do you have with React?", "years_experience"],
    ["What is your highest level of education completed?", "education_level"],
    ["Protected Veteran Status", "veteran"], ["Do you have a disability?", "disability"], ["Race / Ethnicity", "race"],
    ["Have you ever been convicted of a felony?", "criminal"], ["Are you at least 18 years of age?", "over_18"],
    ["What are your salary expectations?", "salary_expectation"], ["Current salary (per annum)", "current_salary"],
    ["When can you start?", "start_date"], ["Notice period", "notice_period"], ["How did you hear about this job?", "heard_about"],
    ["Why do you want to work at Paystack?", "why_company"], ["I agree to the privacy policy", "consent"],
    ["Keep my data on file for future opportunities", "consent_future"], ["State of Origin", "state_of_origin"], ["State", "state"], ["City", "city"],
    ["Confirm your email", "email"], ["Which floor is the lift on?", null],
  ];
  for (const [label, want] of cases) assert.equal(intentOf({ label }), want, label);
  assert.equal(intentOf({ name: "candidate[firstName]" }), "first_name");
  assert.equal(intentOf({ name: "question_48213" }), null);
  assert.equal(intentOf({ type: "file", label: "Cover letter" }), "file_cover_letter");
  assert.equal(intentOf({ type: "file", label: "Attach", name: "resume" }), "file_resume");
});

test("secrets and identity numbers are refused however they are labelled", () => {
  for (const f of [{ label: "Bank Verification Number (BVN)" }, { label: "Social Security Number" }, { name: "user_password" }, { label: "Card number" }, { label: "NIN" }, { type: "password" }, { label: "International passport number" }]) assert.ok(isBlocked(f), JSON.stringify(f));
  for (const f of [{ label: "Pronunciation of your name" }, { label: "Do you have a valid international passport?" }, { label: "Beginning date" }]) assert.ok(!isBlocked(f), JSON.stringify(f));
});

test("option picking understands wording, brackets and placeholders", () => {
  assert.equal(pickOption(["Select one", "High School", "Bachelor's Degree", "Master's Degree"], ["B.Sc."]), 2);
  assert.equal(pickOption(["-- Please select --", "No, I do not", "Yes, I am authorised"], ["Yes"]), 2);
  assert.equal(pickOption(["Notary", "Not sure"], ["No"]), -1);
  assert.equal(pickOption(["Niger", "Nigeria", "Nicaragua"], ["Nigeria"]), 1);
  assert.equal(pickRange(["Less than 1 year", "1-2 years", "3-5 years", "6+ years"], 4), 2);
  assert.equal(pickRange(["0-1", "2-4", "5+"], 9), 2);
  assert.equal(pickRange(["₦100,000 - ₦200,000", "₦200,001 - ₦500k"], 450000), 1);
  assert.equal(meaningOf("I don't wish to answer"), "decline");
  assert.equal(meaningOf("No, I don't have a disability"), "no");
  assert.equal(countryIn("Please join us in the office"), null);
  assert.equal(countryIn("Remote, US"), "US");
  assert.deepEqual(splitPhone("+2348012345678", "NG"), { dial: "234", national: "8012345678" });
  assert.deepEqual(parseWhen("10/16/2006"), { y: 2006, m: 10, d: 16 });
});

test("a whole application is filled, with guesses marked for review", async () => {
  const job = { title: "Senior Frontend Engineer", company: "Acme", location: "Lagos, Nigeria", description: "We use React and TypeScript." };
  const fields = [
    { label: "First Name", type: "text", required: true },
    { label: "Email", type: "email", required: true },
    { label: "Country code", type: "select", options: ["Ghana (+233)", "Nigeria (+234)", "United States (+1)"] },
    { label: "Phone", type: "tel", required: true },
    { label: "Country", type: "select", options: ["Select", "Ghana", "Nigeria", "Niger"], required: true },
    { label: "City", type: "text" },
    { label: "Are you legally authorized to work in Nigeria?", type: "radio", options: ["Yes", "No"], required: true },
    { label: "Do you require visa sponsorship?", type: "select", options: YN, required: true },
    { label: "Veteran status", type: "select", options: ["Select...", "I am not a protected veteran", "I identify as one or more of the classifications of a protected veteran", "I don't wish to answer"] },
    { label: "Disability status", type: "radio", options: ["Yes, I have a disability", "No, I do not have a disability", "I do not want to answer"] },
    { label: "How many years of React experience do you have?", type: "select", options: ["0-1", "2-4", "5+"], required: true },
    { label: "Highest qualification", type: "select", options: ["SSCE", "OND", "Bachelor's Degree", "Master's Degree"] },
    { label: "Which of these have you used?", type: "checkboxes", options: ["React", "Angular", "TypeScript", "Rust"] },
    { label: "Why do you want to work at Acme?", type: "textarea", required: true, maxlength: 400 },
    { label: "Resume/CV", type: "file", required: true, accept: ".pdf" },
    { label: "Cover Letter", type: "file", accept: ".pdf" },
    { label: "I agree to the privacy policy", type: "checkbox", required: true },
    { label: "Send me marketing emails about promotions", type: "checkbox" },
    { label: "Date of birth", type: "date" },
    { label: "Are you over 18 years old?", type: "radio", options: ["Yes", "No"] },
    { label: "Password", type: "password", required: true },
  ];
  const { at, needs_you, skipped } = await plan(fields, job);
  const v = (i: number) => at.get(i)?.value;
  assert.equal(v(0), "Tobi");
  assert.equal(v(2), "Nigeria (+234)");
  assert.equal(v(3), "8012345678", "a separate country-code field means the national number goes here");
  assert.equal(v(4), "Nigeria");
  assert.equal(v(5), "Lagos");
  assert.equal(v(6), "Yes");
  assert.equal(v(7), "No");
  assert.equal(v(8), "I am not a protected veteran");
  assert.ok(at.get(8).review && at.get(8).saveable, "a guess is shown for review and offered for saving");
  assert.equal(v(9), "I do not want to answer", "disability is never guessed");
  assert.equal(v(10), "2-4");
  assert.equal(v(11), "Bachelor's Degree");
  assert.deepEqual(at.get(12).option_indexes, [0, 2]);
  assert.ok(v(13).includes("Acme") && v(13).length <= 400);
  assert.equal(at.get(13).method, "written");
  assert.equal(at.get(14).key, "document.resume");
  assert.equal(at.get(15).key, "document.cover_letter");
  assert.equal(v(16), "Yes");
  assert.ok(!at.has(17), "optional marketing stays unticked");
  assert.equal(v(18), "2004-05-14");
  assert.equal(v(19), "Yes");
  assert.ok(!at.has(20) && skipped.some((s: any) => s.field_index === 20 && /never/i.test(s.reason)));
  assert.deepEqual(needs_you, []);
});

test("work authorisation follows the country being asked about", async () => {
  const fields = [
    { label: "Are you legally authorized to work in the United States?", type: "radio", options: ["Yes", "No"], required: true },
    { label: "Will you now or in the future require sponsorship?", type: "radio", options: ["Yes", "No"], required: true },
  ];
  const us = await plan(fields, { location: "San Francisco, CA" });
  assert.equal(us.at.get(0).value, "No");
  assert.equal(us.at.get(1).value, "Yes");
  const home = await plan([fields[1]], { location: "Lagos" });
  assert.equal(home.at.get(0).value, "No");
});

test("wording seen on live Greenhouse, Lever and Ashby forms", async () => {
  const yn = ["Yes", "No"];
  const uni = ["Abia State University", "American University of Nigeria", "University of Lagos", "Other (School Not Listed)"];
  const r = await plan([
    { label: "Are you fluent in Dutch?", type: "combobox", options: yn, required: true },
    { label: "Are you currently based out of the Netherlands?", type: "combobox", options: yn, required: true },
    { label: 'Which university are you currently attending or did you last attend? Please select "Other" if yours is missing', type: "select", options: uni, required: true },
    { label: "What's the name you'd prefer us to use throughout the interview process?", type: "text" },
    { label: "Are you based in London, or able to commute to our London office five days a week?", type: "radio", options: yn },
    { label: "Portfolio URL", type: "text" },
    { label: "Are you legally authorized to work in the country for which you are applying?", type: "radio", options: yn, required: true },
    { label: "Are you a Singapore citizen?", type: "radio", options: yn, required: true },
  ]);
  const v = (i: number) => r.at.get(i)?.value;
  assert.deepEqual([v(0), v(1), v(2), v(3), v(4)], ["No", "No", "University of Lagos", "Tobi", "No"]);
  assert.ok(r.at.get(4).review, "an either/or question is never answered with confidence");
  assert.equal(v(5), undefined, "a LinkedIn link is not a portfolio");
  assert.equal(v(6), "No", "the citizenship question gives away that the job is in Singapore");
  const stay = await plan([{ label: "Will you now or in the future require sponsorship for a visa to remain in your current location?", type: "radio", options: yn, required: true }], { location: "Amsterdam, Netherlands" });
  assert.equal(stay.at.get(0).value, "No", "staying where you live needs no visa, wherever the job is");
  const unknown = await plan([{ label: "Are you legally authorized to work in the country for which you are applying?", type: "radio", options: yn, required: true }]);
  assert.ok(unknown.at.get(0).confidence <= 0.5 && /does not say/.test(unknown.at.get(0).reason));
});

test("personal facts are asked for once, then remembered on the profile", async () => {
  const f = { label: "Gender", type: "radio", options: ["Male", "Female"], required: true };
  const first = await plan([f]);
  assert.equal(first.mappings.length, 0);
  assert.equal(first.needs_you[0].question, "Gender");

  const saved = await api("/autofill/answers", { method: "POST", body: { host: "x.example", answers: [{ question: "Gender", answer: "Female", type: "radio", options: f.options }] } });
  assert.equal(saved.status, 201);
  assert.deepEqual(saved.json.data, { saved: 1, answers: 0, profile: 1 });
  assert.equal((await plan([f])).at.get(0).value, "Female");
  assert.equal((await api("/profile")).json.data.identity.gender, "Female");
});

test("approved answers beat guesses, survive rewording and swap in the new company", async () => {
  const job = { title: "Engineer", company: "Acme", location: "London, UK" };
  const q = { label: "Do you need sponsorship to work in the UK?", type: "radio", options: ["Yes", "No"], required: true };
  assert.equal((await plan([q], job)).at.get(0).value, "Yes");
  await api("/autofill/answers", {
    method: "POST",
    body: {
      host: "a.example", job,
      answers: [
        { question: q.label, answer: "No", type: "radio", options: q.options },
        { question: "Why do you want to join Acme?", answer: "Acme ships tools I already use.", type: "textarea" },
        { question: "What is your favourite editor?", answer: "Neovim", type: "text" },
        { question: "Account password", answer: "hunter2", type: "password" },
      ],
    },
  });
  const again = await plan([
    { label: "Will you require visa sponsorship for the United Kingdom?", type: "select", options: YN, required: true },
    { label: "Why are you interested in working at Globex?", type: "textarea", required: true },
    { label: "What is your favourite editor? *", type: "text" },
  ], { company: "Globex", location: "Manchester" });
  assert.equal(again.at.get(0).value, "No");
  assert.equal(again.at.get(0).method, "saved");
  assert.equal(again.at.get(1).value, "Globex ships tools I already use.");
  assert.equal(again.at.get(2).value, "Neovim");
  // the same words about another country are a different question
  assert.equal((await plan([{ ...q, label: "Do you need sponsorship to work in Canada?" }])).at.get(0).value, "Yes");

  const list = (await api("/autofill/answers")).json.data.items;
  assert.equal(list.length, 3, "passwords are never stored");
  const editor = list.find((a: any) => /editor/.test(a.question));
  assert.equal((await api(`/autofill/answers/${editor.id}`, { method: "PUT", body: { answer: "Zed" } })).json.data.answer, "Zed");
  const stranger = await signUp(`stranger-${Date.now()}@test.local`);
  assert.equal((await api(`/autofill/answers/${editor.id}`, { method: "DELETE", token: stranger })).status, 404);
  assert.equal((await api(`/autofill/answers/${editor.id}`, { method: "DELETE" })).status, 200);
});

test("documents: upload once, attach everywhere, generate what is missing", async () => {
  const letter = await api("/autofill/file", { method: "POST", body: { kind: "cover_letter", host: "x", job: { title: "Engineer", company: "Acme Ltd" } } });
  assert.equal(letter.json.data.source, "generated");
  assert.equal(letter.json.data.filename, "Tobi_Adeyemi_Cover_Letter_Acme_Ltd.pdf");
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await extractText(await getDocumentProxy(new Uint8Array(Buffer.from(letter.json.data.content_base64, "base64"))), { mergePages: true });
  assert.match(pdf.text, /Dear Acme Ltd hiring team/);

  const cv = textPdf("cv", [{ text: "My own CV" }]).toString("base64");
  const up = await api("/autofill/documents", { method: "POST", body: { kind: "resume", filename: "../My CV.pdf", content_base64: cv } });
  assert.equal(up.status, 201);
  assert.equal(up.json.data.content_type, "application/pdf");
  assert.ok(!/[\\/]/.test(up.json.data.filename));
  const got = await api("/autofill/file", { method: "POST", body: { kind: "resume", host: "x" } });
  assert.equal(got.json.data.content_base64, cv);
  assert.equal(got.json.data.source, "saved");

  const page = await api("/autofill/documents", { method: "POST", body: { kind: "resume", filename: "cv.html", content_base64: cv } });
  assert.equal(page.status, 415);
  const fake = await api("/autofill/documents", { method: "POST", body: { kind: "resume", filename: "cv.pdf", content_base64: Buffer.from("<script>").toString("base64") } });
  assert.equal(fake.status, 415);
  const stranger = await signUp(`docs-${Date.now()}@test.local`);
  assert.equal((await api(`/autofill/documents/${up.json.data.id}/content`, { token: stranger })).status, 404);
  assert.equal((await api("/autofill/file", { method: "POST", body: { kind: "transcript", host: "x" } })).status, 404);
  assert.equal((await api(`/autofill/documents/${up.json.data.id}`, { method: "DELETE" })).status, 200);
});
