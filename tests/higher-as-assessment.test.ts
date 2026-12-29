import "./setup";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";

let server: Server;
let provider: Server;
let base: string;
let tokenPro: string;
let tokenReviewer: string;
let proId: string;

async function request(path: string, opts: { method?: string; body?: unknown; token?: string } = {}) {
  const response = await fetch(`${base}/api/v1${path}`, {
    method: opts.method ?? "GET",
    headers: { "Content-Type": "application/json", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: response.status, json: (await response.json().catch(() => null)) as any };
}

async function account(email: string) {
  await request("/auth/register", { method: "POST", body: { email, password: "password123" } });
  const dev = await request(`/auth/dev-token?email=${encodeURIComponent(email)}`);
  await request("/auth/verify-email", { method: "POST", body: { token: dev.json.data.verification_token } });
  const login = await request("/auth/login", { method: "POST", body: { email, password: "password123" } });
  return login.json.data.access_token as string;
}

before(async () => {
  const { createServer } = await import("node:http");
  const questions = Array.from({ length: 8 }, (_, index) => ({
    prompt: `In a realistic ${index + 1} trade scenario, what is the safest next diagnostic step?`,
    category: index % 2 ? "Troubleshooting" : "Safety",
    choices: ["Check the system safely", "Replace every part", "Ignore the warning", "Bypass the protection"],
    answer: index % 4,
    rationale: "Confirm the fault with a safe, targeted check before changing components.",
  }));
  provider = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ questions }) } }] }));
  });
  await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const providerAddress = provider.address();
  const providerPort = typeof providerAddress === "object" && providerAddress ? providerAddress.port : 0;
  process.env.ASSESSMENT_AI_BASE_URL = `http://127.0.0.1:${providerPort}/v1`;
  process.env.ASSESSMENT_AI_API_KEY = "test-provider-key";
  process.env.ASSESSMENT_AI_MODEL = "test-assessment-model";

  const { createApp } = await import("../src/app");
  await new Promise<void>((resolve) => {
    server = createApp().listen(0, () => resolve());
  });
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 8000}`;
  const stamp = Date.now();
  tokenPro = await account(`portfolio-${stamp}@test.local`);
  tokenReviewer = await account(`reviewer-${stamp}@test.local`);
  const { run } = await import("../src/core/db");
  await run("UPDATE users SET role = 'admin' WHERE email = ?", `reviewer-${stamp}@test.local`);
});

after(() => {
  server?.close();
  provider?.close();
});

test("public portfolio images, timed assessment, and independent expert score stay distinct", async () => {
  const owner = (path: string, opts: { method?: string; body?: unknown } = {}) => request(path, { ...opts, token: tokenPro });
  const reviewer = (path: string, opts: { method?: string; body?: unknown } = {}) => request(path, { ...opts, token: tokenReviewer });
  const created = await owner("/higher-as/me", {
    method: "PUT",
    body: {
      display_name: "Test Auto Works",
      trade: "mechanic",
      summary: "Diagnostics, safe repairs, and clear explanations.",
      phone: "+2348000000000",
      specializations: ["Engine diagnostics", "Cooling systems"],
    },
  });
  assert.equal(created.status, 200);
  proId = created.json.data.id;

  const tinyPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r4sAAAAASUVORK5CYII=";
  const post = await owner("/higher-as/posts", {
    method: "POST",
    body: {
      title: "Cooling-system repair",
      body: "Diagnosed the leak and replaced the damaged hose.",
      images: [
        { stage: "before", content_type: "image/png", content_b64: tinyPng },
        { stage: "after", content_type: "image/png", content_b64: tinyPng },
      ],
    },
  });
  assert.equal(post.status, 201);

  const publicPortfolio = await request(`/higher-as/public/${proId}`);
  assert.equal(publicPortfolio.status, 200, "portfolio is readable without a session");
  assert.equal(publicPortfolio.json.data.phone, undefined, "private contact is not part of the public record");
  assert.equal(publicPortfolio.json.data.user_id, undefined, "account identifiers are not public");
  assert.deepEqual(publicPortfolio.json.data.specializations, ["Engine diagnostics", "Cooling systems"]);
  assert.deepEqual(publicPortfolio.json.data.posts[0].images.map((image: any) => image.stage), ["before", "after"]);
  const imageId = publicPortfolio.json.data.posts[0].images[0].id;
  const imageResponse = await fetch(`${base}/api/v1/higher-as/public/images/${imageId}`);
  assert.equal(imageResponse.status, 200);
  assert.match(imageResponse.headers.get("cache-control") ?? "", /public/);

  const started = await owner("/higher-as/assessment/start", { method: "POST", body: {} });
  assert.equal(started.status, 200);
  assert.equal(started.json.data.duration_seconds, 600);
  assert.equal(started.json.data.questions.length, 8);
  assert.equal("answer" in started.json.data.questions[0], false, "the answer key is not sent before submission");

  const submitted = await owner(`/higher-as/assessment/${started.json.data.id}/submit`, {
    method: "POST",
    body: { answers: started.json.data.questions.map((question: any, index: number) => ({ question_id: question.id, answer: index % 4 })) },
  });
  assert.equal(submitted.status, 200);
  assert.equal(submitted.json.data.score, 100);
  assert.equal((await owner(`/higher-as/assessment/${started.json.data.id}/submit`, { method: "POST", body: { answers: [] } })).status, 409);

  assert.equal((await owner("/higher-as/assessments/queue")).status, 403, "professionals cannot review assessments");
  const queue = await reviewer("/higher-as/assessments/queue");
  assert.equal(queue.status, 200);
  assert.equal(queue.json.data.items[0].responses.length, 8);
  assert.equal(
    (await reviewer(`/higher-as/assessments/${started.json.data.id}/review`, { method: "POST", body: { score: 80, note: "Sound reasoning; check the safety sequence." } })).status,
    200
  );
  const updatedPublic = await request(`/higher-as/public/${proId}`);
  assert.deepEqual(
    {
      ai: updatedPublic.json.data.competency.ai_score,
      expert: updatedPublic.json.data.competency.expert_score,
      combined: updatedPublic.json.data.competency.score,
    },
    { ai: 100, expert: 80, combined: 90 }
  );
});
