import { plain } from "./countries";

/**
 * Written answers (cover letters, "why us?", "tell us about yourself") put
 * together from what the profile actually says. Nothing here claims a skill,
 * employer or number that is not in the profile, and every result is shown to
 * the candidate as a draft to read before they apply.
 */

export interface JobContext {
  title?: string;
  company?: string;
  location?: string;
  url?: string;
  description?: string;
  salary_text?: string;
  source?: string;
}

export interface Facts {
  name: string;
  headline: string;
  place: string;
  years: number;
  skills: string[];
  experience: { title: string; company: string; bullets: string[]; current: boolean }[];
  school: string;
  degree: string;
  field: string;
  studying: boolean;
  pitch: string;
  job: JobContext;
}

const sentence = (s: string) => {
  const t = s.trim().replace(/\s+/g, " ");
  return !t ? "" : /[.!?]$/.test(t) ? t : `${t}.`;
};
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const article = (s: string) => (/^[aeiou]/i.test(s) ? "an" : "a");
const company = (f: Facts) => f.job.company?.trim() || "your company";
const role = (f: Facts) => (f.job.title?.trim() ? `the ${f.job.title.trim()} role` : "this role");

/** Skills the posting itself mentions come first: they are the ones worth naming. */
export function relevantSkills(f: Facts, max = 4): { shared: string[]; top: string[] } {
  const hay = ` ${plain(`${f.job.title ?? ""} ${f.job.description ?? ""}`)} `;
  const shared = f.skills.filter((s) => plain(s) && hay.includes(` ${plain(s)} `));
  return { shared: shared.slice(0, max), top: [...shared, ...f.skills.filter((s) => !shared.includes(s))].slice(0, max) };
}

/** The one bullet that best matches the posting, whole and unedited. */
function bestBullet(f: Facts): { text: string; at: Facts["experience"][number] } | null {
  const hay = new Set(plain(`${f.job.title ?? ""} ${f.job.description ?? ""}`).split(" ").filter((w) => w.length > 3));
  let best: { text: string; at: Facts["experience"][number]; score: number } | null = null;
  for (const at of f.experience)
    for (const text of at.bullets) {
      if (text.trim().length < 15) continue;
      const score = plain(text).split(" ").filter((w) => hay.has(w)).length + (/\d/.test(text) ? 1 : 0);
      if (!best || score > best.score) best = { text, at, score };
    }
  return best;
}

function intro(f: Facts): string {
  const out: string[] = [];
  const title = f.headline || f.experience[0]?.title || "";
  if (title) out.push(`I am ${article(title)} ${title}${f.place ? ` based in ${f.place}` : ""}.`);
  else if (f.studying && f.field) out.push(`I am studying ${f.field}${f.school ? ` at ${f.school}` : ""}.`);
  const { top } = relevantSkills(f);
  if (f.years >= 1 && top.length) out.push(`I have ${f.years} ${f.years === 1 ? "year" : "years"} of experience, mostly with ${list(top)}.`);
  else if (top.length) out.push(`I work mainly with ${list(top)}.`);
  return out.join(" ");
}

function proof(f: Facts): string {
  const b = bestBullet(f);
  if (b) return `${b.at.current ? "In my current role" : "In my role"} as ${b.at.title} at ${b.at.company}, one piece of work I would point to is this: ${sentence(b.text)}`;
  const e = f.experience[0];
  if (e) return `${e.current ? "I currently work" : "I have worked"} as ${e.title} at ${e.company}.`;
  if (f.degree || f.field) return `${f.studying ? "I am completing" : "I completed"} ${[f.degree, f.field && `in ${f.field}`].filter(Boolean).join(" ")}${f.school ? ` at ${f.school}` : ""}.`;
  return "";
}

const join = (...xs: string[]) => xs.filter(Boolean).join(" ");

export function aboutYou(f: Facts): string {
  return f.pitch ? sentence(f.pitch) : join(intro(f), proof(f));
}

export function whyCompany(f: Facts): string {
  const { shared, top } = relevantSkills(f, 3);
  const match = shared.length
    ? `The posting asks for ${list(shared)}, which is work I already do.`
    : top.length
      ? `My background in ${list(top)} is a good fit for what the role involves.`
      : "";
  return join(`I am applying to ${company(f)} because ${role(f)} matches the direction I want my work to go in.`, match, proof(f), `I would like to do that kind of work at ${company(f)} and keep growing with the team.`);
}

export function whyRole(f: Facts): string {
  const { shared, top } = relevantSkills(f);
  const strong = shared.length ? shared : top;
  return join(strong.length ? `I am a good fit for ${role(f)} because I bring hands-on experience with ${list(strong)}.` : `I am a good fit for ${role(f)} because of the experience I already have.`, proof(f), "I learn quickly, I ask questions early and I finish what I take on.");
}

export function achievement(f: Facts): string {
  const b = bestBullet(f);
  return b ? join(`As ${b.at.title} at ${b.at.company}: ${sentence(b.text)}`, "I am happy to walk through how it was done and what I learned.") : "";
}

export function strength(f: Facts): string {
  const { top } = relevantSkills(f, 3);
  return join(top.length ? `My strongest areas are ${list(top)}.` : "I am reliable and I learn quickly.", proof(f));
}

export const weakness = () => "I can spend too long polishing something before I show it. I now share early drafts and set a time limit, which gets me useful feedback sooner.";
export const leaving = () => "I am looking for a role with more responsibility and room to grow.";

export function responsibilities(f: Facts, index: number): string {
  const e = f.experience[index];
  if (!e) return "";
  return e.bullets.length ? e.bullets.map(sentence).join("\n") : "";
}

export function coverLetter(f: Facts): string {
  const { shared } = relevantSkills(f);
  const paras = [
    `Dear ${f.job.company ? `${f.job.company} hiring team` : "hiring team"},`,
    join(`I am applying for ${role(f)}${f.job.company ? ` at ${f.job.company}` : ""}.`, f.pitch ? sentence(f.pitch) : intro(f)),
    join(proof(f), shared.length ? `Your posting mentions ${list(shared)}, and I use ${shared.length > 1 ? "them" : "it"} in my own work.` : ""),
    `I would welcome the chance to talk about how I can help${f.job.company ? ` ${f.job.company}` : ""}. Thank you for reading my application.`,
    `Sincerely,\n${f.name}`,
  ];
  return paras.filter((p) => p.trim()).join("\n\n");
}

/** Keep whole sentences while staying inside the field's own limit. */
export function fit(text: string, max: number | undefined): string {
  if (!max || max <= 0 || text.length <= max) return text;
  let out = "";
  for (const s of text.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [text]) {
    if ((out + s).trimEnd().length > max) break;
    out += s;
  }
  return out.trim() || text.slice(0, max).replace(/\s+\S*$/, "");
}

/** Saved answers keep {{company}} and {{role}} so the next employer gets their own name. */
export function toTemplate(text: string, job: JobContext): string {
  let out = text;
  for (const [value, token] of [[job.company, "{{company}}"], [job.title, "{{role}}"]] as const) {
    const v = value?.trim();
    if (v && v.length >= 3) out = out.split(v).join(token);
  }
  return out;
}
export function fromTemplate(text: string, job: JobContext): string {
  return text.replace(/\{\{company\}\}/g, job.company?.trim() || "your company").replace(/\{\{role\}\}/g, job.title?.trim() || "this role");
}
