import { plain } from "./countries";

/**
 * Choosing from what a form actually offers. A saved "Yes" has to find
 * "Yes, I am legally authorised", "B.Sc." has to find "Bachelor's Degree" and
 * "4 years" has to find "3-5 years", and none of them may land on a placeholder.
 */

export type Meaning = "yes" | "no" | "decline";

const PLACEHOLDER = /^(|select|choose|please (select|choose).*|select (an? |one|your ).*|choose (an? |one|your ).*|select option|none selected|start typing.*|loading.*|no options|pick (one|an option))$/;
export const isPlaceholder = (text: string): boolean => PLACEHOLDER.test(plain(text));

const DECLINE = /\b(prefer not|decline|declined|do not wish|don t wish|do not want to|don t want to|rather not|choose not|not to (say|disclose|answer|specify|state|identify)|undisclosed|not specified|no answer|opt out)\b/;

/** What a sentence-shaped option says once the wording is stripped away. */
export function meaningOf(text: string): Meaning | null {
  const t = plain(text);
  if (!t) return null;
  if (DECLINE.test(t)) return "decline";
  if (/^not (sure|applicable|yet)\b|^(n a|unsure|maybe)$/.test(t)) return null;
  if (/^(no|n|false|none|never|nope)\b/.test(t)) return "no";
  if (/^(yes|y|true|yeah|yep)\b/.test(t)) return "yes";
  if (/\b(i am not|i m not|i do not|i don t|i have not|i haven t|i have never|i will not|i won t|i cannot|i can t|am not|do not|don t|not a|not an|unable|disagree|not (willing|able|authori[sz]ed|eligible))\b/.test(t) || /^not\b/.test(t)) return "no";
  if (/\b(i am|i m|i do|i have|i will|i can|i agree|i consent|i accept|i acknowledge|i confirm|i certify|agree|accept|acknowledge|willing|able to|identify as)\b/.test(t)) return "yes";
  return null;
}

/** True when the choices are a yes/no question, possibly with "maybe"/"prefer not". */
export function isYesNo(options: string[]): boolean {
  const real = options.filter((o) => !isPlaceholder(o));
  const seen = real.map(meaningOf);
  return real.length >= 2 && real.length <= 4 && seen.includes("yes") && seen.includes("no");
}

export function pickMeaning(options: string[], want: Meaning): number {
  // an option that says just "Yes" beats "Yes, but only with sponsorship"
  let best = -1;
  options.forEach((o, i) => {
    if (isPlaceholder(o) || meaningOf(o) !== want) return;
    if (best < 0 || plain(o).length < plain(options[best]).length) best = i;
  });
  return best;
}

/** Token similarity in [0,1]: Jaccard on words, Dice on bigrams, whichever is kinder. */
export function similarity(a: string, b: string): number {
  const A = plain(a);
  const B = plain(b);
  if (!A || !B) return 0;
  if (A === B) return 1;
  const ta = new Set(A.split(" "));
  const tb = new Set(B.split(" "));
  const inter = [...ta].filter((t) => tb.has(t)).length;
  const jaccard = inter / new Set([...ta, ...tb]).size;
  const grams = (s: string) => Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));
  const ga = grams(A);
  const pool = grams(B);
  const total = ga.length + pool.length;
  let hits = 0;
  for (const g of ga) {
    const at = pool.indexOf(g);
    if (at >= 0) {
      hits++;
      pool.splice(at, 1);
    }
  }
  return Math.max(jaccard, total ? (2 * hits) / total : 0);
}

const DEGREES: [RegExp, number][] = [
  [/\b(ph ?d|d ?phil|doctora\w*|doctor of)\b/, 7],
  [/\b(master\w*|m ?sc|m ?a|m ?eng|m ?tech|mba|m ?ed|m ?phil|ll ?m)\b/, 6],
  [/\b(post ?graduate|pgd)\b/, 5],
  [/\b(bachelor\w*|b ?sc|b ?s|b ?a|b ?eng|b ?tech|b ?ed|ll ?b|mbbs|undergraduate degree|first degree|university degree|4 year degree)\b/, 4],
  [/\b(hnd|higher national|associate\w*|a ?s|a ?a|nce)\b/, 3],
  [/\b(ond|national diploma|diploma|certificate|some college|vocational|trade school)\b/, 2],
  [/\b(high school|secondary|ssce|waec|neco|ged|o ?level|a ?level)\b/, 1],
];
/** 1 = secondary school … 7 = doctorate, null when the text is not a qualification. */
export function degreeLevel(text: string): number | null {
  const t = plain(text);
  for (const [re, level] of DEGREES) if (re.test(t)) return level;
  return null;
}

