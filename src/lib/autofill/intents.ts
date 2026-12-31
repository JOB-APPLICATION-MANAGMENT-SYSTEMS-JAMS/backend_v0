import { countryIn, plain } from "./countries";

/**
 * What is this question actually asking? Application forms word the same thing
 * a hundred ways, so everything downstream (saved answers, profile values,
 * guesses) keys on the intent instead of the wording.
 * Rules run top to bottom and the first hit wins: put the narrow ones first.
 */

export interface FormField {
  name?: string;
  id?: string;
  label?: string;
  autocomplete?: string;
  placeholder?: string;
  /** text | textarea | email | tel | url | number | date | month | select | radio | checkbox | checkboxes | combobox | file */
  type?: string;
  /** nearest heading or legend: "Work experience 2", "Education" */
  section?: string;
  options?: string[];
  required?: boolean;
  maxlength?: number;
  accept?: string;
}

/** Never filled, never stored, whatever the profile says. */
const BLOCKED =
  /\b(password|passwd|passcode|pwd|card number|credit ?card|debit card|cvv|cvc|security code|one time (code|password)|otp|verification code|captcha|recaptcha|social security|ssn|social insurance number|national insurance (number|no)|bvn|bank verification|nin|national id(entification|entity)? (number|no)|passport (number|no)|account number|sort code|routing number|iban|swift code|mother s maiden|tax id\w*( number)?|tin)\b/;

export const isBlocked = (f: FormField): boolean => {
  if (f.type === "password" || /password|one-time-code|cc-/.test(f.autocomplete ?? "")) return true;
  const code = splitName(`${f.name ?? ""} ${f.id ?? ""}`);
  // codes and ids are only trusted for the unambiguous words, a label for all of them
  return BLOCKED.test(plain(f.label ?? "")) || /\b(password|passwd|pwd|credit ?card|card number|cvv|cvc|ssn|captcha|otp)\b/.test(code);
};

/** `jobApplication[first_name]` / `candidate.firstName` to "job application first name". */
export const splitName = (s: string): string =>
  plain(s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-.[\]:/]+/g, " "));

