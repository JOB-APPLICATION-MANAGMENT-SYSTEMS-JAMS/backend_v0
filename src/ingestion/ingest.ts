import { all, run } from "../core/db";
import { newId, nowIso } from "../util/id";
import { SOURCES } from "./sources";
import { normalize } from "./base";
import { profileSignals } from "../services/profile-signals";
import { scorePosting, extractKeywords } from "../services/scoring.service";

/** First deliverability-shaped address in a posting's text (job ads print apply@…). */
const STRICT_EMAIL = /^[a-z0-9._%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
const FREE_DOMAINS = new Set(["gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "aol.com", "icloud.com", "mail.com"]);
export function findContactEmail(text: string): string | null {
  const matches = (text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [])
    .map((e) => e.toLowerCase().replace(/[.,;]+$/, ""))
    .filter((e) => STRICT_EMAIL.test(e));
  return matches.find((e) => !FREE_DOMAINS.has(e.split("@")[1])) ?? matches[0] ?? null;
}

const COLUMNS = [
  "id", "user_id", "company_name", "source", "external_id", "title", "location", "remote", "salary_min", "salary_max", "currency",
  "seniority", "employment_type", "career_category", "description", "jd_keywords", "url", "posted_at", "first_seen_at", "last_seen_at",
  "score", "explain", "dedupe_key", "status", "contact_email", "created_at",
];

const chunks = <T>(items: T[], size: number): T[][] => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export interface IngestResult {
  sources_ok: string[];
  sources_failed: { source: string; error: string }[];
  inserted: number;
  deduped: number;
  refreshed: number;
  took_ms: number;
}

/** Pull from every enabled source, normalise, dedupe across sources, score for this profile (§34.1). */
export async function ingestAll(userId: string, opts: { sources?: string[] } = {}): Promise<IngestResult> {
  const t0 = Date.now();
  const signals = await profileSignals(userId);
  // enabled by default: a source with no row yet (first run, or one added in a new
  // release) must not be silently skipped - only an explicit `enabled = 0` blocks it
  const disabled = new Set(
    (await all<{ name: string; enabled: number }>("SELECT name FROM sources WHERE enabled = 0")).map((s) => s.name)
  );
  const enabled = opts.sources?.length ? opts.sources : SOURCES.map((s) => s.name).filter((n) => !disabled.has(n));
  const sources_ok: string[] = [];
  const sources_failed: { source: string; error: string }[] = [];
  let inserted = 0;
  let deduped = 0;
  let refreshed = 0;

  const existingKeys = new Map(
    (await all<{ id: string; source: string; external_id: string }>(
      "SELECT id, source, external_id FROM job_postings WHERE user_id = ?",
      userId
    )).map((r) => [`${r.source}:${r.external_id}`, r])
  );
  const keySeen = new Set((await all<{ dedupe_key: string }>("SELECT dedupe_key FROM job_postings WHERE user_id = ? AND created_at >= ?", userId, new Date(Date.now() - 30 * 86_400_000).toISOString())).map((r) => r.dedupe_key));

  // boards are independent, so they are asked together and each one's roles are readable as soon as it answers
  await Promise.all(
    SOURCES.filter((src) => enabled.includes(src.name)).map(async (src) => {
      try {
        const raw = await src.fetch();
        const seenAgain: string[] = [];
        const rows: unknown[][] = [];
        for (const item of raw) {
          const known = existingKeys.get(`${src.name}:${item.external_id}`);
          if (known) {
            seenAgain.push(known.id);
            continue;
          }
          const n = normalize(item);
          // cross-source twin collapse (§34.3)
          if (keySeen.has(n.dedupe_key)) {
            deduped++;
            continue;
          }
          keySeen.add(n.dedupe_key);
          const scored = scorePosting(signals, {
            title: n.title,
            description: n.description,
            companyName: n.company,
            seniority: n.seniority,
            remote: !!n.remote,
            location: n.location,
            salaryMin: n.salary_min,
            salaryMax: n.salary_max,
            postedAt: n.posted_at,
          });
          const keywords = n.keywords?.length ? n.keywords : extractKeywords(`${n.title} ${n.description ?? ""}`);
          const now = nowIso();
          rows.push([
            newId(), userId, n.company, src.name, item.external_id, n.title, n.location, n.remote ? 1 : 0, n.salary_min, n.salary_max, n.currency,
            n.seniority, n.employment_type, n.category ?? "software_engineering", n.description, JSON.stringify(keywords), n.url, n.posted_at, now, now,
            scored.score, JSON.stringify(scored.explain), n.dedupe_key, "open",
            // apply-by-email: the address published in the posting text, if any. This is
            // what the Jobs-with-emails view and auto-apply fall back to.
            findContactEmail(`${n.title ?? ""} ${n.description ?? ""}`),
            now,
          ]);
        }
        for (const batch of chunks(rows, 40)) {
          await run(
            `INSERT INTO job_postings (${COLUMNS.join(", ")}) VALUES ${batch.map(() => `(${COLUMNS.map(() => "?").join(", ")})`).join(", ")}
             ON CONFLICT (user_id, source, external_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
            ...batch.flat()
          );
          inserted += batch.length;
        }
        // still on the board, so still open: without this every role expired two weeks after it was first seen
        for (const ids of chunks(seenAgain, 200)) {
          await run(`UPDATE job_postings SET last_seen_at = ?, status = CASE WHEN status = 'expired' THEN 'open' ELSE status END WHERE id IN (${ids.map(() => "?").join(", ")})`, nowIso(), ...ids);
        }
        refreshed += seenAgain.length;
        sources_ok.push(src.name);
        // items_found = how many rows the source RETURNED, not how many were new:
        // counting inserts only made every chip read 0 after the first successful run
        await run(
          `INSERT INTO sources (name, enabled, last_run_at, items_found, error_streak, last_error) VALUES (?, 1, ?, ?, 0, NULL)
           ON CONFLICT(name) DO UPDATE SET last_run_at = excluded.last_run_at, items_found = excluded.items_found, error_streak = 0, last_error = NULL`,
          src.name,
          nowIso(),
          raw.length
        );
      } catch (e: any) {
        sources_failed.push({ source: src.name, error: String(e.message ?? e) });
        await run(
          `INSERT INTO sources (name, enabled, last_run_at, items_found, error_streak, last_error) VALUES (?, 1, NULL, 0, 1, ?)
           ON CONFLICT(name) DO UPDATE SET error_streak = sources.error_streak + 1, last_error = excluded.last_error`,
          src.name,
          String(e.message ?? e)
        );
      }
    })
  );

  // expire postings not seen in 14d (§34.1)
  await run("UPDATE job_postings SET status = 'expired' WHERE user_id = ? AND last_seen_at < ? AND status = 'open'", userId, new Date(Date.now() - 14 * 86_400_000).toISOString());

  return { sources_ok, sources_failed, inserted, deduped, refreshed, took_ms: Date.now() - t0 };
}

/** Source health (debug page visibility, §34.1). */
export async function sourceHealth() {
  // pitch:* rows track Overpass refreshes for the pitch panel; they are not job boards
  const rows = (await all<any>("SELECT * FROM sources ORDER BY name")).filter((r) => !r.name.startsWith("pitch:"));
  const known = SOURCES.map((s) => s.name);
  for (const name of known) if (!rows.find((r: any) => r.name === name)) rows.push({ name, enabled: 1, last_run_at: null, items_found: 0, error_streak: 0, last_error: null });
  return rows;
}
