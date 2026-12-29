# JAMS API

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
