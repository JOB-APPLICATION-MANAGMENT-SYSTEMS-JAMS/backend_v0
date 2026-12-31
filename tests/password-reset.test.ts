/** Getting back in with a forgotten password, and nobody else getting in that way. */
import "./setup";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import http from "node:http";
import net, { type AddressInfo } from "node:net";

// hosted, with nothing configured until a test says so
process.env.VERCEL = "1";
for (const name of ["JWT_SECRET", "DATABASE_URL", "WEB_ORIGIN", "SMTP_HOST", "SMTP_USER", "SMTP_PASS", "ADMIN_EMAILS"]) delete process.env[name];

let server: http.Server;
let mailServer: net.Server;
let base = "";
const inbox: { to: string; text: string }[] = [];

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${base}/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
};
const me = async (token: string) => (await fetch(`${base}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${token}` } })).status;
const login = (email: string, password: string) => post("/auth/login", { email, password });
const forgot = (email: string) => post("/auth/forgot-password", { email });
const reset = (token: string, password: string) => post("/auth/reset-password", { token, password });

/** As much of a mail server as nodemailer needs. */
const mailbox = () =>
  net.createServer((socket) => {
    let to = "";
    let data: string | null = null;
    let buffer = "";
    socket.on("error", () => {});
    socket.write("220 test\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (data !== null) {
          if (line !== ".") data += `${line}\r\n`;
          else {
            inbox.push({ to, text: data.replace(/=\r\n/g, "").replace(/=3D/g, "=") });
            data = null;
            socket.write("250 kept\r\n");
          }
        } else if (/^EHLO/i.test(line)) socket.write("250-test\r\n250 AUTH PLAIN\r\n");
        else if (/^AUTH/i.test(line)) socket.write("235 ok\r\n");
        else if (/^DATA/i.test(line)) (data = ""), socket.write("354 go on\r\n");
        else if (/^QUIT/i.test(line)) socket.end("221 bye\r\n");
        else {
          to = /^RCPT TO:<([^>]+)>/i.exec(line)?.[1] ?? to;
          socket.write("250 ok\r\n");
        }
      }
    });
  });

