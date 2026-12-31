# JAMS API

Express 5 and TypeScript, on SQLite locally and Postgres when `DATABASE_URL` is set.

```bash
pnpm install
pnpm dev        # http://localhost:8000/api/v1
```

## Settings for a deployment

| Variable | Needed | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | yes | Postgres. Without it a serverless host loses everything between runs. |
| `JWT_SECRET` | yes | Signs sessions; 32 or more random characters. Until it is set, a key is derived from `DATABASE_URL`. Changing it signs everybody out. |
| `DATA_KEY` | advised | Encrypts stored mailbox passwords. Defaults to the session key, so set it before changing `JWT_SECRET`. |
| `WEB_ORIGIN` | advised | Address of the website, comma-separated if several. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | advised | With `WEB_ORIGIN`, turns on email confirmation for new accounts and password reset. Without them new accounts are active at once and a forgotten password cannot be reset. |
| `ADMIN_EMAILS` | advised | Who may review credentials and change the shared company list. |
| `DB_POOL_MAX` | no | Database connections per instance (5). |

Being on Vercel, or `MODE=online`, switches off every development convenience, such as
returning verification and password reset tokens.

## Higher As assessments

Assessment question generation uses an OpenAI-compatible chat-completions API.
Configure these values in the **backend** deployment environment:

- `ASSESSMENT_AI_BASE_URL`: HTTPS provider base URL, such as `https://api.openai.com/v1`
- `ASSESSMENT_AI_API_KEY`: server-only bearer key
- `ASSESSMENT_AI_MODEL`: model identifier supported by that provider
- `ASSESSMENT_AI_TIMEOUT_MS`: optional request timeout from 1,000 to 60,000 ms (default 25,000)

The provider receives only a professional's trade and declared specializations.
It generates eight scenario-based multiple-choice questions; the answer key stays
on the server and is scored deterministically. Each attempt expires after ten
minutes. If the provider is not configured or returns invalid data, the API
returns an explicit error and does not create an attempt.

Platform reviewers use `GET /api/v1/higher-as/assessments/queue` and
`POST /api/v1/higher-as/assessments/:id/review` to record an independent 0–100
expert score and public note. A JAMS competency score is displayed only once both
signals exist and is `round((AI assessment score + expert score) / 2)`. The two
source scores remain separately visible; customer reviews and credentials are
not folded into this number.

## Portfolio images

Project images are validated PNG, JPEG, or WebP data, limited to five photos, 800
KB each, and 3.5 MB total per project. They are stored in the shared SQLite or
Postgres database. Keep these limits until the image-storage boundary is moved to
an object store for larger media workloads.

## Build and tests

```bash
pnpm test
pnpm run build
```

The build refreshes the committed `api/index.js` deployment bundle; changes under
`src/` must include that generated artifact.
