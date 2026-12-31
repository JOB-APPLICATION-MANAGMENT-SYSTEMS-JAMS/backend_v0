/** Reading the job boards: quickly, once each, and without losing roles that are still open. */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCES } from "../src/ingestion/sources";
import { ingestAll } from "../src/ingestion/ingest";
import { all, run } from "../src/core/db";
import { searchJobs } from "../src/services/job.service";
import type { RawPosting } from "../src/ingestion/base";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const role = (source: string, i: number, title = `Engineer ${source} ${i}`): RawPosting => ({ source, external_id: `${source}-${i}`, title, company: `Company ${source}${i}`, description: "TypeScript and React. Write to jobs@acme-example.com", url: `https://example.com/${source}/${i}`, posted_at: new Date().toISOString() });

test("boards are read together, a broken one does not matter, and roles stay open while they are listed", async () => {
  let running = 0;
  let together = 0;
  const board = (name: string, items: () => RawPosting[]) => ({
    name,
    fetch: async () => {
      together = Math.max(together, ++running);
      await wait(40);
      running--;
      return items();
    },
  });
  SOURCES.splice(0, SOURCES.length,
    board("one", () => [...Array.from({ length: 95 }, (_, i) => role("one", i)), role("one", 200, "Senior&#x2F;Staff Engineer &amp; Lead")]),
    board("two", () => [role("two", 1), role("one", 1)].map((r) => ({ ...r, external_id: `two-${r.external_id}` }))),
    board("broken", () => { throw new Error("no answer"); })
  );
  await run("INSERT INTO users (id, email, created_at, updated_at, goal_default, timezone) VALUES ('u', 'u@example.com', '', '', 5, 'UTC')");

  const first = await ingestAll("u");
  assert.equal(together, 3);
  assert.deepEqual(first.sources_ok.sort(), ["one", "two"]);
  assert.equal(first.sources_failed[0].source, "broken");
  assert.equal(first.inserted + first.deduped, 98);
  assert.equal(first.deduped, 1, "the same role on two boards is one role");

  const [decoded] = await all("SELECT title, contact_email, status FROM job_postings WHERE external_id = 'one-200'");
  assert.deepEqual({ ...decoded }, { title: "Senior/Staff Engineer & Lead", contact_email: "jobs@acme-example.com", status: "open" });

  await run("UPDATE job_postings SET last_seen_at = '2020-01-01T00:00:00.000Z', status = 'expired' WHERE external_id = 'one-5'");
  await run("UPDATE job_postings SET last_seen_at = '2020-01-01T00:00:00.000Z', external_id = 'gone' WHERE external_id = 'one-6'");
  const second = await ingestAll("u");
  assert.equal(second.inserted, 0);
  const status = Object.fromEntries((await all("SELECT external_id, status FROM job_postings WHERE external_id IN ('one-5', 'gone')")).map((r) => [r.external_id, r.status]));
  assert.deepEqual(status, { "one-5": "open", gone: "expired" });

  const page = await searchJobs("u", { page_size: 10 });
  assert.equal(page.items.length, 10);
  assert.equal(page.pagination.total_count, 96);
  assert.equal(Object.values(page.facets.source).reduce((a, b) => a + b, 0), 96);
});
