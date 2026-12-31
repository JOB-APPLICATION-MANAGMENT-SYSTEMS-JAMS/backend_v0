import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import pg from "pg";
import { config } from "./config";
import { SCHEMA, SCHEMA_PG } from "../db/schema";

export type Row = Record<string, any>;

/**
 * Dual-driver data layer.
 *
 * - `sqlite` (default): local dev & tests, node:sqlite file, zero setup, same as before.
 * - `postgres`: set `DATABASE_URL` (Neon/Supabase), used on serverless hosts like
 *   Vercel where the filesystem is ephemeral and a file DB would vanish.
 *
 * Every helper is async so one codebase serves both: on the sqlite path the promise
 * resolves immediately. Queries use `?` placeholders and are rewritten to `$1..$n`
 * for Postgres inside the driver.
 */
const pgUrl = process.env.DATABASE_URL?.trim();
export const driver: "postgres" | "sqlite" = pgUrl ? "postgres" : "sqlite";

let pgPoolPromise: Promise<pg.Pool> | null = null;
let sqlitePromise: Promise<DatabaseSync> | null = null;

/**
 * Columns shipped after the first release. `CREATE IF NOT EXISTS` never alters an
 * existing table, so both drivers run these at boot: a database created last month
 * gains the column, a fresh one already has it in the DDL above.
 */
const ENSURE_COLUMNS: { table: string; column: string; ddl: string }[] = [
  { table: "job_postings", column: "contact_email", ddl: "ALTER TABLE job_postings ADD COLUMN contact_email TEXT" },
  { table: "pitch_targets", column: "country", ddl: "ALTER TABLE pitch_targets ADD COLUMN country TEXT" },
  { table: "cvs", column: "design", ddl: "ALTER TABLE cvs ADD COLUMN design TEXT NOT NULL DEFAULT '{}'" },
  // publishing: a CV is private until its owner says otherwise, and a published
  // one can carry an ownership line at the foot of the page
  { table: "cvs", column: "public", ddl: "ALTER TABLE cvs ADD COLUMN public INTEGER NOT NULL DEFAULT 0" },
  { table: "cvs", column: "copyright", ddl: "ALTER TABLE cvs ADD COLUMN copyright TEXT" },
  // Higher As: credential review needs a scoped role, not a second account system
  { table: "users", column: "role", ddl: "ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'" },
  { table: "users", column: "reset_token_hash", ddl: "ALTER TABLE users ADD COLUMN reset_token_hash TEXT" },
  { table: "users", column: "reset_expires_at", ddl: "ALTER TABLE users ADD COLUMN reset_expires_at TEXT" },
  { table: "users", column: "session_version", ddl: "ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0" },
  { table: "pro_profiles", column: "specializations", ddl: "ALTER TABLE pro_profiles ADD COLUMN specializations TEXT NOT NULL DEFAULT '[]'" },
];

/** The columns every screen filters by. Kept out of the DDL so that one that cannot be built never stops a boot. */
const INDEXES = [
  ["ix_users_verification", "users(verification_token)"],
  ["ix_users_reset", "users(reset_token_hash)"],
  ["ix_profiles_user", "profiles(user_id)"],
  ["ix_skills_profile", "profile_skills(profile_id)"],
  ["ix_experiences_profile", "profile_experiences(profile_id)"],
  ["ix_education_profile", "profile_education(profile_id)"],
  ["ix_cvs_user", "cvs(user_id)"],
  ["ix_templates_user", "templates(user_id)"],
  ["ix_companies_user", "companies(user_id)"],
  ["ix_contacts_user", "contacts(user_id, company_id)"],
  ["ix_outreach_user", "outreach_messages(user_id, state)"],
  ["ix_outreach_tracking", "outreach_messages(tracking_token)"],
  ["ix_mailboxes_user", "mailboxes(user_id)"],
  ["ix_threads_user", "threads(user_id)"],
  ["ix_messages_user", "email_messages(user_id)"],
  ["ix_messages_thread", "email_messages(thread_id)"],
].map(([name, on]) => `CREATE INDEX IF NOT EXISTS ${name} ON ${on}`);

const ENTITIES = [["&#x2F;", "/"], ["&#x27;", "''"], ["&quot;", '"'], ["&gt;", ">"], ["&lt;", "<"], ["&amp;", "&"]];