/** The question without its decoration, stable enough to be a database key. */
export function questionKey(label: string): string {
  return plain(label.replace(/\((required|optional)\)|\*|✱/gi, " "))
    .replace(/\b(required|optional|this field is|please (select|specify|choose|enter|indicate)( one)?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

type Rule = [intent: string, test: RegExp | ((q: string, f: FormField) => boolean)];
const words = (q: string) => q.split(" ").length;
const short = (re: RegExp, max = 7) => (q: string) => words(q) <= max && re.test(q);

const RULES: Rule[] = [
  /* files, only reachable for file inputs */
  ["file_cover_letter", (q, f) => f.type === "file" && /cover|motivation|letter of (interest|intent)/.test(q)],
  ["file_transcript", (q, f) => f.type === "file" && /transcript|academic record|result/.test(q)],
  ["file_certificate", (q, f) => f.type === "file" && /certificat|credential|licen[cs]e|nysc/.test(q)],
  ["file_photo", (q, f) => f.type === "file" && (/photo|passport|headshot|picture|avatar|selfie/.test(q) || (/image/.test(f.accept ?? "") && !/pdf|doc/.test(f.accept ?? "")))],
  ["file_portfolio", (q, f) => f.type === "file" && /portfolio|work sample|sample of|writing sample/.test(q)],
  ["file_resume", (q, f) => f.type === "file" && /resume|r sum|\bcv\b|curriculum|autofill|upload|attach|drop|file/.test(q)],
  ["file_other", (_q, f) => f.type === "file"],

  /* self-identification */
  ["veteran", /veteran|(served|service) in the (military|armed)|military (service|status)|armed forces/],
  ["accommodation", /accommodation|adjustments? (to|for|during|in)|assistance (to|with|during) (the|your|this)? ?(application|interview|process)/],
  ["disability", /disabilit|\bdisabled\b/],
  ["race", /\b(race|racial|ethnicity|ethnic (group|background|origin|identity))\b/],
  ["hispanic", /hispanic|latin[oax]\b/],
  ["transgender", /transgender/],
  ["orientation", /sexual orientation|lgbt/],
  ["pronouns", /pronoun/],
  ["salutation", (q, f) => short(/^(title|salutation|prefix|honorific)$/)(q) && (f.options ?? []).some((o) => /^(mr|mrs|ms|miss|dr)\b/i.test(o.trim()))],
  ["gender", (q) => /\b(gender|sex)\b/.test(q) && !/regardless|without regard|equal/.test(q)],
  ["marital_status", /marital/],
  ["religion", short(/\b(religion|faith|denomination)\b/)],

  /* right to work */
  ["work_auth", /(authori[sz]ed|authori[sz]ation|eligib\w*|entitled|legal(ly)? (right|able|permitted|allowed)|\bright|permi(t|ssion|tted)) .{0,40}\bwork\b.{0,120}without .{0,40}sponsor/],
  ["sponsorship", /sponsor/],
  ["visa_type", /((type|kind|category) of (visa|work permit)|visa (type|category)|which visa|current visa|immigration status|citizenship status)/],
  ["work_auth", /((authori[sz]ed|authori[sz]ation|eligib\w*|entitled|legal(ly)? (right|able|permitted|allowed)|\bright|permi(t|ssion|tted)) .{0,40}\bwork\b|work (authori[sz]ation|permit|eligibility|rights?)|employment eligibility|visa status)/],
  ["citizenship", /\b(are you|do you hold).{0,30}(citizen|national of|permanent resident)/],

  /* record */
  ["criminal", /convict|felony|misdemean|criminal|\bcrime|arrest|pending charges/],
  ["terminated", /(terminated|dismissed|fired|asked to resign|discharged|let go).{0,60}(employ|job|position|work|company)|ever been (fired|terminated|dismissed)/],
  ["non_compete", /non ?compete|non ?solicit|restrictive covenant|agreement.{0,50}(restrict|prevent|limit|prohibit)|contractual (obligation|restriction)/],
  ["conflict", /conflicts? of interest|politically exposed|government official|public official|debarred|sanction/],
  ["background_check", /background (check|screening|investigation|verification)|reference check/],
  ["drug_test", /drug (test|screen)|substance (test|screen)/],

  /* history with this employer */
  ["previously_applied", /(previously|ever|before|already|last \d+ months|past).{0,40}\b(applied|interviewed)\b|\b(applied|interviewed)\b.{0,50}(before|previously|in the past|last \d+)/],
  ["previously_worked", /(have you|did you|were you|are you).{0,30}(previously|ever|before|currently|formerly|former|a past|a current).{0,40}\b(work(ed|ing)?|employ(ed|ee|ment)?|intern(ed)?|contract(ed|or)?)\b.{0,20}\b(for|by|at|with|of|here)\b|(former|current|previous|past) (employee|intern|contractor)/],
  ["referrer_name", /((name|who).{0,30}(referr\w*|referral|employee)|referr(er|al|ed by|ing).{0,20}(name|email|employee)|^referred by$|^referral$)/],
  ["know_employee", /(\bknow\b|related|relative|family member|friend|spouse|relationship).{0,70}(employ|work(s|ing)?|compan|staff|team|director)|employee referral|(were|are) you (being )?referred/],

  /* referees before contact details: "Referee email" is not my email */
  ["referee", /\brefere(e|nce)s?\b.{0,30}\b(name|email|e mail|phone|mobile|telephone|address|relationship|company|organi[sz]ation|title|occupation|position)\b|^refere(e|nce)s?( \d)?$/],
  ["next_of_kin", /next of kin|emergency contact/],

  /* age */
  ["over_18", /(at least|over|above|older than|minimum( age)?( of)?).{0,15}\b(16|18|21)\b(?!.{0,12}(month|hour))|\b(16|18|21) ?(years|yrs)( of age| old| or older| and above)|legal (working )?age/],
  ["dob_day", (q, f) => /birth|\bdob\b/.test(q) && /\bday\b/.test(q) && (f.options?.length ?? 0) > 0],
  ["dob_month", (q, f) => /birth|\bdob\b/.test(q) && /\bmonth\b/.test(q) && ((f.options?.length ?? 0) > 0 || words(q) <= 4)],
  ["dob_year", (q) => /birth|\bdob\b/.test(q) && /\byear\b/.test(q) && words(q) <= 5],
  ["date_of_birth", /date of birth|birth ?da(te|y)|\bdob\b/],
  ["place_of_birth", /place of birth|birth ?place/],
  ["age", /^(your |current )*age( range| group| bracket)?$|how old are you/],

  /* experience amounts */
  ["years_experience", (q) => /\b(years?|yrs)\b/.test(q) && /experience|work(ed|ing)|using|used|coding|programming|professional|practi[cs]e|industry/.test(q) && !/last \d+ years|describe|tell us/.test(q)],
  ["months_experience", /experience in months|months of experience/],
  ["skill_level", (q) => /\b(rate|level of|proficien\w*|on a scale)\b|how (would you rate|comfortable|skilled|familiar|experienced|confident)/.test(q) && !/education|degree|qualification|english|language/.test(q)],

  /* logistics */
  ["notice_period", /notice period|how much notice/],
  ["start_date", /(how soon|when) (can|could|would|will|are|might) you.{0,25}(start|join|available|begin|resume)|available to (start|join|begin|resume)|availability to (start|join)|earliest .{0,20}(start|available|joining|date)|(available|preferred|desired|expected|possible|anticipated) (start|joining|resumption)|(start|joining) date.{0,20}(available|avail)|^availability( date)?$|date (you are )?available|available from/],
  ["current_salary", /\b(current|present|last|previous|existing)\b.{0,25}\b(salary|compensation|pay|remuneration|ctc|package|earnings?)\b/],
  ["salary_currency", /\bcurrency\b/],
  ["salary_expectation", /\b(salary|compensation|remuneration|ctc|wage|hourly rate|day rate|pay)\b.{0,40}\b(expect\w*|desire\w*|require\w*|range|target|minimum|ask)|\b(expect\w*|desire\w*|target|require\w*|minimum)\b.{0,40}\b(salary|compensation|pay|remuneration|ctc|rate|wage|package)\b|^salary$|how much .{0,30}(earn|paid|like to make)/],
  ["employment_type", /(employment|job|contract|position) type|type of (employment|contract|position|work)|(looking for|open to|interested in|prefer).{0,30}(full ?time|part ?time|contract|internship)/],
  ["relocation", /relocat|willing to move|live locally/],
  ["travel", /\btravel/],
  ["work_mode", /work (mode|arrangement|model|setup|location preference)|(preferred|preference).{0,20}(remote|hybrid|on ?site)|remote.{0,12}hybrid.{0,12}(on ?site|office)/],
  ["remote_ready", /(work|working) (from home|remote)|remote(ly)? (work|role|position|environment)|(reliable|stable|good|high speed).{0,20}(internet|connection|power|electricity)|own (laptop|computer)|quiet (work|place)/],
  ["located_in", /are you (currently |presently )?(based|located|living|resid\w*|a resident) (out of|in|of|within)|do you (currently )?(live|reside) (in|within)/],
  ["onsite", /on ?site|(in|to|from) (the |our |an? )?([a-z]+ ){0,3}office|in person|hybrid|commut|days (a|per|each) week|come in ?to|within .{0,20}(distance|miles|km)/],
  ["shifts", /overtime|weekend|night shift|\bshifts?\b|rotat|flexible hours|on call|public holiday|time ?zone overlap|work.{0,20}(hours|schedule)/],
  ["physical", /lift .{0,25}(lbs|pounds|kg|kilo)|physical (demand|requirement)|essential (function|dut)|perform the (essential|job|dut)/],
  ["drivers_license", /driv(er|ing|ers)( s)? licen[cs]e/],
  ["own_car", /(own|access to|have).{0,20}\b(car|vehicle)\b|reliable (means of )?transport/],
  ["nysc", /\bnysc\b|national youth service|youth corp/],
  ["security_clearance", /clearance/],
  ["heard_about", /how .{0,25}(hear|find out|find|learn|come across|discover|know).{0,40}(about|this|us|job|role|position|opening|vacancy)|where did you (hear|find|see|learn)|^(referral |application |job |applicant )?source$|heard (about|of)/],
  ["time_zone", /time ?zone/],

  /* languages */
  ["english_level", /\benglish\b/],
  ["languages", (q) => (/\blanguages?\b/.test(q) && !/programming|coding|script/.test(q)) || (LANGUAGE.test(q) && /fluen|speak|spoken|native|proficien|conversational|business level/.test(q))],

  /* signing off */
  ["signature_date", (q, f) => /date signed|signature date|today s date|date of (signature|application)|^current date$/.test(q) || (/^date$/.test(q) && /sign|declar|certif|acknowledg|disabilit|self.?ident/i.test(f.section ?? ""))],
  ["signature", /signature|sign (here|below)|type your (full )?(legal )?name|\be ?sign/],

  /* written answers, long questions first so "name a project" never becomes a name */
  ["cover_letter", /cover letter|motivation(al)? letter|letter of (motivation|interest|intent)/],
  ["weakness", /weakness|areas? (of|for) (improvement|growth|development)/],
  ["strength", /\bstrengths?\b|what (makes|sets) you|good at/],
  ["leaving", /(reason|why).{0,30}(leav|left)|looking for a (new|change)/],
  ["why_company", /\bwhy\b.{0,70}(work (here|for|at|with)|join|\bus\b|compan|interested|this (organi|team|startup)|\bour\b|want to work)|what (interests|excites|attracts|draws|motivates|drew|appeals).{0,40}|interest(ed)? in (this|the|our|join|work)/],
  ["why_role", /\bwhy\b.{0,70}(role|position|job|fit|right|suitable|candidate|hire|choose you|should we|consider)|good fit|(suitab|qualif)\w* .{0,30}(for|you)/],
  ["achievement", /\b(proud|achievement|accomplish|most (impact|challeng|difficult|complex|interesting)|a time (when|you)|example of|describe a (project|situation|problem|time)|tell us about a|hardest|biggest|project you)/],
  ["about_you", /(tell|share).{0,20}(about (yourself|you)\b)|about (yourself|you|me)\b|describe yourself|introduce yourself|\b(bio|biography|professional summary|personal (statement|summary)|profile summary|career (summary|objective)|elevator pitch)\b|^(summary|profile|about|objective)$/],
  ["additional", /anything else|additional (information|comments?|notes?|info|details)|further information|other information|^(comments?|notes?|message|remarks?)$|message to (the )?(hiring|recruit|us)|like (us )?to (know|add|share)/],
  ["employment_gap", /gaps? in (your )?(employment|career|cv|resume|work)/],

  /* consent: optional marketing is a different thing from a required declaration */
  ["consent_future", /(future|other|similar|upcoming).{0,25}(job|opportunit|role|vacanc|opening|position)s?|talent (pool|community|network|bank)|job alerts?|keep (my|your) (data|details|information|profile|resume|cv|application)/],
  ["consent_marketing", /newsletter|marketing|promotion|\bsms\b|text messages?|whatsapp|stay (in touch|connected|updated)|receive (updates|emails|communication)/],
  ["consent", /\b(agree|consent|acknowledge|accept|certify|attest|declare|hereby|authori[sz]e|understand|terms|privacy (policy|notice|statement)|data (protection|processing|privacy)|gdpr|ndpr|(have|ve) read)\b|confirm (that|i|the|you)\b|true and (accurate|correct|complete)/],

  /* contact and identity: short labels only */
  ["phone_country_code", (q, f) => (/(country|dial|dialling|phone|calling|area).{0,12}code|code.{0,8}country/.test(q) && !/postal|zip|post ?code/.test(q)) || (/^country( region)?$/.test(q) && (f.options ?? []).filter((o) => /\+\s?\d/.test(o)).length > 2)],
  ["phone_extension", short(/\bextension\b|^ext$/, 4)],
  ["phone_type", short(/(phone|device|number) (device )?type|type of phone/, 5)],
  ["email", (q) => (/\be ?mail\b/.test(q) && words(q) <= 9 && !/friend|manager|supervisor|employer/.test(q))],
  ["phone", (q) => /\b(phone|mobile|telephone|cell|whatsapp|contact) ?(number|no)?\b/.test(q) && words(q) <= 8 && !/person|name|email|preferred method/.test(q)],
  ["contact_method", /preferred (method|mode|means|way).{0,20}(contact|communicat)|how .{0,20}(like|prefer).{0,15}contact/],
  ["linkedin", /linked ?in/],
  ["github", /git ?(hub|lab)/],
  ["twitter", /twitter|\bx (profile|handle|url)\b|x com/],
  ["facebook", /facebook|\bfb\b/],
  ["other_links", short(/(other|additional|relevant) (links?|websites?|urls?|profiles?)|links? to/, 8)],
  ["website", short(/website|portfolio|personal site|home ?page|\burl\b|\blink\b|dribbble|behance|blog/, 10)],

  /* education */
  ["education_level", /(highest|level|minimum).{0,40}\b(education|qualification|degree|academic|schooling)|education(al)? (level|attainment|qualification|background)|academic (level|qualification)|what (degree|qualification)/],
  ["degree_class", /class of degree|degree class\w*|(classification|grade) of degree|^(grade|classification)$/],
  ["gpa", /\bc?gpa\b|grade point/],
  ["is_student", /(currently|are you|still).{0,25}(student|enrolled|studying|pursuing|in (school|college|university))/],
  ["graduation", /graduat|completion (date|year)|year (of )?(completion|graduated|obtained)/],
  ["has_degree", /do you (have|hold|possess).{0,30}(degree|bachelor|master|diploma|hnd|bsc|b sc|qualification)/],
  ["field_of_study", short(/\b(major|discipline|field of study|area of study|course( of study)?|concentration|speciali[sz]ation|programme?( of study)?)\b/, 9)],
  ["degree", short(/\b(degree|qualification)\b/, 8)],
  ["school", (q) => /\b(school|university|college|institution|alma mater|polytechnic)\b/.test(q) && (words(q) <= 9 || /^(which|what|please select|select|name of)\b.{0,40}(school|university|college|institution)/.test(q))],

  /* work entries */
  ["currently_here", /(currently|still|presently) (work|employ)|(current|present) (role|job|position|employer)\?*$|i (currently|still) work|is this your current/],
  ["entry_start", (q, f) => inEntry(f) && /\b(start|from|began|begin|commence)/.test(q)],
  ["entry_end", (q, f) => inEntry(f) && /\b(end|to|until|finish|left|complet)/.test(q)],
  ["responsibilities", /responsibilit|duties|describe your (role|work|current|experience|job)|(role|job|work) description|brief description/],
  ["employer", short(/(current|present|previous|prior|last|former|recent)? ?\b(employer|company( name)?|organi[sz]ation( name)?|place of work)\b/, 7)],
  ["applying_for", /(position|role|job|vacancy).{0,25}(appl(y|ied|ying)|interested|desired|sought)|(applying|apply|application) for|which (role|position|job|vacancy|team|department)|^(position|role|job title|title of role|vacancy|department)$/],
  ["job_title", short(/(job|current|present|recent|last|previous|prior|former|your|position|official)? ?\b(title|job role|role|designation|position|occupation|profession)\b/, 7)],
  ["headline", short(/headline/, 5)],
  ["certifications", /certification|professional (qualification|membership|bod)|other qualification/],
  ["skills_list", /(key|technical|relevant|core|top|list|your|main|primary).{0,25}\bskills?\b|^skills?$|tech(nology|nologies| stack)|programming languages?|(tools|frameworks|software|languages).{0,30}(you|use|familiar|proficient|experience)/],
  ["hobbies", /hobb|interests\b/],

  /* address */
  ["zip", short(/\b(zip|postal|post ?code|pin code)\b/, 6)],
  ["street2", short(/address (line )?(2|two)|apartment|apt|suite|unit\b/, 6)],
  ["state_of_origin", /state of origin/],
  ["lga", /\blga\b|local government/],
  ["nationality", short(/nationality|citizenship|country of (citizenship|origin|nationality)/, 9)],
  ["work_location", /(preferred|desired|which|what|choose|select).{0,25}\b(location|office|city|branch|region|site)\b/],
  ["country", short(/\bcountry\b/, 9)],
  ["state", short(/\b(state|province|region|county)\b/, 7)],
  ["city", short(/\b(city|town|municipality)\b/, 8)],
  ["street", short(/\b(street|address)\b/, 8)],
  ["location", (q) => (/\blocation\b|where (are|do|will|would) you (currently |plan |intend |be |to |on )*(based|live|living|located|reside|work)|place of residence|current(ly)? (resid|liv)/.test(q) && words(q) <= 14)],

  /* names last: "name" appears inside almost everything above */
  ["first_name", short(/\b(first|given|fore) ?names?\b|^fname$/, 6)],
  ["middle_name", short(/\bmiddle (name|initial)|\bother names?\b|second name/, 5)],
  ["last_name", short(/\b(last|family) ?name\b|surname|^lname$/, 6)],
  ["preferred_name", (q) => (/preferred ?(first )?name|nick ?name|known as|like to be called|goes by/.test(q) && words(q) <= 14) || /name you d? ?(would )?(prefer|like)|(like|want) (us )?to (call|refer to) you/.test(q)],
  ["name_pronunciation", /pronounc|pronunciation/],
  ["full_name", short(/^(your |full |legal |candidate |applicant |complete |first and last )*(legal )?name( in full| as it appears.*)?$|\bfull (legal )?name\b/, 9)],
];

export const LANGUAGE = /\b(french|spanish|german|arabic|portuguese|mandarin|chinese|cantonese|yoruba|igbo|hausa|swahili|dutch|italian|russian|japanese|korean|hindi|polish|turkish|swedish|danish|norwegian|finnish|greek|hebrew|ukrainian|romanian|czech|hungarian|thai|vietnamese|bengali|urdu|amharic|zulu|afrikaans)\b/i;

const inEntry = (f: FormField) => /experience|employment|work history|education|school|university|internship/i.test(`${f.section ?? ""} ${f.name ?? ""} ${f.id ?? ""}`);

const AUTOCOMPLETE: Record<string, string> = {
  name: "full_name", "given-name": "first_name", "additional-name": "middle_name", "family-name": "last_name", nickname: "preferred_name", email: "email", tel: "phone", "tel-national": "phone", "tel-country-code": "phone_country_code",
  "street-address": "street", "address-line1": "street", "address-line2": "street2", "address-level1": "state", "address-level2": "city", "postal-code": "zip", country: "country", "country-name": "country", bday: "date_of_birth", "bday-day": "dob_day", "bday-month": "dob_month", "bday-year": "dob_year", sex: "gender", organization: "employer", "organization-title": "job_title",
};

/** The intent behind a field, or null when nothing recognisable is being asked. */
export function intentOf(f: FormField): string | null {
  const label = questionKey(f.label ?? "");
  const code = splitName(`${f.name ?? ""} ${f.id ?? ""}`);
  const run = (q: string): string | null => {
    if (!q) return null;
    for (const [intent, test] of RULES) if (typeof test === "function" ? test(q, f) : test.test(q)) return intent;
    return null;
  };
  if (f.type === "file") return run(`${label} ${code}`.trim() || "file");
  const byLabel = run(label);
  if (byLabel) return byLabel;
  const auto = (f.autocomplete ?? "").trim().split(/\s+/).pop() ?? "";
  if (AUTOCOMPLETE[auto]) return AUTOCOMPLETE[auto];
  if (f.type === "email") return "email";
  if (f.type === "tel") return "phone";
  // a machine name is only evidence when it is short and wordy, not "question_48213"
  const wordy = code.replace(/\b\d+\b/g, "").trim();
  return (wordy && words(wordy) <= 6 ? run(wordy) : null) ?? run(questionKey(f.placeholder ?? ""));
}

/** Which of several repeated blocks a field sits in: "Referee 2", "employments[1]" (0-based). */
export function entryIndex(f: FormField): number {
  const spoken = `${f.section ?? ""} ${f.label ?? ""}`.match(/\b([1-5])\b(?! ?(\+|years?|months?|yrs|days?))/);
  if (spoken) return Number(spoken[1]) - 1;
  const coded = `${f.name ?? ""} ${f.id ?? ""}`.match(/[[_\-.](\d)[\]_\-.]/);
  if (coded) return Number(coded[1]);
  return 0;
}

/** A question about a named country carries it, so "authorised in the UK" is not "in Nigeria". */
export function scopedIntent(intent: string, f: FormField, jobCountry: string | null): string {
  if (!["work_auth", "sponsorship", "citizenship", "visa_type"].includes(intent)) return intent;
  const country = countryIn(f.label ?? "") ?? jobCountry;
  return country ? `${intent}:${country}` : intent;
}
