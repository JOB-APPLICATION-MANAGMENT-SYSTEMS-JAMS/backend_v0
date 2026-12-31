import path from "node:path";
import { createHmac, randomBytes } from "node:crypto";

/** Runtime configuration, every value is env-overridable, defaults suit local mode (§31.1). */
const root = path.resolve(process.cwd());

/** On the public internet, whatever MODE says: conveniences for local work must stay off here. */
const hosted = !!process.env.VERCEL || process.env.MODE === "online";
/**
 * Used when a hosted deployment has no JWT_SECRET. This repository is public, so a
 * constant would let anybody sign themselves in as anybody. The database URL is
 * already secret and the same for every instance; without one, nothing outlives the
 * process anyway.
 */
const derivedSecret = () => (process.env.DATABASE_URL ? createHmac("sha256", process.env.DATABASE_URL).update("jams-session-key").digest("hex") : randomBytes(32).toString("hex"));
const jwtSecret = process.env.JWT_SECRET || (hosted ? derivedSecret() : "dev-secret-change-me");

export const config = {
  hosted,
  mode: (process.env.MODE ?? "local") as "local" | "online",
  port: process.env.PORT && process.env.PORT !== "0" ? Number(process.env.PORT) : 8000, // treat PORT=0 (sandbox default) as "use 8000"
  // serverless hosts (Vercel) have a read-only project dir, /tmp is the only writable place.
  // Set DATABASE_URL (Neon/Supabase) on Vercel instead for real persistence.
  dbPath: process.env.DB_PATH ?? (process.env.VERCEL ? "/tmp/jams.db" : path.join(root, "data", "jams.db")),
  jwtSecret,
  /** encrypts stored mailbox passwords; set it once and keep it, or they have to be entered again */
  dataKey: process.env.DATA_KEY || jwtSecret,
  jwtAccessTtlSec: Number(process.env.JWT_ACCESS_TTL ?? 15 * 60),
  jwtRefreshTtlSec: Number(process.env.JWT_REFRESH_TTL ?? 30 * 24 * 3600),
  webOrigin: process.env.WEB_ORIGIN ?? "*",
  defaultGoal: Number(process.env.DEFAULT_GOAL ?? 20),
  ghostAfterDays: Number(process.env.GHOST_AFTER_DAYS ?? 14),
  dailySendCap: Number(process.env.DAILY_SEND_CAP ?? 30),
  timezone: process.env.TIMEZONE ?? "Africa/Lagos",
  /** follow-ups count toward the daily goal at this weight (open decision #3, settled) */
  followUpWeight: Number(process.env.FOLLOW_UP_WEIGHT ?? 0.25),
  workerIntervalMs: Number(process.env.WORKER_INTERVAL_MS ?? 60_000),
  seedDemo: (process.env.SEED_DEMO ?? "true") !== "false",
  /**
   * Direct-send SMTP for auto-apply and one-click pitching. Until these are set the
   * system falls back to the Gmail hand-off (the human presses Send), which is why
   * healthz/replies keep working without them.
   */
  smtp: {
    host: process.env.SMTP_HOST ?? "",
    port: Number(process.env.SMTP_PORT ?? 587),
    user: process.env.SMTP_USER ?? "",
    pass: process.env.SMTP_PASS ?? "",
    from: process.env.SMTP_FROM ?? process.env.SMTP_USER ?? "",
  },
  /**
   * InfobelPro Stargate (firmographics) is an optional richer company directory.
   * Unset → pitch search falls back to OpenStreetMap + curated contact lists only.
   */
  stargate: {
    key: process.env.STARGATE_API_KEY ?? "",
    base: process.env.STARGATE_BASE ?? "https://stargate.infobelpro.com",
  },
  assessmentAi: {
    baseUrl: process.env.ASSESSMENT_AI_BASE_URL?.replace(/\/+$/, "") ?? "",
    apiKey: process.env.ASSESSMENT_AI_API_KEY ?? "",
    model: process.env.ASSESSMENT_AI_MODEL ?? "",
    timeoutMs: Number.isFinite(Number(process.env.ASSESSMENT_AI_TIMEOUT_MS))
      ? Math.min(60_000, Math.max(1_000, Number(process.env.ASSESSMENT_AI_TIMEOUT_MS)))
      : 25_000,
  },
};

/** True when direct sending is possible (auto-apply sends without a human press). */
export const smtpReady = (): boolean => !!(config.smtp.host && config.smtp.user && config.smtp.pass);