/** Idempotent statements for databases created before they existed. */
const BOOT_SQL = [
  ...INDEXES,
  // pre-existing databases: the old index was global (source, external_id), which
  // made the second account's ingest fail on UNIQUE while dedupe is per user
  "DROP INDEX IF EXISTS ux_postings_src_ext",
  "CREATE UNIQUE INDEX IF NOT EXISTS ux_postings_user_src_ext ON job_postings(user_id, source, external_id)",
  "CREATE INDEX IF NOT EXISTS ix_postings_email ON job_postings(contact_email)",
  "CREATE INDEX IF NOT EXISTS ix_pitch_sector ON pitch_targets(sector, email_derived)",
  // postings saved before entities were decoded on the way in
  `UPDATE job_postings SET ${["title", "company_name", "description"].map((c) => `${c} = ${ENTITIES.reduce((sql, [from, to]) => `REPLACE(${sql}, '${from}', '${to}')`, c)}`).join(", ")}`
    + " WHERE title LIKE '%&#x%' OR title LIKE '%&amp;%' OR title LIKE '%&quot;%' OR description LIKE '%&#x%' OR description LIKE '%&quot;%'",
  // Demo copy used to be set with em dashes. The product voice is plain hyphens
  // now, and a database seeded before that change would keep rendering the old
  // titles, so normalise the demo rows once at boot (user-authored rows are left
  // exactly as their owner typed them).
  "UPDATE platform_jobs SET title = REPLACE(title, '—', '-'), company = REPLACE(company, '—', '-'), description = REPLACE(description, '—', '-')"
    + " WHERE demo = 1 AND (title LIKE '%—%' OR company LIKE '%—%' OR description LIKE '%—%')",
  "UPDATE event_listings SET title = REPLACE(title, '—', '-'), host = REPLACE(host, '—', '-'), venue = REPLACE(venue, '—', '-'), description = REPLACE(description, '—', '-')"
    + " WHERE demo = 1 AND (title LIKE '%—%' OR host LIKE '%—%' OR venue LIKE '%—%' OR description LIKE '%—%')",
];

/** Changes whenever the schema does, so a cold start can tell in one query that there is nothing to do. */
const schemaVersion = () => createHash("sha256").update(JSON.stringify([SCHEMA_PG, ENSURE_COLUMNS, BOOT_SQL])).digest("hex").slice(0, 32);

