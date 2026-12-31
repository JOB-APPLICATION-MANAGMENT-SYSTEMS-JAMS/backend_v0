import { get, run, tx } from "../core/db";
import { canManageCatalogue, hashPassword, isAdmin, signAccessToken, signRefreshToken, verifyPassword } from "../core/security";
import { conflict, invalidCredentials, notFound, AppError } from "../core/errors";
import { newId, nowIso } from "../util/id";
import { createHash, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { config, smtpReady } from "../core/config";
import { inBackground } from "../core/background";

export interface PublicUser {
  id: string;
  email: string;
  verified: boolean;
  /** member | moderator | admin - drives the reviewer entry points in the UI */
  role: string;
  goal_default: number;
  timezone: string;
  created_at: string;
}

const publicUser = (u: any): PublicUser => ({
  id: u.id,
  email: u.email,
  verified: !!u.verified,
  role: isAdmin(u) ? "admin" : String(u.role ?? "member"),
  goal_default: u.goal_default,
  timezone: u.timezone,
  created_at: u.created_at,
});

/** `version` comes from the row the password was checked against, so a sign-in that overlaps a reset ends with it. */
export function issueTokens(userId: string, version: number) {
  const sid = newId();
  return { access_token: signAccessToken(userId, sid, version), refresh_token: signRefreshToken(userId, sid, version), token_type: "bearer" };
}

type Delivery = { sent: boolean; verification_token?: string };

/** Whether this deployment can send somebody a link that leads back to the website. */
const canEmailLinks = () => smtpReady() && config.webOrigin !== "*";
/**
 * Verification is asked for only where it can be completed. A hosted deployment with
 * no mail account activates people directly: handing them the token instead would
 * prove nothing and put it in reach of anybody who asks.
 */
const skipVerification = () => config.hosted && !canEmailLinks();

/** An address on the website. It comes from the settings, never from the request, which a stranger controls. */
const webLink = (path: string) => `${config.webOrigin.split(",")[0].trim().replace(/\/+$/, "")}${path}`;

/** Send through the deployment's SMTP_* account; false when it could not be sent. */
async function sendMail(label: string, to: string, subject: string, text: string): Promise<boolean> {
  try {
    const transport = nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.port === 465,
      auth: { user: config.smtp.user, pass: config.smtp.pass },
    });
    await transport.sendMail({ from: config.smtp.from || config.smtp.user, to, subject, text });
    return true;
  } catch (e) {
    console.error(`[auth] ${label} email failed:`, e instanceof Error ? e.message : e);
    return false;
  }
}

/**
 * Deliver a verification token (§4.3).
 *  - on a developer's machine and in tests: print the link and hand the token straight
 *    back, so the UI can verify with no SMTP - the MailPit equivalent.
 *  - hosted: email the link through the deployment's SMTP_* account and never return the token.
 */
async function deliverVerification(email: string, token: string): Promise<Delivery> {
  if (!config.hosted) {
    console.log(`[auth] verification link for ${email}: /auth/verify-email?token=${token}`);
    return { sent: false, verification_token: token };
  }
  if (!canEmailLinks()) return { sent: false };
  const sent = await sendMail(
    "verification",
    email,
    "Confirm your email for JAMS",
    `Confirm ${email} to finish setting up your JAMS account:\n\n${webLink(`/auth/verify?token=${token}`)}\n\n` +
      `The link stops working as soon as a newer one is requested. If you did not create this account, ignore this email.`
  );
  return { sent };
}

export async function register(email: string, password: string, timezone?: string, firstName?: string, lastName?: string) {
  const existing = await get("SELECT id FROM users WHERE email = ?", email.toLowerCase());
  if (existing) throw conflict("An account with this email already exists");
  const id = newId();
  const verified = skipVerification();
  const token = verified ? null : randomBytes(24).toString("hex");
  const now = nowIso();
  // names go straight into the profile identity block (§19.3 keys) so the topbar,
  // autofill and CV blocks all see them from the first session
  const identity = JSON.stringify({
    first_name: firstName ?? "",
    last_name: lastName ?? "",
    full_name: [firstName, lastName].filter(Boolean).join(" "),
  });
  const passwordHash = await hashPassword(password);
  await tx(async () => {
    await run(
      `INSERT INTO users (id, email, password_hash, provider, verified, verification_token, timezone, created_at, updated_at)
       VALUES (?, ?, ?, 'email', ?, ?, ?, ?, ?)`,
      id, email.toLowerCase(), passwordHash, verified, token, timezone ?? config.timezone, now, now
    );
    await run(`INSERT INTO profiles (id, user_id, identity, prefs, aliases, version, updated_at) VALUES (?, ?, ?, '{}', '{}', 1, ?)`, newId(), id, identity, now);
  });
  const delivery: Delivery = token ? await deliverVerification(email, token) : { sent: false };
  const user = (await get("SELECT * FROM users WHERE id = ?", id))!;
  return {
    user: publicUser(user),
    email_sent: delivery.sent,
    requires_verification: !verified,
    ...(delivery.verification_token ? { verification_token: delivery.verification_token } : {}),
    // hosted, a session waits until the address is confirmed
    ...(verified || !config.hosted ? issueTokens(id, user.session_version) : {}),
  };
}

/** Compared against when there is no such account, so both answers take the same time. */
const NOBODY = "$2b$12$Zv8qpYgr4QnGkoi5La0cqex4iAd3WXgR2VTVpUcLDU13.vRe.OeXi";

