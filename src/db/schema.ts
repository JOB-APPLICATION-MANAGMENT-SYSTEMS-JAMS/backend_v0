/**
 * DDL, SQLite dialect of the §32 data model.
 * Same table/column shapes as the Postgres blueprint so a future swap is mechanical:
 * UUID text ids, ISO-8601 timestamps, JSON stored as TEXT (parsed at the edges),
 * append-only application_events / streak_events as the analytics truth.
 *
 * SCHEMA_PG below is derived from this single source, the only dialect difference
 * in the whole file is the AUTOINCREMENT column (Postgres uses identity columns).
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS app_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE,
  password_hash   TEXT,
  provider        TEXT NOT NULL DEFAULT 'email',
  verified        INTEGER NOT NULL DEFAULT 0,
  verification_token TEXT,
  reset_token_hash TEXT,                     -- sha256 of the emailed password reset token, never the token
  reset_expires_at TEXT,
  session_version INTEGER NOT NULL DEFAULT 0, -- sessions carry the number they began with; raising it ends them
  suspended       INTEGER NOT NULL DEFAULT 0,
  role            TEXT NOT NULL DEFAULT 'member',
  goal_default    INTEGER NOT NULL DEFAULT 20,
  timezone        TEXT NOT NULL DEFAULT 'Africa/Lagos',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  identity     TEXT NOT NULL DEFAULT '{}',   -- JSON: name, headline, email, phone, location, work_auth, salary, links, pitch variants
  prefs        TEXT NOT NULL DEFAULT '{}',   -- JSON: seniority, remote, locations, salary_expectation, categories
  aliases      TEXT NOT NULL DEFAULT '{}',   -- JSON: profile_key -> alternate field names (autofill mapping, §19.3)
  version      INTEGER NOT NULL DEFAULT 1,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_skills (
  id          TEXT PRIMARY KEY,
  profile_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  level       TEXT,
  years       REAL,
  is_top5     INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS profile_experiences (
  id          TEXT PRIMARY KEY,
  profile_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  company     TEXT NOT NULL,
  title       TEXT NOT NULL,
  start_date  TEXT,
  end_date    TEXT,
  location    TEXT,
  bullets     TEXT NOT NULL DEFAULT '[]',    -- JSON array
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS profile_education (
  id          TEXT PRIMARY KEY,
  profile_id  TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  school      TEXT NOT NULL,
  degree      TEXT,
  field       TEXT,
  start_date  TEXT,
  end_date    TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cvs (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  profile_id      TEXT REFERENCES profiles(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,
  archetype       TEXT NOT NULL DEFAULT 'opening',      -- opening | pitch
  career_category TEXT NOT NULL DEFAULT 'software_engineering',
  targeting       TEXT NOT NULL DEFAULT '{}',           -- JSON {seniority[], keywords[], companies[]}
  blocks          TEXT NOT NULL DEFAULT '[]',           -- JSON block array (§24.1)
  design          TEXT NOT NULL DEFAULT '{}',           -- JSON CvDesign: the document's own settings (page, type, colour)
  template_id     TEXT,
  lineage         TEXT NOT NULL DEFAULT '{}',           -- JSON {forked_from, forked_at}
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,             -- cv | email
  archetype  TEXT NOT NULL,             -- opening | pitch
  name       TEXT NOT NULL,
  subject    TEXT,
  body       TEXT NOT NULL DEFAULT '',
  variables  TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS companies (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  domain       TEXT,
  tier         TEXT NOT NULL DEFAULT 'reach',   -- dream | reach | safety
  careers_url  TEXT,
  stack        TEXT NOT NULL DEFAULT '[]',
  notes        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id    TEXT REFERENCES companies(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  role          TEXT,
  email         TEXT,
  source_note   TEXT,
  never_contact INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_postings (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  company_id       TEXT REFERENCES companies(id) ON DELETE SET NULL,
  company_name     TEXT NOT NULL,
  source           TEXT NOT NULL,          -- arbeitnow|remotive|remoteok|hn|greenhouse|lever|manual|demo
  external_id      TEXT NOT NULL,
  title            TEXT NOT NULL,
  location         TEXT,
  remote           INTEGER NOT NULL DEFAULT 0,
  salary_min       INTEGER,
  salary_max       INTEGER,
  currency         TEXT,
  seniority        TEXT,
  employment_type  TEXT,
  career_category  TEXT NOT NULL DEFAULT 'software_engineering',
  description      TEXT,
  jd_keywords      TEXT NOT NULL DEFAULT '[]',
  url              TEXT NOT NULL,
  posted_at        TEXT,
  first_seen_at    TEXT NOT NULL,
  last_seen_at     TEXT,
  score            REAL,
  explain          TEXT,                    -- JSON array of {factor, weight, points, why}
  dedupe_key       TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'open',
  contact_email    TEXT,           -- published apply-by-email address found in the posting text
  created_at       TEXT NOT NULL
);
/* per-user uniqueness: two accounts may each hold the same external posting
   (their scores, votes and pipelines are independent). The old global
   ux_postings_src_ext index is dropped at boot by core/db. */