export async function migrate(pool: Pick<pg.Pool, "query" | "connect">): Promise<void> {
  const version = schemaVersion();
  const current = await pool.query("SELECT value FROM app_meta WHERE key = 'schema'").catch(() => null); // no table yet: a new database
  if (current?.rows[0]?.value === version) return;

  const client = await pool.connect();
  /** one statement that may fail without undoing the rest */
  const soft = async (label: string, sql: string) => {
    await client.query("SAVEPOINT step");
    try {
      await client.query(sql);
      await client.query("RELEASE SAVEPOINT step");
    } catch (e) {
      await client.query("ROLLBACK TO SAVEPOINT step");
      console.warn(`[db] ${label}:`, (e as Error).message);
    }
  };
  try {
    await client.query("BEGIN");
    // several instances can start at once; the others wait here and then find the work done
    await client.query("SELECT pg_advisory_xact_lock(727411)");
    await client.query(SCHEMA_PG);
    for (const c of ENSURE_COLUMNS) await soft(`could not ensure ${c.table}.${c.column}`, c.ddl.replace(" ADD COLUMN ", " ADD COLUMN IF NOT EXISTS "));
    for (const sql of BOOT_SQL) await soft("boot sql", sql);
    await client.query("INSERT INTO app_meta (key, value) VALUES ('schema', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [version]);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

function getPool(): Promise<pg.Pool> {
  if (!pgPoolPromise) {
    pgPoolPromise = (async () => {
      const pool = new pg.Pool({
        // `sslmode=require` in the URL turns TLS on, with the server's certificate checked
        connectionString: pgUrl,
        max: Number(process.env.DB_POOL_MAX ?? 5),
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 15_000,
      });
      // an idle connection the server closed is replaced on the next query; unhandled, it would end the process
      pool.on("error", (e) => console.warn("[db] idle connection:", e.message));
      await migrate(pool);
      return pool;
    })();
    pgPoolPromise.catch(() => {
      pgPoolPromise = null;
    });
  }
  return pgPoolPromise;
}

async function getSqlite(): Promise<DatabaseSync> {
  if (!sqlitePromise) {
    sqlitePromise = (async () => {
      // lazy: serverless hosts never touch node:sqlite when DATABASE_URL is set
      const { DatabaseSync } = await import("node:sqlite");
      const dir = path.dirname(config.dbPath);
      fs.mkdirSync(dir, { recursive: true });
      const db = new DatabaseSync(config.dbPath);
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA foreign_keys = ON;");
      // a restart while an ingest is still writing must wait for the lock, not crash
      db.exec("PRAGMA busy_timeout = 8000;");
      db.exec(SCHEMA);
      for (const c of ENSURE_COLUMNS) {
        try {
          const cols = db.prepare(`PRAGMA table_info(${c.table})`).all() as { name: string }[];
          if (!cols.some((r) => r.name === c.column)) db.exec(c.ddl);
        } catch (e) {
          console.warn(`[db] could not ensure ${c.table}.${c.column}:`, (e as Error).message);
        }
      }
      for (const sql of BOOT_SQL) {
        try {
          db.exec(sql);
        } catch (e) {
          console.warn("[db] boot sql:", (e as Error).message);
        }
      }
      return db;
    })();
    sqlitePromise.catch(() => {
      sqlitePromise = null;
    });
  }
  return sqlitePromise;
}

/** `?` placeholders → `$1..$n`, skipping question marks inside string literals. */
function toPg(sql: string): string {
  let out = "";
  let n = 0;
  let inStr = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") inStr = !inStr;
    if (ch === "?" && !inStr) {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/** Uniform param shapes for both drivers (schema booleans are INTEGER columns). */
function norm(params: any[]): any[] {
  return params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : p));
}

/**
 * node-postgres returns `int8` (count/sum) and `numeric` (avg) as *strings*, sqlite
 * returns numbers. Coerce those two OIDs back to JS numbers so query code is
 * driver-agnostic (`value.toFixed(...)` etc. would otherwise throw on Postgres).
 * Text/uuid/json columns are left untouched.
 */
const OID_INT8 = 20;
const OID_NUMERIC = 1700;
export function castRows<T>(result: pg.QueryResult): T[] {
  const fields = result.fields ?? [];
  for (const row of result.rows as Row[]) {
    for (const f of fields) {
      if ((f.dataTypeID === OID_INT8 || f.dataTypeID === OID_NUMERIC) && typeof row[f.name] === "string") {
        const n = Number(row[f.name]);
        if (!Number.isNaN(n)) row[f.name] = n;
      }
    }
  }
  return result.rows as T[];
}

/** The connection of the transaction the current call chain is in, if any. */
const inTx = new AsyncLocalStorage<pg.PoolClient | "sqlite">();
/** Settles when the open sqlite transaction does: there is one connection, so everybody else waits. */
let sqliteBusy: Promise<unknown> = Promise.resolve();

async function query(sql: string, params: any[]): Promise<pg.QueryResult> {
  const current = inTx.getStore();
  const target = current && current !== "sqlite" ? current : await getPool();
  return target.query(toPg(sql), norm(params));
}

async function sqlite(): Promise<DatabaseSync> {
  const db = await getSqlite();
  if (!inTx.getStore()) await sqliteBusy;
  return db;
}

/** Positional-parameter SELECT returning every row. */
export async function all<T = Row>(sql: string, ...params: any[]): Promise<T[]> {
  if (driver === "postgres") return castRows<T>(await query(sql, params));
  return (await sqlite()).prepare(sql).all(...norm(params)) as T[];
}

/** Positional-parameter SELECT returning the first row or undefined. */
export async function get<T = Row>(sql: string, ...params: any[]): Promise<T | undefined> {
  if (driver === "postgres") return castRows<T>(await query(sql, params))[0];
  return (await sqlite()).prepare(sql).get(...norm(params)) as T | undefined;
}

/** INSERT/UPDATE/DELETE, returns changes count. */
export async function run(sql: string, ...params: any[]): Promise<number> {
  if (driver === "postgres") return (await query(sql, params)).rowCount ?? 0;
  return Number((await sqlite()).prepare(sql).run(...norm(params)).changes);
}

/**
 * Run fn inside a transaction. Every query `fn` makes, however deep, goes to the
 * transaction's own connection; a transaction inside another joins it.
 */
export async function tx<T>(fn: () => T | Promise<T>): Promise<T> {
  if (inTx.getStore()) return fn();

  if (driver === "postgres") {
    const client = await (await getPool()).connect();
    try {
      await client.query("BEGIN");
      const out = await inTx.run(client, async () => fn());
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }

  const db = await getSqlite();
  const turn = sqliteBusy.then(async () => {
    db.exec("BEGIN");
    try {
      const out = await inTx.run("sqlite", async () => fn());
      db.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        db.exec("ROLLBACK");
      } catch {
        /* already rolled back */
      }
      throw e;
    }
  });
  sqliteBusy = turn.catch(() => {});
  return turn;
}

export const parseJson = <T>(v: any, fallback: T): T => {
  if (v == null) return fallback;
  if (typeof v === "object") return v as T;
  try {
    return JSON.parse(String(v)) as T;
  } catch {
    return fallback;
  }
};
