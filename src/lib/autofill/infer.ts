import { countryIn, countryName, countryPhrases, currencyOf, demonym, plain, splitPhone } from "./countries";
import * as write from "./compose";
import type { Facts, JobContext } from "./compose";
import { LANGUAGE, entryIndex, questionKey, type FormField } from "./intents";
import { degreeLevel, isPlaceholder, isYesNo, meaningOf, numbersIn, pickMeaning, pickOption, pickRange } from "./options";

/**
 * The guessing half of autofill. Given one question and everything the profile
 * knows, produce the most sensible truthful answer, and say how it got there.
 *
 *   profile  → the candidate typed this themselves
 *   inferred → follows from what they typed (years from dates, city from address)
 *   guess    → common sense ("not a veteran"), always flagged for review
 *   written  → a drafted paragraph, always flagged for review
 *
 * Some things are never guessed because a wrong value would speak for the
 * person: race, religion, orientation, disability. Those take "prefer not to
 * answer" when the form offers it and otherwise come back as a question.
 */

export type Source = "profile" | "inferred" | "guess" | "written";

export interface Profile {
  identity: any;
  prefs: any;
  skills: { name: string; level?: string | null; years?: number | null }[];
  experiences: { company: string; title: string; start_date?: string | null; end_date?: string | null; location?: string | null; bullets: string[] }[];
  education: { school: string; degree?: string | null; field?: string | null; start_date?: string | null; end_date?: string | null }[];
}

export interface Ctx extends Profile {
  job: JobContext;
  today: Date;
  home: string | null;
  jobCountry: string | null;
  appliedBefore: boolean;
  /** the form also asks for a dial code, so the phone field wants the national number */
  splitPhone: boolean;
}

export type Answer =
  | { kind: "answer"; value: string; candidates: string[]; multi?: string[]; confidence: number; source: Source; reason: string }
  | { kind: "ask"; reason: string }
  | { kind: "blank"; reason: string };

const answer = (value: string | number, confidence: number, source: Source, reason: string, candidates: string[] = []): Answer => ({
  kind: "answer",
  value: String(value),
  candidates: [String(value), ...candidates].filter(Boolean),
  confidence,
  source,
  reason,
});
const saved = (value: any, candidates: string[] = []): Answer | null => {
  const v = String(value ?? "").trim();
  return v ? answer(v, 0.95, "profile", "From your profile", candidates) : null;
};
const guess = (value: string, reason: string, candidates: string[] = [], confidence = 0.6): Answer => answer(value, confidence, "guess", reason, candidates);
const written = (value: string, reason = "Drafted from your profile. Read it before you apply"): Answer | null => (value ? answer(value, 0.6, "written", reason) : null);
const ask = (reason: string): Answer => ({ kind: "ask", reason });
const blank = (reason: string): Answer => ({ kind: "blank", reason });

/* ------------------------------------------------------------------ dates */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export interface When {
  y: number;
  m?: number;
  d?: number;
}

/** Reads what people actually store: 2024-06-01, 10/16/2006, "Jun 2024", 2024. */
export function parseWhen(raw: string | number | null | undefined, monthFirst = false): When | null {
  const s = String(raw ?? "").trim();
  if (!s || /present|current|now|ongoing/i.test(s)) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/);
  if (m) return { y: +m[1], m: +m[2], d: m[3] ? +m[3] : undefined };
  m = s.match(/^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{4})$/);
  if (m) {
    const [a, b, y] = [+m[1], +m[2], +m[3]];
    // 16/10 can only be day first and 10/16 only month first; otherwise trust the locale
    const mf = b > 12 ? true : a > 12 ? false : monthFirst;
    return mf ? { y, m: a, d: b } : { y, m: b, d: a };
  }
  m = s.match(/^(\d{1,2})[/.-](\d{4})$/);
  if (m) return { y: +m[2], m: +m[1] };
  const named = MONTHS.findIndex((n) => new RegExp(`\\b${n.slice(0, 3)}`, "i").test(s));
  const y = s.match(/\b(19|20)\d{2}\b/);
  if (!y) return null;
  const d = named >= 0 ? s.replace(y[0], "").match(/\b(\d{1,2})(st|nd|rd|th)?\b/) : null;
  return { y: +y[0], m: named >= 0 ? named + 1 : undefined, d: d ? +d[1] : undefined };
}

const pad = (n: number) => String(n).padStart(2, "0");
const whenOf = (d: Date): When => ({ y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() });

/** Written the way this particular input wants it. */
export function formatWhen(w: When, f: FormField, ctx: Pick<Ctx, "jobCountry">): string {
  const m = w.m ?? 1;
  const d = w.d ?? 1;
  if (f.type === "date") return `${w.y}-${pad(m)}-${pad(d)}`;
  if (f.type === "month") return `${w.y}-${pad(m)}`;
  const hint = `${f.placeholder ?? ""} ${f.label ?? ""}`.toLowerCase();
  if (/yyyy.?mm.?dd/.test(hint)) return `${w.y}-${pad(m)}-${pad(d)}`;
  if (/dd.?mm.?yy/.test(hint)) return `${pad(d)}/${pad(m)}/${w.y}`;
  if (/mm.?dd.?yy/.test(hint)) return `${pad(m)}/${pad(d)}/${w.y}`;
  if (/mm.?yyyy/.test(hint)) return `${pad(m)}/${w.y}`;
  if (f.type === "number" || /\byear\b|^\s*yyyy/.test(hint)) return String(w.y);
  return ctx.jobCountry === "US" ? `${pad(m)}/${pad(d)}/${w.y}` : `${pad(d)}/${pad(m)}/${w.y}`;
}

const dateAnswer = (w: When | null, f: FormField, ctx: Ctx, confidence: number, source: Source, reason: string): Answer | null => {
  if (!w) return null;
  const q = questionKey(f.label ?? "");
  if (/\bmonth\b/.test(q) && !/year/.test(q)) return w.m ? answer(MONTHS[w.m - 1], confidence, source, reason, [MONTHS[w.m - 1].slice(0, 3), pad(w.m), String(w.m)]) : null;
  if (/\byear\b/.test(q) && !/month/.test(q)) return answer(w.y, confidence, source, reason);
  if (/\bday\b/.test(q) && !/month|year/.test(q)) return w.d ? answer(w.d, confidence, source, reason, [pad(w.d)]) : null;
  if (f.options?.length) return answer(w.y, confidence, source, reason, [w.m ? `${MONTHS[w.m - 1]} ${w.y}` : "", formatWhen(w, f, ctx)]);
  return answer(formatWhen(w, f, ctx), confidence, source, reason);
};

/* -------------------------------------------------------------- derived facts */