/** The token in the newest message to this address, once more than `seen` have arrived. */
async function emailed(email: string, seen = 0): Promise<string> {
  for (let i = 0; i < 250; i++) {
    const mine = inbox.filter((m) => m.to === email);
    if (mine.length > seen) {
      const link = /https:\/\/jams\.example\/auth\/reset\?token=([0-9a-f]{64})\b/.exec(mine.at(-1)!.text);
      assert.ok(link, "the message links to the website");
      return link[1];
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`no message for ${email}`);
}

const OLD = "the-old-password";
const NEW = "the-new-password";
const register = async (email: string) => (await post("/auth/register", { email, password: OLD })).json.data;
const row = async (email: string) => (await (await import("../src/core/db")).get("SELECT * FROM users WHERE email = ?", email))!;

before(async () => {
  const { createApp } = await import("../src/app");
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mailServer = mailbox().listen(0, "127.0.0.1");
  await new Promise((r) => mailServer.once("listening", r));
});
after(() => {
  server.close();
  mailServer.close();
});

/** Accounts made while there is no mail are active at once; after this, links are emailed. */
async function mailOn() {
  const { config } = await import("../src/core/config");
  config.webOrigin = "https://jams.example/, https://other.example";
  Object.assign(config.smtp, { host: "127.0.0.1", port: (mailServer.address() as AddressInfo).port, user: "jams", pass: "test", from: "jams@jams.example" });
}
async function mailOff() {
  const { config } = await import("../src/core/config");
  config.webOrigin = "*";
  Object.assign(config.smtp, { host: "", user: "", pass: "" });
}

test("without a mail account it says so, to everybody alike", async () => {
  await mailOff();
  await register("nomail@example.com");
  const known = await forgot("nomail@example.com");
  const unknown = await forgot("nobody@example.com");
  assert.equal(known.status, 503);
  assert.equal(known.json.error.code, "SMTP_NOT_CONFIGURED");
  assert.match(known.json.message, /not available yet/);
  assert.equal(known.text, unknown.text);

  await mailOn();
  const { config } = await import("../src/core/config");
  config.webOrigin = "*";
  assert.equal((await forgot("nomail@example.com")).status, 503, "a link needs an address to lead to");
  assert.equal((await row("nomail@example.com")).reset_token_hash, null);
});

test("the answer is the same for an address without an account, and never holds the token", async () => {
  await mailOff();
  await register("known@example.com");
  await mailOn();
  const unknown = await forgot("stranger@example.com");
  const known = await forgot("Known@Example.com");
  assert.equal(known.status, 200);
  assert.equal(known.text, unknown.text);

  const token = await emailed("known@example.com");
  assert.ok(!known.text.includes(token));
  assert.equal(inbox.filter((m) => m.to === "stranger@example.com").length, 0);
  const saved = await row("known@example.com");
  assert.ok(!JSON.stringify(saved).includes(token), "the database holds no usable token");
  assert.equal(saved.reset_token_hash, createHash("sha256").update(token).digest("hex"));
  const minutes = (Date.parse(saved.reset_expires_at) - Date.now()) / 60_000;
  assert.ok(minutes > 29 && minutes <= 30, `${minutes} minutes`);
});

test("a link works once, even when used twice at the same moment", async () => {
  await mailOff();
  await register("once@example.com");
  await mailOn();
  await forgot("once@example.com");
  const token = await emailed("once@example.com");
  assert.equal((await reset(token, "short")).status, 422);

  const both = await Promise.all([reset(token, NEW), reset(token, "somebody-elses-password")]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  const [kept, lost] = both[0].status === 200 ? [NEW, "somebody-elses-password"] : ["somebody-elses-password", NEW];
  const again = await reset(token, "a-third-password");
  assert.equal(again.status, 400);
  assert.equal(again.json.error.code, "LINK_EXPIRED");
  assert.deepEqual([(await login("once@example.com", kept)).status, (await login("once@example.com", lost)).status, (await login("once@example.com", OLD)).status], [200, 401, 401]);
});

test("a link stops working after its time, and when a newer one is sent", async () => {
  await mailOff();
  await register("late@example.com");
  await mailOn();
  await forgot("late@example.com");
  const first = await emailed("late@example.com");
  await forgot("late@example.com");
  const second = await emailed("late@example.com", 1);
  assert.equal((await reset(first, NEW)).status, 400, "replaced by the second");

  const { run } = await import("../src/core/db");
  await run("UPDATE users SET reset_expires_at = ? WHERE email = ?", new Date(Date.now() - 1000).toISOString(), "late@example.com");
  const late = await reset(second, NEW);
  assert.equal(late.status, 400);
  assert.equal(late.text, (await reset("0".repeat(64), NEW)).text, "an expired link and an invented one look alike");
  assert.equal((await login("late@example.com", OLD)).status, 200, "the password did not change");
});

test("changing the password ends every session the account had, and nobody else's", async () => {
  await mailOff();
  const mine = await register("sessions@example.com");
  const bystander = await register("bystander@example.com");
  const { default: jwt } = await import("jsonwebtoken");
  const { config } = await import("../src/core/config");
  // signed before sessions carried a version, like every session open on the day this ships
  const older = (typ: string) => jwt.sign({ sub: mine.user.id, sid: "before", typ }, config.jwtSecret, { expiresIn: 600 });
  assert.deepEqual([await me(mine.access_token), await me(older("access"))], [200, 200]);
  const renewed = await post("/auth/refresh", { refresh_token: older("refresh") });
  assert.equal(renewed.status, 200);

  await mailOn();
  await forgot("sessions@example.com");
  assert.equal(await me(mine.access_token), 200, "asking for a link ends nothing");
  assert.equal((await reset(await emailed("sessions@example.com"), NEW)).status, 200);

  for (const token of [mine.access_token, renewed.json.data.access_token, older("access")]) assert.equal(await me(token), 401);
  for (const refresh_token of [mine.refresh_token, renewed.json.data.refresh_token, older("refresh")]) assert.equal((await post("/auth/refresh", { refresh_token })).status, 401);
  assert.equal(await me(bystander.access_token), 200);

  const back = (await login("sessions@example.com", NEW)).json.data;
  assert.equal(await me(back.access_token), 200);
  assert.equal((await post("/auth/refresh", { refresh_token: back.refresh_token })).status, 200);
});

test("the emailed link also confirms the address, but does not lift a suspension", async () => {
  await mailOn();
  const account = await register("unconfirmed@example.com");
  assert.equal(account.requires_verification, true);
  assert.equal((await login("unconfirmed@example.com", OLD)).status, 403);
  const before = inbox.filter((m) => m.to === "unconfirmed@example.com").length;
  await forgot("unconfirmed@example.com");
  assert.equal((await reset(await emailed("unconfirmed@example.com", before), NEW)).status, 200);
  assert.equal((await login("unconfirmed@example.com", NEW)).status, 200);

  const { run } = await import("../src/core/db");
  await run("UPDATE users SET suspended = 1 WHERE email = ?", "unconfirmed@example.com");
  await forgot("unconfirmed@example.com");
  assert.equal((await reset(await emailed("unconfirmed@example.com", before + 1), OLD)).status, 200);
  assert.equal((await login("unconfirmed@example.com", OLD)).json.error.code, "SUSPENDED");
});

test("requests are limited per address asked about, whether or not it has an account", async () => {
  await mailOn();
  const attempts = await Promise.all(Array.from({ length: 22 }, () => forgot("flood@example.com")));
  assert.equal(attempts.filter((a) => a.status === 429).length, 2);
  assert.equal((await forgot("somebody-else@example.com")).status, 200);
});

test("on a developer's machine the token comes straight back", async () => {
  await mailOff();
  await register("local@example.com");
  const { config } = await import("../src/core/config");
  config.hosted = false;
  try {
    const { reset_token } = (await forgot("local@example.com")).json.data;
    assert.equal((await reset(reset_token, NEW)).status, 200);
  } finally {
    config.hosted = true;
  }
});
