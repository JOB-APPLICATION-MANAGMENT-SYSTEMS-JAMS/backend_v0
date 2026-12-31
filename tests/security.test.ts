/** What a stranger must not be able to do to a deployment. */
import "./setup";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

// a hosted deployment with nothing configured, which is how this one has been running
process.env.VERCEL = "1";
process.env.MODE = "local";
for (const name of ["JWT_SECRET", "DATABASE_URL", "WEB_ORIGIN", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "ADMIN_EMAILS"]) delete process.env[name];

let server: http.Server;
let base = "";

const api = async (path: string, { token, method = "GET", body }: { token?: string; method?: string; body?: unknown } = {}) => {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
};
const register = async (email: string) => (await api("/auth/register", { method: "POST", body: { email, password: "a-long-password", first_name: "Ada", last_name: "Obi" } })).json.data;

before(async () => {
  const { createApp } = await import("../src/app");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

test("a hosted deployment never gives out a verification token", async () => {
  const account = await register("tokens@example.com");
  assert.equal(account.verification_token, undefined);
  assert.equal(account.requires_verification, false, "nothing to verify with, so nothing is asked");
  assert.ok(account.access_token);
  assert.equal((await api("/auth/dev-token?email=tokens@example.com")).status, 404);
  const again = await api("/auth/resend-verification", { method: "POST", body: { email: "tokens@example.com" } });
  assert.doesNotMatch(again.text, /verification_token/);
});

test("a session signed with the key in this public repository is refused", async () => {
  const { default: jwt } = await import("jsonwebtoken");
  const { user, refresh_token, access_token } = await register("forged@example.com");
  const forged = jwt.sign({ sub: user.id, sid: "x", typ: "access" }, "dev-secret-change-me");
  assert.equal((await api("/auth/me", { token: forged })).status, 401);
  assert.equal((await api("/auth/me", { token: refresh_token })).status, 401, "a refresh token is not an access token");
  assert.equal((await api("/auth/me", { token: access_token })).status, 200);

  const { run } = await import("../src/core/db");
  await run("UPDATE users SET suspended = 1 WHERE id = ?", user.id);
  assert.equal((await api("/auth/refresh", { method: "POST", body: { refresh_token } })).status, 403, "suspension ends the session");
});

test("password guessing is slowed per account, not for everybody", async () => {
  await register("target@example.com");
  await register("bystander@example.com");
  // the count comes before the (deliberately slow) password check, so an incomplete attempt counts the same
  const attempts = await Promise.all(Array.from({ length: 21 }, () => api("/auth/login", { method: "POST", body: { email: "target@example.com" } })));
  assert.equal(attempts.filter((a) => a.status === 429).length, 2, "sign-up was the first of the 20 allowed");
  assert.equal((await api("/auth/login", { method: "POST", body: { email: "bystander@example.com", password: "a-long-password" } })).status, 200);
});

test("only an administrator changes the shared company list", async () => {
  const { access_token: token } = await register("member@example.com");
  for (const [path, body] of [["import", { rows: [{ external_id: "x/1", name: "Fake Ltd", sector: "fuel" }] }], ["catalog", { pages: [] }], ["rescan", {}], ["enrich", {}]] as const)
    assert.equal((await api(`/pitch-targets/${path}`, { method: "POST", token, body })).status, 403, path);
  process.env.ADMIN_EMAILS = "Member@example.com";
  assert.equal((await api("/pitch-targets/import", { method: "POST", token, body: { rows: [{ external_id: "x/1", name: "Real Ltd", sector: "fuel" }] } })).status, 200);
  delete process.env.ADMIN_EMAILS;
});

test("links to private addresses are not opened", async () => {
  const { access_token: token } = await register("links@example.com");
  let reached = 0;
  const inside = http.createServer((_q, r) => (reached++, r.end("<title>secret</title>"))).listen(0);
  await new Promise((r) => inside.once("listening", r));
  const port = (inside.address() as AddressInfo).port;
  for (const url of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://[::1]:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://2130706433:${port}/`, "http://169.254.169.254/latest/meta-data/", "file:///etc/passwd"])
    assert.ok([403, 422, 502].includes((await api("/capture/preview", { method: "POST", token, body: { url } })).status), url);
  inside.close();
  assert.equal(reached, 0);

  const { isPublicAddress } = await import("../src/core/safe-fetch");
  for (const a of ["10.1.2.3", "172.31.0.1", "192.168.1.1", "100.100.0.1", "0.0.0.0", "::ffff:10.0.0.1", "fd00::1", "fe80::1", "not-an-ip"]) assert.equal(isPublicAddress(a), false, a);
  for (const a of ["8.8.8.8", "104.16.1.1", "2606:4700::1111"]) assert.equal(isPublicAddress(a), true, a);
});

test("an uploaded page cannot run as part of the site", async () => {
  const { access_token: token } = await register("upload@example.com");
  const put = async (filename: string, content_type: string) =>
    (await api("/pitch-targets/attach", { method: "POST", token, body: { filename, content_type, content_b64: Buffer.from("<script>alert(1)</script>").toString("base64") } })).json.data.id;
  const page = await api(`/pitch-targets/attachments/${await put("cv.html", "text/html")}/download`);
  assert.match(page.headers.get("content-security-policy") ?? "", /^sandbox; default-src 'none'/);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  const svg = await api(`/pitch-targets/attachments/${await put("x.svg", "image/svg+xml")}/download`);
  assert.equal(svg.headers.get("content-type"), "application/octet-stream");
  assert.match(svg.headers.get("content-disposition") ?? "", /^attachment/);
});

test("a mailbox password is encrypted in the database and never sent back", async () => {
  const { access_token: token, user } = await register("mail@example.com");
  const saved = await api("/mailboxes", { method: "POST", token, body: { kind: "gmail", address: "mail@example.com", config: { app_password: "abcd efgh ijkl mnop" } } });
  assert.equal(saved.status, 201);
  assert.doesNotMatch(saved.text, /abcd efgh/);
  const { get } = await import("../src/core/db");
  const row = (await get<{ config: string }>("SELECT config FROM mailboxes WHERE user_id = ?", user.id))!;
  assert.doesNotMatch(row.config, /abcd efgh/);
  const { open } = await import("../src/core/secret-box");
  assert.equal(open(JSON.parse(row.config).app_password), "abcd efgh ijkl mnop");
  assert.equal(open("typed before encryption"), "typed before encryption");
  assert.equal((await api("/mailboxes", { token })).json.data.smtp_ready, true);
});

test("errors say nothing about the inside", async () => {
  const bad = await api("/auth/login", { method: "POST", body: "{not json" });
  assert.equal(bad.status, 400);
  assert.doesNotMatch(bad.text, /SyntaxError|position|at /);
});

test("a failed transaction leaves nothing behind, and other requests do not end up inside it", async () => {
  const { get, run, tx } = await import("../src/core/db");
  const add = (key: string) => run("INSERT INTO app_meta (key, value) VALUES (?, '1')", key);
  const failing = tx(async () => {
    await add("inside");
    await new Promise((r) => setTimeout(r, 30));
    throw new Error("stop");
  });
  const outside = add("outside");
  const second = tx(async () => {
    await add("second");
    return tx(() => add("nested"));
  });
  await assert.rejects(failing, /stop/);
  await Promise.all([outside, second]);
  const has = async (key: string) => !!(await get("SELECT 1 AS x FROM app_meta WHERE key = ?", key));
  assert.deepEqual([await has("inside"), await has("outside"), await has("second"), await has("nested")], [false, true, true, true]);
});