const current = (e: Profile["experiences"][number]) => !e.end_date || /present|current|now/i.test(e.end_date);

/** Years worked, with overlapping jobs counted once. */
export function yearsWorked(ctx: Pick<Ctx, "identity" | "experiences" | "today">): number {
  const typed = numbersIn(String(ctx.identity.experience_years ?? ""))[0];
  if (typed != null) return typed;
  const now = ctx.today.getFullYear() * 12 + ctx.today.getMonth();
  const spans = ctx.experiences
    .map((e) => {
      const s = parseWhen(e.start_date);
      if (!s) return null;
      const end = parseWhen(e.end_date);
      if (!end && !current(e)) return null;
      return [s.y * 12 + (s.m ?? 1) - 1, end ? end.y * 12 + (end.m ?? 12) : now + 1] as [number, number];
    })
    .filter((x): x is [number, number] => !!x && x[1] > x[0])
    .sort((a, b) => a[0] - b[0]);
  let months = 0;
  let reach = -Infinity;
  for (const [s, e] of spans) {
    months += Math.max(0, e - Math.max(s, reach));
    reach = Math.max(reach, e);
  }
  return Math.round(months / 12);
}

export function ageOf(ctx: Pick<Ctx, "identity" | "today" | "home">): number | null {
  const b = parseWhen(ctx.identity.date_of_birth, ctx.home === "US");
  if (!b) return null;
  const t = whenOf(ctx.today);
  return t.y - b.y - ((t.m ?? 1) < (b.m ?? 1) || (t.m === b.m && (t.d ?? 1) < (b.d ?? 1)) ? 1 : 0);
}

const graduation = (ctx: Ctx): When | null => parseWhen(ctx.identity.graduation_year) ?? parseWhen(ctx.education[0]?.end_date);
const studying = (ctx: Ctx): boolean => {
  const g = graduation(ctx);
  if (!g) return !!ctx.education[0] && !!ctx.education[0].start_date && !ctx.education[0].end_date;
  return g.y > ctx.today.getFullYear() || (g.y === ctx.today.getFullYear() && (g.m ?? 12) > ctx.today.getMonth() + 1);
};

export function factsOf(ctx: Ctx): Facts {
  const id = ctx.identity;
  const edu = ctx.education[0];
  return {
    name: id.full_name || id.name || "",
    headline: String(id.headline ?? "").trim() || String(id.current_job_role ?? "").trim(),
    place: id.location || [id.city, id.country].filter(Boolean).join(", "),
    years: yearsWorked(ctx),
    skills: ctx.skills.map((s) => s.name),
    experience: ctx.experiences.map((e) => ({ title: e.title, company: e.company, bullets: e.bullets, current: current(e) })),
    school: id.school || edu?.school || "",
    degree: id.degree || edu?.degree || "",
    field: id.field_of_study || edu?.field || "",
    studying: studying(ctx),
    pitch: String(id.pitch ?? "").trim(),
    job: ctx.job,
  };
}

/** The profile skill a question names, longest first so "React Native" beats "React". */
function skillIn(q: string, ctx: Ctx) {
  const hay = ` ${plain(q)} `;
  return [...ctx.skills].sort((a, b) => b.name.length - a.name.length).find((s) => plain(s.name) && hay.includes(` ${plain(s.name)} `)) ?? null;
}
/** Every skill the profile mentions anywhere, for "tick the tools you use". */
const corpus = (ctx: Ctx) => ` ${plain([ctx.identity.headline, ...ctx.skills.map((s) => s.name), ...ctx.experiences.flatMap((e) => [e.title, ...e.bullets])].filter(Boolean).join(" "))} `;

/** "experience with X" names X; null when the question is only about experience in general. */
const namedTopic = (q: string): string | null => {
  const m = questionKey(q).match(/\b(?:experience|work(?:ed|ing)?|proficien\w*|familiar\w*|using|skilled)\b.{0,25}?\b(?:with|in|using|of|as an?)\b (.+)$/);
  const t = m?.[1].replace(/\b(do you have|a|an|the|relevant|professional|industry|similar|this|role|position|field|environment)\b/g, " ").replace(/\s+/g, " ").trim();
  return t || null;
};

/* ------------------------------------------------------------- the rule table */

const yes = (reason: string, conf = 0.65) => guess("Yes", reason, [], conf);
const no = (reason: string, conf = 0.65) => guess("No", reason, [], conf);
const DECLINE = ["Prefer not to answer", "Prefer not to say", "I do not wish to answer", "Decline to self-identify"];

/** Saved value, else the form's own "prefer not to answer", else ask once. */
function personal(value: any, what: string, f: FormField, candidates: string[] = []): Answer {
  const own = saved(value, candidates);
  if (own) return own;
  if (pickMeaning(f.options ?? [], "decline") >= 0) return guess(DECLINE[0], `You have not saved your ${what}, so this was left as "prefer not to answer"`, DECLINE.slice(1));
  return f.required ? ask(`Only you can answer this. Pick once and JAMS will remember your ${what}`) : blank("Optional and personal, left for you");
}

/** Where the candidate may already work, compared with where the job is. */
function rightToWork(f: FormField, ctx: Ctx, wantsSponsorship: boolean): Answer {
  const own = String((wantsSponsorship ? ctx.identity.sponsorship : ctx.identity.work_authorization) ?? "").trim();
  // "sponsorship to remain in your current location" is about home, wherever the job is
  const here = /\b(current|present) (country|location)|where you (currently )?(live|reside)/i.test(f.label ?? "");
  const asked = countryIn(f.label ?? "") ?? (here ? ctx.home : ctx.jobCountry);
  const national = countryIn(ctx.identity.nationality);
  const local = !asked || asked === ctx.home || asked === national;
  if (own) {
    const about = countryIn(own);
    if (local || !about || about === asked) return answer(own, local ? 0.95 : 0.7, "profile", local ? "From your profile" : `Your saved answer. Check that it is true for ${countryName(asked)}`);
  }
  const where = asked ? countryName(asked) : "your own country";
  if (!asked && !here) {
    const reason = "The page does not say which country the job is in, so this assumes your own. Check it";
    return wantsSponsorship ? no(reason, 0.5) : yes(reason, 0.5);
  }
  if (wantsSponsorship) return local ? no(`You are based in ${where}, so no sponsorship should be needed`, 0.75) : yes(`You are not based in ${where}, so you would likely need sponsorship`);
  return local ? yes(`You are based in ${where}`, 0.75) : no(`Nothing in your profile says you can already work in ${where}`);
}