export async function login(email: string, password: string) {
  const user = await get("SELECT * FROM users WHERE email = ?", email.toLowerCase());
  const matches = await verifyPassword(password, user?.password_hash || NOBODY).catch(() => false);
  if (!user?.password_hash || !matches) throw invalidCredentials();
  if (user.suspended) {
    throw new AppError("SUSPENDED", 403, "Account suspended", null, { fields: { is_suspended: true, email: user.email } });
  }
  if (!user.verified) {
    if (!skipVerification()) {
      // rich 403 that drives UI state (§4.3), machine code + fields for the login form branch
      throw new AppError("REQUIRES_VERIFICATION", 403, "Verify your email to sign in", null, {
        fields: { requires_verification: true, email: user.email },
      });
    }
    await run("UPDATE users SET verified = 1, verification_token = NULL, updated_at = ? WHERE id = ?", nowIso(), user.id);
    user.verified = 1;
  }
  return { user: publicUser(user), ...issueTokens(user.id, user.session_version) };
}

export async function verifyEmail(token: string) {
  const user = await get("SELECT * FROM users WHERE verification_token = ?", token);
  if (!user) throw notFound("Verification token");
  await run("UPDATE users SET verified = 1, verification_token = NULL, updated_at = ? WHERE id = ?", nowIso(), user.id);
  return publicUser((await get("SELECT * FROM users WHERE id = ?", user.id))!);
}

export async function resendVerification(email: string) {
  const user = await get("SELECT * FROM users WHERE email = ?", email.toLowerCase());
  if (!user || user.verified) return { sent: true }; // do not leak existence
  const token = randomBytes(24).toString("hex");
  await run("UPDATE users SET verification_token = ?, updated_at = ? WHERE id = ?", token, nowIso(), user.id);
  const delivery = await deliverVerification(email, token);
  return { sent: true, ...(delivery.verification_token ? { verification_token: delivery.verification_token } : {}) };
}

const RESET_MINUTES = 30;
/** The token is random and long, so a plain hash is enough: a copy of the database opens no account. */
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Store a new reset token for the account, if there is one. An older link stops working. */
async function startReset(email: string): Promise<{ to: string; token: string } | null> {
  const token = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + RESET_MINUTES * 60_000).toISOString();
  const found = await run("UPDATE users SET reset_token_hash = ?, reset_expires_at = ?, updated_at = ? WHERE email = ?", hashToken(token), expires, nowIso(), email);
  return found ? { to: email, token } : null;
}

/**
 * Ask for a link to choose a new password. Hosted, everything that depends on the
 * account existing happens after the answer, so neither the words nor the time taken
 * say whether it does. On a developer's machine the token comes straight back.
 */
export async function requestPasswordReset(address: string): Promise<{ sent: boolean; reset_token?: string }> {
  const email = address.toLowerCase();
  if (!config.hosted) {
    const reset = await startReset(email);
    if (reset) console.log(`[auth] password reset link for ${email}: /auth/reset?token=${reset.token}`);
    return { sent: false, ...(reset ? { reset_token: reset.token } : {}) };
  }
  if (!canEmailLinks()) {
    throw new AppError("SMTP_NOT_CONFIGURED", 503, "Resetting a password by email is not available yet", "This server is not set up to send email");
  }
  inBackground(
    "password reset",
    startReset(email).then(
      (reset) =>
        reset &&
        sendMail(
          "password reset",
          reset.to,
          "Choose a new JAMS password",
          `Somebody asked to change the password of the JAMS account for ${reset.to}. Choose a new one here:\n\n${webLink(`/auth/reset?token=${reset.token}`)}\n\n` +
            `The link works once, for ${RESET_MINUTES} minutes. If this was not you, ignore this email and your password stays as it is.`
        )
    )
  );
  return { sent: true };
}

const linkExpired = () => new AppError("LINK_EXPIRED", 400, "This link has expired or was already used");

/** Set the new password and end every session the account has, whoever holds it. */
export async function resetPassword(token: string, password: string) {
  const hash = hashToken(token);
  const usable = "reset_token_hash = ? AND reset_expires_at > ?";
  // asked first so that a made-up token never costs a password hash
  if (!(await get(`SELECT id FROM users WHERE ${usable}`, hash, nowIso()))) throw linkExpired();
  const passwordHash = await hashPassword(password);
  // one statement both checks the token and uses it up, so of two attempts at once only one counts;
  // the link arrived by email, which also confirms the address
  const changed = await run(
    `UPDATE users SET password_hash = ?, session_version = session_version + 1, reset_token_hash = NULL, reset_expires_at = NULL,
            verified = 1, verification_token = NULL, updated_at = ? WHERE ${usable}`,
    passwordHash, nowIso(), hash, nowIso()
  );
  if (!changed) throw linkExpired();
  return { changed: true };
}

export async function me(userId: string) {
  const user = await get("SELECT * FROM users WHERE id = ?", userId);
  if (!user) throw notFound("User");
  const profile = await get("SELECT * FROM profiles WHERE user_id = ?", userId);
  const counts = await get(
    `SELECT (SELECT count(*) FROM applications WHERE user_id = ?) AS applications,
            (SELECT count(*) FROM cvs WHERE user_id = ?) AS cvs,
            (SELECT count(*) FROM job_postings WHERE user_id = ?) AS postings`,
    userId,
    userId,
    userId
  );
  return { user: publicUser(user), profile_exists: !!profile, settings: { goal: user.goal_default, timezone: user.timezone, mode: config.mode, manage_catalogue: canManageCatalogue(user) }, counts };
}