CREATE UNIQUE INDEX IF NOT EXISTS ux_postings_user_src_ext ON job_postings(user_id, source, external_id);
CREATE INDEX IF NOT EXISTS ix_postings_cat_seen ON job_postings(career_category, posted_at DESC);
CREATE INDEX IF NOT EXISTS ix_postings_dedupe ON job_postings(dedupe_key);
CREATE INDEX IF NOT EXISTS ix_postings_user ON job_postings(user_id);

CREATE TABLE IF NOT EXISTS job_votes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  posting_id TEXT NOT NULL REFERENCES job_postings(id) ON DELETE CASCADE,
  vote       TEXT NOT NULL,                 -- up | down | ignore | applied
  created_at TEXT NOT NULL,
  UNIQUE (user_id, posting_id)
);

CREATE TABLE IF NOT EXISTS saved_searches (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  params     TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS applications (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id       TEXT REFERENCES companies(id) ON DELETE SET NULL,
  posting_id       TEXT REFERENCES job_postings(id) ON DELETE SET NULL,
  contact_id       TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  kind             TEXT NOT NULL DEFAULT 'application',   -- application | pitch
  status           TEXT NOT NULL DEFAULT 'saved',
  cv_id            TEXT,
  template_id      TEXT,
  role_title       TEXT NOT NULL,
  company_name     TEXT NOT NULL DEFAULT '',
  source           TEXT,
  url              TEXT,
  applied_at       TEXT,
  replied_at       TEXT,
  first_reply_days REAL,
  ghosted_at       TEXT,
  next_action_at   TEXT,
  follow_up_stage  INTEGER NOT NULL DEFAULT 0,
  capture          TEXT,                    -- JSON snapshot
  notes            TEXT,
  tags             TEXT NOT NULL DEFAULT '[]',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_apps_user_status ON applications(user_id, status);
CREATE INDEX IF NOT EXISTS ix_apps_applied ON applications(user_id, applied_at);

CREATE TABLE IF NOT EXISTS application_events (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id   TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  type     TEXT NOT NULL,   -- created applied emailed opened replied classified status_changed ghosted interview offer rejected note
  at       TEXT NOT NULL,
  actor    TEXT NOT NULL DEFAULT 'user',    -- user | system | extension
  payload  TEXT
);
CREATE INDEX IF NOT EXISTS ix_events_app_at ON application_events(app_id, at);
CREATE INDEX IF NOT EXISTS ix_events_type_at ON application_events(type, at);

CREATE TABLE IF NOT EXISTS outreach_messages (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  app_id        TEXT REFERENCES applications(id) ON DELETE CASCADE,
  contact_id    TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  template_id   TEXT,
  step_no       INTEGER NOT NULL DEFAULT 0,
  subject       TEXT NOT NULL,
  body          TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'draft',  -- draft|scheduled|sent_unverified|sent|paused|replied|bounced
  scheduled_at  TEXT,
  sent_at       TEXT,
  opens         INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  bounced       INTEGER NOT NULL DEFAULT 0,
  tracking_token TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mailboxes (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           TEXT NOT NULL DEFAULT 'imap',   -- imap | gmail
  address        TEXT NOT NULL,
  config         TEXT NOT NULL DEFAULT '{}',     -- secrets encrypted at rest in a real deploy
  open_tracking  INTEGER NOT NULL DEFAULT 0,
  last_synced_at TEXT,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS threads (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  outreach_id  TEXT REFERENCES outreach_messages(id) ON DELETE SET NULL,
  contact_id   TEXT REFERENCES contacts(id) ON DELETE SET NULL,
  subject      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open',     -- open | replied | paused | closed
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_messages (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mailbox_id     TEXT,
  thread_id      TEXT REFERENCES threads(id) ON DELETE CASCADE,
  outreach_id    TEXT,
  message_id     TEXT,
  in_reply_to    TEXT,
  direction      TEXT NOT NULL DEFAULT 'inbound', -- inbound | outbound
  subject        TEXT NOT NULL,
  from_addr      TEXT NOT NULL,
  to_addr        TEXT,
  body           TEXT,
  classification TEXT,                            -- interested | interview_invite | rejected | auto_reply | ooo | bounce | neutral
  received_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS streak_events (
  day          TEXT NOT NULL,             -- local day of owner, YYYY-MM-DD
  user_id      TEXT NOT NULL,
  applications INTEGER NOT NULL DEFAULT 0,
  goal         INTEGER NOT NULL,
  hit          INTEGER NOT NULL DEFAULT 0,
  streak_value INTEGER NOT NULL DEFAULT 0,
  any_streak   INTEGER NOT NULL DEFAULT 0,
  frozen       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS daily_rollups (
  day     TEXT NOT NULL,
  user_id TEXT NOT NULL,
  metrics TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS badges (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge_key   TEXT NOT NULL,
  unlocked_at TEXT NOT NULL,
  UNIQUE (user_id, badge_key)
);

CREATE TABLE IF NOT EXISTS sources (
  name          TEXT PRIMARY KEY,
  enabled       INTEGER NOT NULL DEFAULT 1,
  last_run_at   TEXT,
  items_found   INTEGER NOT NULL DEFAULT 0,
  error_streak  INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT
);

CREATE TABLE IF NOT EXISTS field_history (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL,
  host            TEXT NOT NULL,
  field_signature TEXT NOT NULL,
  profile_key     TEXT NOT NULL,
  confirmed_at    TEXT NOT NULL,
  UNIQUE (user_id, host, field_signature)
);

-- answers the candidate approved after a fill. question_key is the normalised
-- wording; intent lets the same answer serve a differently worded question
CREATE TABLE IF NOT EXISTS autofill_answers (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question_key TEXT NOT NULL,
  intent       TEXT,
  question     TEXT NOT NULL,
  answer       TEXT NOT NULL,
  host         TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (user_id, question_key)
);

-- files a form asks for (resume, cover letter, transcript...), kept so the
-- extension can attach them. base64 in TEXT for the same reason as pitch_attachments
CREATE TABLE IF NOT EXISTS user_documents (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  filename     TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  content_b64  TEXT NOT NULL,
  is_default   INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_documents_user ON user_documents(user_id, kind);

CREATE TABLE IF NOT EXISTS job_runs (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'queued',
  detail     TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

-- pitch targets: Nigerian companies (no open role required) found via OpenStreetMap,
-- globally cached (no user_id) and refreshed every 24h per city/sector.
CREATE TABLE IF NOT EXISTS pitch_targets (
  external_id   TEXT PRIMARY KEY,   -- OSM type/id
  name          TEXT NOT NULL,
  sector        TEXT NOT NULL,      -- supermarket | airport | manufacturing | company
  city          TEXT,
  website       TEXT,
  email         TEXT,
  email_derived INTEGER NOT NULL DEFAULT 0,  -- 1 = info@domain guess, 0 = published
  phone         TEXT,
  lat           REAL,
  lon           REAL,
  country       TEXT,               -- curated lists are worldwide: country of the source page
  fetched_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pitch_sector ON pitch_targets(sector, email_derived);

-- attachments for pitch/application emails (CV from CV Studio, uploaded files).
-- base64 in TEXT keeps one code path for sqlite and Postgres; ids are unguessable
-- so the public download link below can hand the file to the recipient.
CREATE TABLE IF NOT EXISTS pitch_attachments (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  filename     TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  content_b64  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

-- the lca.logcluster.org contact-list catalog (slug → country + sector), discovered
-- from the sitemap once and then served from here: a cold serverless start must not
-- depend on fetching 4 x 500KB sitemap shards before it can list what it knows.
-- ── the network: people, platform jobs, events, CV reviews ─────────────────
-- These four tables are what turns the app from a private tracker into a place
-- where the same people hire, get hired, teach and are reviewed.

-- a public presence, written by its owner. The answers column is the guided
-- interview (see PEOPLE_QUESTIONS) so Discover can show a person, not a form dump.
CREATE TABLE IF NOT EXISTS public_profiles (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  display_name  TEXT NOT NULL,
  headline      TEXT,
  profession    TEXT,
  seniority     TEXT,
  location      TEXT,
  bio           TEXT,
  links         TEXT NOT NULL DEFAULT '{}',   -- JSON: github, linkedin, x, instagram, website, dribbble, behance
  offers        TEXT NOT NULL DEFAULT '[]',   -- JSON array: what this person can do for someone
  looking_for   TEXT,
  answers       TEXT NOT NULL DEFAULT '[]',   -- JSON [{q, a}]
  open_to       TEXT NOT NULL DEFAULT '[]',   -- JSON: full-time, contract, mentorship, collaboration, hiring
  visible       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_people_prof ON public_profiles(profession, visible);

-- jobs posted *on this platform*, as opposed to aggregated board listings.
CREATE TABLE IF NOT EXISTS platform_jobs (
  id              TEXT PRIMARY KEY,
  posted_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
  company         TEXT NOT NULL,
  title           TEXT NOT NULL,
  profession      TEXT NOT NULL,
  seniority       TEXT,
  location        TEXT,
  remote          INTEGER NOT NULL DEFAULT 0,
  employment_type TEXT NOT NULL DEFAULT 'full-time',
  salary_min      INTEGER,
  salary_max      INTEGER,
  currency        TEXT,
  description     TEXT,
  tags            TEXT NOT NULL DEFAULT '[]',
  contact_email   TEXT,
  status          TEXT NOT NULL DEFAULT 'open',
  demo            INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_hirer_jobs_prof ON platform_jobs(profession, status);

-- events, trainings, seminars, hiring meetups, stories and program ads.
CREATE TABLE IF NOT EXISTS event_listings (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL,               -- hiring | training | seminar | story | meetup | ad
  host        TEXT NOT NULL,
  city        TEXT,
  country     TEXT,
  venue       TEXT,
  format      TEXT NOT NULL DEFAULT 'in-person',   -- in-person | virtual | hybrid
  starts_at   TEXT NOT NULL,
  ends_at     TEXT,
  description TEXT,
  tags        TEXT NOT NULL DEFAULT '[]',
  url         TEXT,
  price       TEXT,
  seats       INTEGER,
  featured    INTEGER NOT NULL DEFAULT 0,
  demo        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_events_city ON event_listings(city, starts_at);

-- reviews left on a CV its owner chose to publish. One per reviewer per CV.
CREATE TABLE IF NOT EXISTS cv_reviews (
  id            TEXT PRIMARY KEY,
  cv_id         TEXT NOT NULL REFERENCES cvs(id) ON DELETE CASCADE,
  owner_id      TEXT NOT NULL,
  reviewer_id   TEXT NOT NULL,
  reviewer_name TEXT NOT NULL,
  reviewer_role TEXT,
  relationship  TEXT NOT NULL DEFAULT 'peer',   -- hirer | recruiter | peer | mentor
  rating        INTEGER NOT NULL,
  body          TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  UNIQUE (cv_id, reviewer_id)
);
CREATE INDEX IF NOT EXISTS ix_reviews_cv ON cv_reviews(cv_id, created_at DESC);

/* ─────────────────────────── Higher As ─────────────────────────────────
 * Vocational professionals, the work they show, the credentials they submit
 * and the reviews customers leave. Verification is a state machine, never a
 * side effect of uploading a file: a credential starts 'pending' and only an
 * admin review can move it to 'verified' or 'rejected'.
 */
CREATE TABLE IF NOT EXISTS pro_profiles (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  display_name     TEXT NOT NULL,
  trade            TEXT NOT NULL,
  headline         TEXT,
  summary          TEXT NOT NULL DEFAULT '',
  city             TEXT,
  service_area     TEXT,
  years_experience INTEGER,
  specializations  TEXT NOT NULL DEFAULT '[]',
  phone            TEXT,
  whatsapp         TEXT,
  website          TEXT,
  available        INTEGER NOT NULL DEFAULT 1,
  day_rate_min     INTEGER,
  day_rate_max     INTEGER,
  currency         TEXT NOT NULL DEFAULT 'NGN',
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pro_trade ON pro_profiles(trade, city);

CREATE TABLE IF NOT EXISTS pro_posts (
  id          TEXT PRIMARY KEY,
  pro_id      TEXT NOT NULL REFERENCES pro_profiles(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT 'work',        -- work | service
  image_url   TEXT,
  tags        TEXT NOT NULL DEFAULT '[]',
  auto_summary TEXT,                               -- extractive, built only from this post
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pro_posts_pro ON pro_posts(pro_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pro_post_images (
  id           TEXT PRIMARY KEY,
  post_id      TEXT NOT NULL REFERENCES pro_posts(id) ON DELETE CASCADE,
  stage        TEXT NOT NULL DEFAULT 'gallery', -- before | after | gallery
  content_type TEXT NOT NULL,
  content_b64  TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pro_post_images_post ON pro_post_images(post_id, created_at);

CREATE TABLE IF NOT EXISTS pro_credentials (
  id            TEXT PRIMARY KEY,
  pro_id        TEXT NOT NULL REFERENCES pro_profiles(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL,                     -- licence | certificate | training | registration
  title         TEXT NOT NULL,
  issuer        TEXT,
  reference     TEXT,
  issued_on     TEXT,
  expires_on    TEXT,
  document_name TEXT,
  document_b64  TEXT,                              -- private evidence, never in a public payload
  status        TEXT NOT NULL DEFAULT 'pending',   -- pending | verified | rejected | expired
  review_note   TEXT,
  reviewed_by   TEXT,
  reviewed_at   TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pro_creds_pro ON pro_credentials(pro_id);
CREATE INDEX IF NOT EXISTS ix_pro_creds_status ON pro_credentials(status);

CREATE TABLE IF NOT EXISTS pro_engagements (
  id           TEXT PRIMARY KEY,
  pro_id       TEXT NOT NULL REFERENCES pro_profiles(id) ON DELETE CASCADE,
  customer_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  detail       TEXT,
  completed_at TEXT,
  confirmed_at TEXT,                               -- the professional vouches the job happened
  created_at   TEXT NOT NULL,
  UNIQUE (pro_id, customer_id, title)
);

CREATE TABLE IF NOT EXISTS pro_reviews (
  id             TEXT PRIMARY KEY,
  pro_id         TEXT NOT NULL REFERENCES pro_profiles(id) ON DELETE CASCADE,
  engagement_id  TEXT REFERENCES pro_engagements(id) ON DELETE SET NULL,
  customer_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  customer_name  TEXT NOT NULL,
  rating         INTEGER NOT NULL,
  body           TEXT NOT NULL,
  verified       INTEGER NOT NULL DEFAULT 0,
  response       TEXT,
  responded_at   TEXT,
  dispute_status TEXT NOT NULL DEFAULT 'none',     -- none | open | upheld | dismissed
  dispute_reason TEXT,
  hidden         INTEGER NOT NULL DEFAULT 0,       -- only an upheld moderation outcome hides a review
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pro_reviews_pro ON pro_reviews(pro_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_pro_reviews_customer ON pro_reviews(customer_id);

CREATE TABLE IF NOT EXISTS saved_pros (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pro_id     TEXT NOT NULL REFERENCES pro_profiles(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, pro_id)
);

CREATE TABLE IF NOT EXISTS pro_assessments (
  id           TEXT PRIMARY KEY,
  pro_id       TEXT NOT NULL REFERENCES pro_profiles(id) ON DELETE CASCADE,
  questions    TEXT NOT NULL,
  answers      TEXT,
  started_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  submitted_at TEXT,
  ai_score     INTEGER,
  ai_feedback  TEXT,
  ai_model     TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_pro_assessments_pro ON pro_assessments(pro_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pro_assessment_reviews (
  id            TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL UNIQUE REFERENCES pro_assessments(id) ON DELETE CASCADE,
  reviewer_id   TEXT NOT NULL REFERENCES users(id),
  score         INTEGER NOT NULL,
  note          TEXT NOT NULL,
  reviewed_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logcluster_pages (
  slug          TEXT PRIMARY KEY,
  country       TEXT NOT NULL,
  sector        TEXT NOT NULL,
  discovered_at TEXT NOT NULL
);
`;

/**
 * Postgres dialect, derived from the SQLite schema above, the only difference is
 * the AUTOINCREMENT column (Postgres identity column). Everything else in this
 * DDL (TEXT/INTEGER/REAL, inline REFERENCES, composite PKs, UNIQUE, IF NOT EXISTS
 * indexes) is valid in both engines.
 */
export const SCHEMA_PG = SCHEMA.replace(
  "INTEGER PRIMARY KEY AUTOINCREMENT",
  "INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY"
);