const thirdParty = (id: any, f: FormField): Answer => {
  const n = entryIndex(f) >= 1 ? 2 : 1;
  const q = questionKey(f.label ?? "");
  const part = /mail/.test(q) ? "email" : /phone|mobile|telephone/.test(q) ? "phone" : /address/.test(q) ? "address" : /relationship|compan|organi|title|occupation|position/.test(q) ? null : "name";
  const own = part ? saved(id[`referee${n}_${part}`]) : null;
  return own ?? (f.required ? ask("Add your referee once and JAMS will reuse them") : blank("No referee saved yet"));
};

/** Capital-city postcodes: most Nigerians never use one, but forms still insist. */
const NG_POSTCODES: Record<string, string> = {
  lagos: "100001", abuja: "900001", "federal capital": "900001", rivers: "500001", oyo: "200001", kano: "700001", "akwa ibom": "520001", enugu: "400001", edo: "300001", kaduna: "800001", ogun: "110001", "cross river": "540001", kwara: "240001", plateau: "930001", imo: "460001", delta: "320001", anambra: "420001", abia: "440001",
};

type Handler = (f: FormField, ctx: Ctx) => Answer | null;

const HANDLERS: Record<string, Handler> = {
  /* identity */
  full_name: (_f, c) => saved(c.identity.full_name || c.identity.name),
  first_name: (_f, c) => saved(c.identity.first_name),
  last_name: (_f, c) => saved(c.identity.last_name),
  middle_name: (f, c) => saved(c.identity.middle_name) ?? (f.required ? guess("N/A", "You have no middle name saved") : blank("No middle name saved")),
  preferred_name: (_f, c) => saved(c.identity.preferred_name || c.identity.first_name),
  name_pronunciation: (f, c) => saved(c.identity.name_pronunciation) ?? (f.required ? saved(c.identity.full_name) : blank("Optional")),
  email: (_f, c) => saved(c.identity.email),
  phone: (_f, c) => {
    const own = String(c.identity.phone ?? "").trim();
    if (!own) return null;
    if (!c.splitPhone) return saved(own);
    return answer(splitPhone(own, c.home).national.replace(/^0+/, ""), 0.95, "profile", "From your profile, without the country code");
  },
  phone_country_code: (_f, c) => {
    const { dial } = splitPhone(String(c.identity.phone ?? ""), c.home);
    const country = c.home;
    if (!dial && !country) return null;
    return answer(`+${dial}`, 0.92, "inferred", "From your phone number", [...(country ? [`${countryName(country)} (+${dial})`, `${countryName(country)} +${dial}`, countryName(country), country] : []), dial]);
  },
  phone_extension: () => blank("No extension"),
  phone_type: () => guess("Mobile", "Most phone numbers are mobiles", ["Cell", "Personal mobile", "Personal"], 0.85),
  contact_method: () => guess("Email", "Email keeps a written record", ["E-mail", "By email"], 0.7),
  linkedin: (f, c) => saved(c.identity.links?.linkedin) ?? (f.required ? ask("Add your LinkedIn link once and JAMS will reuse it") : null),
  github: (_f, c) => saved(c.identity.links?.github),
  website: (f, c) => {
    const l = c.identity.links ?? {};
    return saved(l.website || l.portfolio || l.github) ?? (f.required && l.linkedin ? guess(l.linkedin, "No website saved, so your LinkedIn was used") : null);
  },
  twitter: (_f, c) => saved(c.identity.links?.twitter),
  facebook: (_f, c) => saved(c.identity.links?.facebook),
  other_links: (f, c) => {
    const l = c.identity.links ?? {};
    const all = [l.portfolio, l.website, l.github].filter(Boolean);
    return all.length ? saved(f.type === "textarea" ? all.join("\n") : all[0]) : null;
  },

  /* address */
  street: (_f, c) => saved(c.identity.street) ?? (c.identity.location ? answer(c.identity.location, 0.7, "inferred", "Only your city is saved. Add a street address if they need one") : null),
  street2: () => blank("Second address line, not needed"),
  city: (_f, c) => saved(c.identity.city) ?? (c.identity.location ? answer(String(c.identity.location).split(",")[0].trim(), 0.88, "inferred", "From your location", [c.identity.location]) : null),
  state: (_f, c) => {
    const own = saved(c.identity.state, c.identity.state ? [`${c.identity.state} State`, String(c.identity.state).replace(/ state$/i, "")] : []);
    if (own) return own;
    const parts = String(c.identity.location ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return parts.length >= 3 || (parts.length === 2 && !countryIn(parts[1])) ? answer(parts[1], 0.8, "inferred", "From your location", [`${parts[1]} State`]) : null;
  },
  state_of_origin: (f, c) => saved(c.identity.state_of_origin) ?? (c.identity.state ? guess(c.identity.state, "Used your state of residence. Change it if you are from another state", [`${c.identity.state} State`]) : f.required ? ask("Pick your state of origin once and JAMS will remember it") : null),
  lga: (f, c) => saved(c.identity.lga) ?? (f.required ? ask("Pick your local government once and JAMS will remember it") : null),
  country: (_f, c) => (c.home ? answer(c.identity.country || countryName(c.home), c.identity.country ? 0.95 : 0.88, c.identity.country ? "profile" : "inferred", c.identity.country ? "From your profile" : "From your location", countryPhrases(c.home)) : null),
  zip: (f, c) => {
    const own = saved(c.identity.zip);
    if (own) return own;
    const near = c.home === "NG" ? Object.entries(NG_POSTCODES).find(([state]) => plain(`${c.identity.state ?? ""} ${c.identity.location ?? ""}`).includes(state)) : undefined;
    return near ? guess(near[1], "The main postcode for your state. Replace it with your own") : f.required ? ask("Add your postal code once and JAMS will reuse it") : null;
  },
  location: (_f, c) => saved(c.identity.location || [c.identity.city, c.identity.state, c.identity.country].filter(Boolean).join(", "), [c.identity.city, c.identity.state, c.identity.country, c.home ? countryName(c.home) : ""].filter(Boolean)),
  located_in: (f, c) => {
    const where = countryIn(f.label ?? "");
    const city = plain(String(c.identity.city || c.identity.location || "").split(",")[0]);
    if (city && ` ${plain(f.label ?? "")} `.includes(` ${city} `)) return answer("Yes", 0.9, "inferred", "That is where you are based");
    if (!where || !c.home) return no("Your profile does not say you are based there");
    // "…or able to commute/relocate" is a different promise from where you live
    if (where !== c.home && /\bor\b.{0,60}(able|willing|open|commut|relocat|move)/i.test(f.label ?? "")) return no(`You are based in ${countryName(c.home)}. Change this if you would move`, 0.5);
    return answer(where === c.home ? "Yes" : "No", 0.85, "inferred", where === c.home ? `You are based in ${countryName(where)}` : `Your profile says ${countryName(c.home)}`);
  },
  work_location: (f, c) => {
    const near = [c.job.location, c.identity.city, c.identity.location, c.identity.state, c.home ? countryName(c.home) : "", "Remote", "Any", "Anywhere"].filter((x): x is string => !!x);
    return near.length ? guess(near[0], "Closest to the job or to where you live", near.slice(1)) : null;
  },
  nationality: (_f, c) => {
    const code = countryIn(c.identity.nationality) ?? c.home;
    const own = saved(c.identity.nationality, code ? [demonym(code), ...countryPhrases(code)] : []);
    return own ?? (code ? guess(demonym(code) || countryName(code), "Assumed from where you live", countryPhrases(code), 0.7) : null);
  },
  place_of_birth: (f, c) => saved(c.identity.place_of_birth) ?? (f.required ? ask("Add this once and JAMS will remember it") : null),
  time_zone: (_f, c) => (c.home === "NG" ? answer("Africa/Lagos", 0.88, "inferred", "From your location", ["West Africa Time", "WAT", "(UTC+01:00) West Central Africa", "UTC+01:00", "UTC+1", "GMT+1"]) : null),

  /* self-identification */
  veteran: (f, c) => {
    const own = saved(c.identity.veteran);
    if (own) return own;
    const opts = f.options ?? [];
    const plainNo = opts.findIndex((o) => /^(no\b|i am not an? |not an? |i have (not|never) served|never served|no military|non ?veteran)/.test(plain(o)) && meaningOf(o) !== "decline");
    return guess(plainNo >= 0 ? opts[plainNo] : "No", "Nothing in your profile suggests military service", ["I am not a protected veteran", "I am not a veteran", "Not a veteran", "Not applicable", "N/A"], 0.7);
  },
  accommodation: (f) => (f.type === "textarea" || f.type === "text" ? (f.required ? guess("None needed", "Assumed you need no adjustments") : blank("Only needed if you want an adjustment")) : no("Assumed you need no adjustments. Change it if you do")),
  disability: (f, c) => personal(c.identity.disability, "answer to this", f),
  race: (f, c) => personal(c.identity.race, "ethnicity", f, c.identity.race && /black|african/i.test(c.identity.race) ? ["Black or African American", "Black", "African", "Black African"] : []),
  hispanic: (f, c) => (c.identity.race && !/hispanic|latin/i.test(c.identity.race) ? answer("No", 0.88, "inferred", "From the ethnicity you saved", ["Not Hispanic or Latino"]) : personal(c.identity.hispanic, "answer to this", f)),
  transgender: (f, c) => personal(c.identity.transgender, "answer to this", f),
  orientation: (f, c) => personal(c.identity.orientation, "answer to this", f),
  gender: (f, c) => {
    const g = plain(c.identity.gender ?? "");
    return personal(c.identity.gender, "gender", f, /^(m|male|man)$/.test(g) ? ["Male", "Man", "M"] : /^(f|female|woman)$/.test(g) ? ["Female", "Woman", "F"] : []);
  },
  pronouns: (f, c) => {
    const g = plain(c.identity.gender ?? "");
    const own = saved(c.identity.pronouns);
    if (own) return own;
    if (/^(m|male|man)$/.test(g)) return guess("He/Him", "From the gender you saved", ["He/Him/His", "he him his"], 0.7);
    if (/^(f|female|woman)$/.test(g)) return guess("She/Her", "From the gender you saved", ["She/Her/Hers", "she her hers"], 0.7);
    return personal("", "pronouns", f);
  },
  salutation: (f, c) => {
    const g = plain(c.identity.gender ?? "");
    const own = saved(c.identity.salutation);
    if (own) return own;
    if (/^(m|male|man)$/.test(g)) return guess("Mr", "From the gender you saved", ["Mr."], 0.8);
    if (/^(f|female|woman)$/.test(g)) return guess("Ms", "From the gender you saved", ["Ms.", "Miss"], 0.7);
    return f.required ? ask("Pick your title once and JAMS will remember it") : null;
  },
  marital_status: (f, c) => {
    const own = saved(c.identity.marital_status);
    const age = ageOf(c);
    return own ?? (age != null && age < 25 ? guess("Single", "Assumed from your age", ["Never married", "Not married"]) : personal("", "marital status", f));
  },
  religion: (f, c) => personal(c.identity.religion, "religion", f, /christ/i.test(c.identity.religion ?? "") ? ["Christianity", "Christian"] : /islam|muslim/i.test(c.identity.religion ?? "") ? ["Islam", "Muslim"] : []),

  /* age */
  over_18: (f, c) => {
    const need = Number((f.label ?? "").match(/\b(16|18|21)\b/)?.[1] ?? 18);
    const age = ageOf(c);
    return age != null ? answer(age >= need ? "Yes" : "No", 0.95, "inferred", `From your date of birth (${age})`) : yes(`Assumed you are over ${need}`, 0.75);
  },
  age: (f, c) => {
    const age = ageOf(c);
    return age != null ? answer(age, 0.92, "inferred", "From your date of birth") : f.required ? ask("Add your date of birth once and JAMS will work this out") : null;
  },
  date_of_birth: (f, c) => {
    const raw = String(c.identity.date_of_birth ?? "").trim();
    if (!raw) return f.required ? ask("Add your date of birth once and JAMS will reuse it") : null;
    // nothing says which format a bare text box wants: keep the one they typed
    if (f.type === "text" && !/[dmy]{2,4}.?[dmy]{2,4}/i.test(`${f.placeholder ?? ""} ${f.label ?? ""}`)) return saved(raw);
    return dateAnswer(parseWhen(raw, c.home === "US"), f, c, 0.95, "profile", "From your profile") ?? saved(raw);
  },
  dob_day: (f, c) => dateAnswer(parseWhen(c.identity.date_of_birth, c.home === "US"), { ...f, label: "day" }, c, 0.95, "profile", "From your date of birth"),
  dob_month: (f, c) => dateAnswer(parseWhen(c.identity.date_of_birth, c.home === "US"), { ...f, label: "month" }, c, 0.95, "profile", "From your date of birth"),
  dob_year: (f, c) => dateAnswer(parseWhen(c.identity.date_of_birth, c.home === "US"), { ...f, label: "year" }, c, 0.95, "profile", "From your date of birth"),

  /* right to work */
  work_auth: (f, c) => rightToWork(f, c, false),
  sponsorship: (f, c) => rightToWork(f, c, true),
  citizenship: (f, c) => {
    const asked = countryIn(f.label ?? "") ?? c.jobCountry;
    const mine = countryIn(c.identity.nationality) ?? c.home;
    return asked && mine ? answer(asked === mine ? "Yes" : "No", c.identity.nationality ? 0.88 : 0.65, c.identity.nationality ? "inferred" : "guess", c.identity.nationality ? "From your nationality" : "Assumed from where you live") : null;
  },
  visa_type: (f, c) => {
    const asked = countryIn(f.label ?? "") ?? c.jobCountry;
    const mine = countryIn(c.identity.nationality) ?? c.home;
    return !asked || asked === mine ? guess("Citizen", "You are based where the job is", ["Citizen/National", "Not applicable", "N/A", "None"]) : guess("None", `No visa for ${countryName(asked)} in your profile`, ["Not applicable", "N/A", "Other", "Require sponsorship"]);
  },

  /* record */
  criminal: () => no("Assumed no record. Change it if this is wrong", 0.7),
  terminated: () => no("Assumed no. Change it if this is wrong"),
  non_compete: () => no("No such agreement in your profile"),
  conflict: () => no("Assumed no conflict of interest"),
  background_check: (f) => (/failed|refused/.test(plain(f.label ?? "")) ? no("Assumed no") : yes("Most employers require it", 0.75)),
  drug_test: (f) => (/failed|refused/.test(plain(f.label ?? "")) ? no("Assumed no") : yes("Most employers who ask require it", 0.7)),
  security_clearance: () => guess("None", "No clearance in your profile", ["No", "No clearance", "Not applicable", "N/A"], 0.7),

  /* history with this employer */
  previously_worked: (_f, c) => {
    const target = plain(c.job.company ?? "");
    const was = !!target && c.experiences.some((e) => plain(e.company) === target);
    return answer(was ? "Yes" : "No", 0.88, "inferred", was ? `${c.job.company} is in your work history` : "This company is not in your work history");
  },
  previously_applied: (_f, c) => (c.appliedBefore ? answer("Yes", 0.85, "inferred", "JAMS has an earlier application of yours to this company") : no("JAMS has no earlier application of yours here", 0.75)),
  know_employee: () => no("Assumed you know nobody there. A referral helps, so change it if you do"),
  referrer_name: (f) => (f.required ? guess("N/A", "No referral saved") : blank("Only needed if someone referred you")),
  referee: (f, c) => thirdParty(c.identity, f),
  next_of_kin: (f) => (f.required ? ask("Add this once and JAMS will remember it") : null),
  heard_about: (_f, c) => {
    const own = saved(c.identity.heard_about, ["Job board", "Online job board", "Other"]);
    if (c.job.source) return answer(c.job.source, 0.85, "inferred", "Where this page was opened from", ["Job board", "Online job board", "Online", "Internet", "Other"]);
    return own ?? guess("LinkedIn", "The most common answer", ["Job board", "Online job board", "Company website", "Careers page", "Online", "Internet", "Social media", "Other"]);
  },

  /* experience amounts */
  years_experience: (f, c) => {
    const q = f.label ?? "";
    const total = yearsWorked(c);
    const skill = skillIn(q, c);
    const topic = skill ? null : namedTopic(q);
    const known = !topic || corpus(c).includes(` ${topic} `) || topic.split(" ").some((w) => w.length > 3 && corpus(c).includes(` ${w} `));
    const n = skill ? skill.years ?? Math.max(1, Math.min(total, 3)) : known ? total : 0;
    const why = skill ? (skill.years != null ? `${skill.name} in your profile` : `${skill.name} is in your profile without a number of years`) : known ? "Worked out from your work history" : `Your profile does not mention ${topic}`;
    const conf = skill?.years != null || (known && !skill && total > 0) ? 0.86 : 0.6;
    const opts = f.options ?? [];
    const need = numbersIn(q)[0];
    if (isYesNo(opts) || (f.type === "checkbox" && need != null)) return answer(need == null ? (n > 0 ? "Yes" : "No") : n >= need ? "Yes" : "No", conf, "inferred", `${why} (${n})`);
    const range = opts.length ? pickRange(opts, n) : -1;
    return answer(range >= 0 ? opts[range] : n, conf, conf >= 0.85 ? "inferred" : "guess", why, [`${n} years`, `${n}+ years`]);
  },
  months_experience: (_f, c) => saved(c.identity.experience_months) ?? answer(yearsWorked(c) * 12, 0.8, "inferred", "Worked out from your work history"),
  skill_level: (f, c) => {
    const skill = skillIn(f.label ?? "", c);
    const lvl = plain(skill?.level ?? "");
    const rank = !skill ? 1 : /expert|advanced|senior|native/.test(lvl) || (skill.years ?? 0) >= 4 ? 4 : /begin|basic|novice|junior/.test(lvl) ? 2 : 3;
    const opts = (f.options ?? []).filter((o) => !isPlaceholder(o));
    const nums = opts.map((o) => numbersIn(o)[0]);
    if (opts.length > 2 && nums.every((n) => n != null)) {
      const top = Math.max(...nums);
      return guess(opts[nums.indexOf(nums.reduce((a, b) => (Math.abs(b - (top * rank) / 5 - top * 0.1) < Math.abs(a - (top * rank) / 5 - top * 0.1) ? b : a)))], skill ? `Based on ${skill.name} in your profile` : "This is not in your profile, so it was rated low");
    }
    const wordings = [["None", "No experience", "Beginner", "Basic", "Novice"], ["Beginner", "Basic", "Novice"], ["Intermediate", "Proficient", "Good", "Comfortable"], ["Advanced", "Expert", "Proficient", "Very comfortable"]][rank - 1];
    return guess(opts.length ? wordings[0] : f.type === "number" ? String(rank * 2) : wordings[0], skill ? `Based on ${skill.name} in your profile` : "This is not in your profile, so it was rated low", wordings.slice(1));
  },

  /* logistics */
  notice_period: (f, c) => {
    const own = saved(c.identity.notice_period);
    if (own) return own;
    const employed = c.experiences.some(current) || !!c.identity.current_employer;
    if (f.type === "number") return guess(employed ? "30" : "0", employed ? "One month is standard notice" : "You have no current job saved");
    return employed ? guess("1 month", "One month is standard notice", ["30 days", "4 weeks", "One month", "2-4 weeks", "1-3 months"]) : guess("Immediately", "You have no current job saved", ["Immediate", "None", "Available immediately", "0", "Less than 2 weeks", "2 weeks"]);
  },
  start_date: (f, c) => {
    const own = String(c.identity.start_date ?? c.identity.notice_period ?? "").trim();
    const employed = c.experiences.some(current) || !!c.identity.current_employer;
    const wait = /month/i.test(own) ? (numbersIn(own)[0] ?? 1) * 30 : /week/i.test(own) ? (numbersIn(own)[0] ?? 2) * 7 : /immediate|now|asap/i.test(own) ? 3 : employed ? 30 : 14;
    const dated = f.type === "date" || f.type === "month" || /dd|yyyy/i.test(f.placeholder ?? "") || /\bdate\b/i.test(f.label ?? "");
    if (dated && !f.options?.length) {
      const day = new Date(c.today.getTime() + wait * 86_400_000);
      if (day.getDay() === 0 || day.getDay() === 6) day.setDate(day.getDate() + (day.getDay() === 6 ? 2 : 1));
      return dateAnswer(whenOf(day), f, c, own ? 0.8 : 0.65, own ? "inferred" : "guess", own ? `From your notice period (${own})` : employed ? "One month from today" : "Two weeks from today");
    }
    if (own) return saved(own, ["Immediately", "Within 2 weeks", "1 month"]);
    return employed ? guess("Within 1 month", "One month is standard notice", ["1 month", "One month", "30 days", "4 weeks", "2-4 weeks"]) : guess("Immediately", "You have no current job saved", ["Immediate", "Available immediately", "As soon as possible", "Within 2 weeks", "2 weeks"]);
  },
  salary_expectation: (f, c) => {
    const own = String(c.identity.salary_expectation ?? c.prefs.salary_expectation ?? "").trim();
    const opts = f.options ?? [];
    const n = numbersIn(own)[0];
    if (own) {
      const range = opts.length && n != null ? pickRange(opts, n) : -1;
      return answer(range >= 0 ? opts[range] : f.type === "number" && n != null ? n : own, 0.95, "profile", "From your profile");
    }
    const posted = numbersIn(c.job.salary_text ?? "").filter((x) => x >= 100);
    if (posted.length) {
      const range = opts.length ? pickRange(opts, posted[0]) : -1;
      return guess(range >= 0 ? opts[range] : String(posted[0]), "The salary shown in the posting");
    }
    if (f.type === "number" || opts.length) return f.required ? ask("Add the salary you want once and JAMS will reuse it") : null;
    return guess("Negotiable", "You have no salary saved", ["Open", "Open to discussion"]);
  },
  current_salary: (f, c) => saved(f.type === "number" ? numbersIn(String(c.identity.current_salary ?? ""))[0] ?? "" : c.identity.current_salary) ?? (f.type === "number" || f.options?.length ? (f.required ? ask("Add this once and JAMS will remember it") : null) : f.required ? guess("Prefer to discuss at interview", "You have not saved a current salary") : null),
  salary_currency: (_f, c) => {
    const code = currencyOf(c.jobCountry ?? c.home);
    const symbol = ({ NGN: "₦", USD: "$", GBP: "£", EUR: "€" } as Record<string, string>)[code] ?? "";
    return answer(code, 0.8, "inferred", "Currency of the job's country", [new Intl.DisplayNames(["en"], { type: "currency" }).of(code) ?? "", symbol].filter(Boolean));
  },
  employment_type: (f, c) => (isYesNo(f.options ?? []) ? yes("Assumed you are open to it") : saved(c.identity.employment_type ?? c.prefs.employment_type) ?? guess("Full-time", "The most common arrangement", ["Full time", "Permanent", "Any"], 0.7)),
  work_mode: (_f, c) => {
    const own = c.identity.work_mode ?? c.prefs.work_mode ?? (typeof c.prefs.remote === "string" ? c.prefs.remote : c.prefs.remote ? "Remote" : "");
    return saved(own, ["Any", "Flexible", "Open to any"]) ?? guess("Hybrid", "A safe middle ground", ["Any", "Flexible", "Remote", "On-site"]);
  },
  relocation: (f, c) => {
    const own = saved(c.identity.relocation);
    if (own) return own;
    if (f.type === "text" || f.type === "textarea") return guess("Yes, I am open to relocating for the right role.", "Assumed you are open to it");
    return yes("Assumed you are open to it");
  },
  onsite: (_f, c) => {
    const own = saved(c.identity.relocation);
    return own ? { ...own, confidence: 0.86 } as Answer : yes("Assumed you can attend");
  },
  remote_ready: () => yes("Assumed you have what you need to work remotely"),
  travel: (f) => (isYesNo(f.options ?? []) || !f.options?.length ? (f.type === "number" ? guess("25", "A common amount of travel") : yes("Assumed some travel is fine")) : guess("Up to 25%", "A common amount of travel", ["25%", "0-25%", "1-25%", "10-25%", "Occasionally", "Some travel"])),
  shifts: () => yes("Assumed you are flexible"),
  physical: () => yes("Assumed you can do the core duties"),
  drivers_license: (_f, c) => saved(c.identity.drivers_license) ?? no("No licence in your profile. Change it if you have one"),
  own_car: (f, c) => (/reliable/.test(plain(f.label ?? "")) ? yes("Assumed you can get to work") : saved(c.identity.own_car) ?? no("No car in your profile")),
  nysc: (f, c) => {
    const own = saved(c.identity.nysc);
    if (own) return own;
    const g = graduation(c);
    if (studying(c) || !g) return guess("Not yet", studying(c) ? "You have not graduated yet" : "No NYSC status saved", ["Yet to serve", "Not started", "Not applicable", "No", "Pending"]);
    return guess("Completed", `You graduated in ${g.y}`, ["Yes", "Discharged", "Served", "Exempted"], c.today.getFullYear() - g.y >= 2 ? 0.7 : 0.5);
  },
  english_level: (f, c) => {
    const own = saved(c.identity.english_level);
    if (own) return own;
    const speaks = ["NG", "GH", "KE", "ZA", "GB", "US", "CA", "AU", "IE", "NZ", "SG", "UG", "ZM", "ZW", "LR", "SL", "GM", "JM"].includes(c.home ?? "");
    if (isYesNo(f.options ?? []) || f.type === "checkbox") return yes("English is an official language where you live", 0.8);
    return guess("Fluent", speaks ? "English is an official language where you live" : "Assumed from an English profile", ["Native or bilingual", "Native", "Full professional", "Professional", "Advanced", "C2", "C1", "Excellent"], speaks ? 0.8 : 0.6);
  },
  languages: (f, c) => {
    const own = String(c.identity.languages ?? "").trim();
    const named = (f.label ?? "").match(LANGUAGE)?.[1];
    if (named) {
      const speaks = plain(own).includes(named.toLowerCase());
      return speaks ? answer("Yes", 0.88, "inferred", `${named} is in your languages`) : no(`${named[0].toUpperCase()}${named.slice(1).toLowerCase()} is not in your profile`);
    }
    if (own) return { ...(saved(own) as any), multi: own.split(/[,;/]| and /).map((s) => s.trim()).filter(Boolean) };

    return guess("English", "No languages saved yet", [], 0.7);
  },

  /* education */
  school: (f, c) => saved((entryIndex(f) === 0 && c.identity.school) || c.education[entryIndex(f)]?.school, ["Other", "Other - not listed"]),
  degree: (f, c) => saved((entryIndex(f) === 0 && c.identity.degree) || c.education[entryIndex(f)]?.degree),
  field_of_study: (f, c) => saved((entryIndex(f) === 0 && c.identity.field_of_study) || c.education[entryIndex(f)]?.field, ["Other"]),
  degree_class: (_f, c) => saved(c.identity.grade, /second class upper|2 ?1/i.test(c.identity.grade ?? "") ? ["Second Class Upper", "2:1", "2.1", "Second Class (Upper Division)"] : /first/i.test(c.identity.grade ?? "") ? ["First Class", "1st"] : []),
  gpa: (_f, c) => saved(c.identity.cgpa),
  education_level: (f, c) => {
    const degree = c.identity.degree || c.education[0]?.degree || "";
    const level = degreeLevel(degree);
    if (!level) return f.required ? ask("Add your education once and JAMS will reuse it") : null;
    if (studying(c) && /complet|obtained|attained|highest/.test(plain(f.label ?? ""))) {
      const partway = pickOption(f.options ?? [], ["Some college", "Undergraduate (in progress)", "Currently enrolled", "In progress"]);
      if (partway >= 0) return answer(f.options![partway], 0.75, "inferred", "You have not graduated yet");
      return answer(degree, 0.65, "inferred", "You have not graduated yet, so check this one", ["Undergraduate"]);
    }
    return saved(degree, level === 4 ? ["Bachelor's degree", "Bachelors", "Undergraduate degree", "University degree"] : level === 6 ? ["Master's degree", "Masters", "Postgraduate"] : []);
  },
  has_degree: (f, c) => {
    const mine = degreeLevel(c.identity.degree || c.education[0]?.degree || "") ?? 0;
    const need = degreeLevel(f.label ?? "") ?? 4;
    return answer(mine >= need && !studying(c) ? "Yes" : "No", mine ? 0.86 : 0.6, "inferred", mine ? (studying(c) ? "You have not graduated yet" : "From your education") : "No qualification in your profile");
  },
  is_student: (_f, c) => answer(studying(c) ? "Yes" : "No", c.education.length || c.identity.graduation_year ? 0.88 : 0.6, "inferred", "From your graduation year"),
  graduation: (f, c) => {
    const g = graduation(c);
    if (isYesNo(f.options ?? [])) return answer(g && !studying(c) ? "Yes" : "No", 0.8, "inferred", "From your graduation year");
    if (!g) return f.required ? ask("Add your graduation year once and JAMS will reuse it") : null;
    if (f.type === "text" && !/dd|mm/i.test(f.placeholder ?? "")) return saved(g.y);
    return dateAnswer(g, f, c, 0.92, "profile", "From your profile");
  },

  /* work entries */
  employer: (f, c) => {
    const q = plain(f.label ?? "");
    if (/previous|prior|last|former/.test(q) && !/current|present/.test(q)) return saved(c.identity.previous_employer || c.experiences.filter((e) => !current(e))[0]?.company || c.experiences[1]?.company) ?? (f.required ? guess("None", "No previous employer saved") : null);
    const i = entryIndex(f);
    return saved((i === 0 && c.identity.current_employer) || c.experiences[i]?.company) ?? (f.required && i === 0 ? guess("None", "No employer in your profile") : null);
  },
  job_title: (f, c) => {
    const q = plain(f.label ?? "");
    if (/previous|prior|last|former/.test(q) && !/current|present/.test(q)) return saved(c.identity.previous_job_role || c.experiences.filter((e) => !current(e))[0]?.title || c.experiences[1]?.title) ?? (f.required ? guess("None", "No previous role saved") : null);
    const i = entryIndex(f);
    return saved((i === 0 && c.identity.current_job_role) || c.experiences[i]?.title || (i === 0 && c.identity.headline) || "");
  },
  headline: (_f, c) => saved(c.identity.headline || c.experiences[0]?.title),
  applying_for: (_f, c) => (c.job.title ? answer(c.job.title, 0.88, "inferred", "From this posting", ["Other"]) : null),
  currently_here: (f, c) => {
    const e = c.experiences[entryIndex(f)];
    return e ? answer(current(e) ? "Yes" : "No", 0.9, "inferred", "From your work history") : null;
  },
  entry_start: (f, c) => entryDate(f, c, "start_date"),
  entry_end: (f, c) => entryDate(f, c, "end_date"),
  responsibilities: (f, c) => {
    const previous = /previous|prior|last|former/.test(plain(f.label ?? ""));
    const own = saved(previous ? c.identity.previous_responsibilities : c.identity.current_responsibilities);
    return own ?? saved(write.responsibilities(factsOf(c), previous ? 1 : entryIndex(f))) ?? written(write.aboutYou(factsOf(c)));
  },
  certifications: (f, c) => saved(c.identity.other_qualifications || c.identity.certifications) ?? (f.required ? guess("None", "No certifications saved", ["N/A", "Not applicable", "No"]) : null),
  skills_list: (f, c) => {
    const names = write.relevantSkills(factsOf(c), 12).top;
    return names.length ? { ...(answer(names.join(", "), 0.9, "profile", "From your skills") as any), multi: c.skills.map((s) => s.name) } : null;
  },
  hobbies: (f, c) => saved(c.identity.hobbies) ?? (f.required ? guess("Reading and learning new skills", "No hobbies saved") : null),

  /* written answers */
  cover_letter: (_f, c) => written(write.coverLetter(factsOf(c)), "Written for this job from your profile. Read it before you apply"),
  about_you: (_f, c) => written(write.aboutYou(factsOf(c))),
  why_company: (_f, c) => written(write.whyCompany(factsOf(c))),
  why_role: (_f, c) => written(write.whyRole(factsOf(c))),
  achievement: (f, c) => written(write.achievement(factsOf(c))) ?? (f.required ? written(write.aboutYou(factsOf(c)), "Your profile has no achievements to draw on. Rewrite this one") : null),
  strength: (_f, c) => written(write.strength(factsOf(c))),
  weakness: () => written(write.weakness(), "A stock answer. Replace it with your own"),
  leaving: () => written(write.leaving(), "A neutral answer. Edit it if you like"),
  employment_gap: (f) => (isYesNo(f.options ?? []) ? no("No gap assumed") : f.required ? guess("No significant gaps", "No gap assumed") : null),
  additional: (f, c) => (f.required ? written(write.aboutYou(factsOf(c))) : blank("Optional, nothing to add")),

  /* consent and signature */
  consent: () => guess("Yes", "You are agreeing to this. Read it before you apply", ["I agree", "I accept", "I acknowledge", "I consent", "I certify", "Agree", "Accept"], 0.75),
  consent_future: (f) => (f.type === "checkbox" && !f.required ? blank("Optional consent, left unticked") : yes("Lets them contact you about other roles")),
  consent_marketing: (f) => (f.type === "checkbox" && !f.required ? blank("Optional marketing, left unticked") : no("Marketing messages are not needed to apply", 0.75)),
  signature: (_f, c) => saved(c.identity.full_name || c.identity.name),
  signature_date: (f, c) => dateAnswer(whenOf(c.today), f, c, 0.95, "inferred", "Today's date"),
};

function entryDate(f: FormField, c: Ctx, side: "start_date" | "end_date"): Answer | null {
  const study = /education|school|university/i.test(`${f.section ?? ""} ${f.name ?? ""} ${f.id ?? ""}`);
  const row = (study ? c.education : c.experiences)[entryIndex(f)];
  if (!row) return null;
  const w = parseWhen(row[side]) ?? (study && side === "end_date" ? graduation(c) : null);
  if (!w) return side === "end_date" && !study ? blank("You still work here") : null;
  return dateAnswer(w, f, c, 0.92, "profile", "From your profile");
}

/** Answers for a recognised intent. */
export function inferIntent(intent: string, f: FormField, ctx: Ctx): Answer | null {
  // a consent word inside a free-text question ("how do you understand…") is not a consent
  if (intent === "consent" && (f.type === "textarea" || f.type === "text")) return null;
  return HANDLERS[intent]?.(f, ctx) ?? null;
}

/* ------------------------------------------------------------ nothing matched */

const NEGATIVE = /\b(convict|terminat|dismiss|disciplin|lawsuit|litigation|bankrupt|restriction|conflict|relatives?\b|related to\b|refus|denied|failed|suspend|debt|objection|unable|prevent|limit|illness|pregnan)/;
const WILLING = /^(are you|can you|will you|would you|could you|do you|have you|is your|did you|may we)\b.{0,60}\b(able|willing|comfortable|available|happy|open|ready|prepared|okay|ok|agree|commit|interested|enjoy|understand|confident|contact|read)\b|^(can|will|would|could|may) (you|we)\b/;

/** Last resort: still an honest, clearly flagged attempt. */
export function guessAnything(f: FormField, ctx: Ctx): Answer {
  const label = f.label ?? "";
  const q = questionKey(label);
  const opts = f.options ?? [];
  const real = opts.filter((o) => !isPlaceholder(o));

  if (f.type === "checkbox") return f.required ? guess("Yes", "Required to continue. Read what it says", [], 0.5) : blank("Optional box, left unticked");

  if (isYesNo(real)) {
    const skill = skillIn(label, ctx);
    if (skill) return answer("Yes", 0.86, "inferred", `${skill.name} is in your profile`);
    const topic = /experience|worked|familiar|proficien|knowledge|^have you (personally |ever |previously )?(built|led|managed|used|developed|designed|run|shipped|owned|created)/.test(q) ? (namedTopic(label) ?? q.replace(/^\w+ \w+ /, "")) : null;
    if (!topic && NEGATIVE.test(q)) return no("The usual answer. Check it", 0.5);
    if (topic && ctx.skills.length) {
      const key = topic.split(" ").filter((w) => w.length > 4 && !/^(experience|working|multiple|including|across|personally|previous|professional|environment)$/.test(w));
      const hit = key.length > 0 && key.filter((w) => corpus(ctx).includes(` ${w} `)).length / key.length >= 0.34;
      return hit ? yes("Something like it is in your profile", 0.6) : no("Not in your profile. Change it if you have done this", 0.45);
    }
    if (WILLING.test(q)) return yes("Assumed you are willing. Check it", 0.5);
    return no("No basis in your profile. Check it", 0.4);
  }

  if (real.length) {
    const known = corpus(ctx);
    const mine = real.filter((o) => plain(o).length > 1 && known.includes(` ${plain(o)} `));
    if (f.type === "checkboxes") {
      if (mine.length) return { ...(answer(mine.join(", "), 0.75, "inferred", "These are in your profile") as any), multi: mine };
      const none = real.find((o) => /^(none|n a|not applicable|other)\b/.test(plain(o)));
      return none ? guess(none, "Nothing here is in your profile", [], 0.5) : f.required ? guess(real[0], "A placeholder so the form can be sent. Check it", [], 0.3) : blank("Nothing here is in your profile");
    }
    if (mine.length) return answer(mine[0], 0.7, "inferred", "This is in your profile");
    // where you live only answers questions about place, not "which university?"
    const place = /\b(countr|location|office|region|city|where|area|branch|market)/.test(q) ? [ctx.job.location ?? "", ctx.identity.location ?? "", ctx.home ? countryName(ctx.home) : ""] : [];
    const near = pickOption(opts, [ctx.job.title ?? "", ctx.identity.headline ?? "", ...place].filter(Boolean));
    if (near >= 0) return guess(opts[near], "Closest to your profile", [], 0.55);
    const neutral = real.find((o) => /^(n a|not applicable|other|none|none of the above|any|no preference|not sure)\b/.test(plain(o))) ?? real.find((o) => meaningOf(o) === "decline");
    if (neutral) return guess(neutral, "No basis in your profile, so the neutral choice", [], 0.45);
    return f.required ? guess(real[0], "A placeholder so the form can be sent. Check it", [], 0.3) : blank("Optional, and nothing in your profile answers it");
  }

  if (f.type === "number") return f.required ? ask("A number only you know") : blank("Optional, and nothing in your profile answers it");
  if (f.type === "date" || f.type === "month") return f.required ? ask("A date only you know") : blank("Optional, and nothing in your profile answers it");
  if (/^(if|please explain|please provide details|explain|specify|details)\b|if (yes|so|no|other|applicable)\b/.test(q)) return f.required ? guess("N/A", "Only applies if you answered yes above", [], 0.6) : blank("Only applies in some cases");
  if (f.type === "url") return ask("A link only you know");
  const open = f.type === "textarea" || /\?|\b(why|how|what|describe|explain|tell|share)\b/i.test(label);
  if (open && (f.required || f.type === "textarea")) {
    const text = /\bhow\b.*\b(would|do|did)\b|approach|handle|ensure/.test(q) ? write.strength(factsOf(ctx)) : write.aboutYou(factsOf(ctx));
    if (text) return answer(text, 0.45, "written", "A general answer from your profile. Rewrite it for this question");
  }
  return f.required ? ask("JAMS could not work this one out") : blank("Optional, and nothing in your profile answers it");
}