/** "₦1.5m", "120k", "1,200,000" to a number. */
function toNumber(raw: string, suffix?: string): number {
  const n = Number(raw.replace(/,/g, ""));
  const s = (suffix ?? "").toLowerCase();
  return s === "k" ? n * 1_000 : s === "m" ? n * 1_000_000 : n;
}
export function numbersIn(text: string): number[] {
  return [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s?([kKmM]\b)?/g)].map((m) => toNumber(m[1], m[2]));
}

/** Pick the bracket ("3-5 years", "10+", "Less than 1 year") that holds `n`. */
export function pickRange(options: string[], n: number): number {
  let exact = -1;
  let openEnded = -1;
  options.forEach((o, i) => {
    if (isPlaceholder(o)) return;
    const t = o.toLowerCase();
    const nums = numbersIn(o);
    if (!nums.length) {
      if (n === 0 && /\b(none|no experience|zero|entry)\b/.test(t)) exact = exact < 0 ? i : exact;
      return;
    }
    const [lo, hi] = nums;
    if (nums.length >= 2 && n >= lo && n <= hi && exact < 0) exact = i;
    else if (nums.length === 1) {
      if (/less|under|below|up to|fewer|</.test(t)) {
        if (n < lo && exact < 0) exact = i;
      } else if (/\+|more|over|above|at least|plus|>/.test(t)) {
        if (n >= lo) openEnded = i;
      } else if (n === lo && exact < 0) exact = i;
    }
  });
  return exact >= 0 ? exact : openEnded;
}

/**
 * Best option for any of the candidate phrasings, best candidate first.
 * exact → same yes/no meaning → whole-phrase containment → qualification level
 * → fuzzy. Returns -1 rather than settling for something unrelated.
 */
export function pickOption(options: string[], candidates: string[]): number {
  const usable = options.map((o, i) => ({ i, t: isPlaceholder(o) ? "" : plain(o) })).filter((o) => o.t);
  const wants = candidates.map((c) => ({ raw: c, t: plain(c) })).filter((c) => c.t);
  for (const w of wants) {
    const hit = usable.find((o) => o.t === w.t);
    if (hit) return hit.i;
  }
  for (const w of wants) {
    if (/^(yes|no|true|false)$/.test(w.t)) {
      const hit = pickMeaning(options, w.t === "yes" || w.t === "true" ? "yes" : "no");
      if (hit >= 0) return hit;
      continue;
    }
    if (DECLINE.test(w.t)) {
      const hit = pickMeaning(options, "decline");
      if (hit >= 0) return hit;
      continue;
    }
    // whole phrase either way round; two letters or fewer is noise ("no" in "no notice")
    const contains = usable
      .filter((o) => (w.t.length >= 3 && ` ${o.t} `.includes(` ${w.t} `)) || (o.t.length >= 3 && ` ${w.t} `.includes(` ${o.t} `)))
      .sort((a, b) => Math.abs(a.t.length - w.t.length) - Math.abs(b.t.length - w.t.length));
    if (contains.length) return contains[0].i;
    const level = degreeLevel(w.raw);
    if (level) {
      const same = usable.filter((o) => degreeLevel(o.t) === level).sort((a, b) => similarity(b.t, w.t) - similarity(a.t, w.t));
      if (same.length) return same[0].i;
    }
  }
  let best = { i: -1, s: 0.72 };
  for (const w of wants) {
    if (w.t.length < 4) continue;
    for (const o of usable) {
      const s = similarity(o.t, w.t);
      if (s > best.s) best = { i: o.i, s };
    }
  }
  if (best.i >= 0) return best.i;
  // a saved sentence ("Yes, I live locally") answering a plain Yes/No question
  for (const w of wants) {
    const m = meaningOf(w.raw);
    if (!m) continue;
    const hit = pickMeaning(options, m);
    if (hit >= 0) return hit;
  }
  return -1;
}
