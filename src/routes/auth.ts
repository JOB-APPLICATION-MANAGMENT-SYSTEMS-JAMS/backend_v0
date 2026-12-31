import { Router, type Request } from "express";
import { z } from "zod";
import { ok } from "../core/envelope";
import { createHash } from "node:crypto";
import { isCurrentSession, requireAuth, signAccessToken, signRefreshToken, verifyToken, type AuthedRequest } from "../core/security";
import * as auth from "../services/auth.service";
import { AppError, notFound, unauthenticated } from "../core/errors";
import { rateLimit } from "../core/middleware";
import { get } from "../core/db";
import { config } from "../core/config";

export const authRouter = Router();
const QUARTER = 15 * 60_000;
const byEmail = (req: Request) => String(req.body?.email ?? "").trim().toLowerCase().slice(0, 200);
/** guessing one account's password is slow; the address limit only stops a flood */
const perAccount = rateLimit("auth-account", 20, QUARTER, byEmail);
const perAddress = rateLimit("auth-address", 300, QUARTER);
const perSession = rateLimit("auth-refresh", 30, QUARTER, (req) => createHash("sha256").update(String(req.body?.refresh_token ?? "")).digest("base64url"));

const newPassword = z.string().min(8, "password must be at least 8 characters").max(200, "password is too long");
const registerSchema = z.object({
  email: z.string().email("value is not a valid email"),
  password: newPassword,
  first_name: z.string().trim().min(1, "first name is required").max(80).optional(),
  last_name: z.string().trim().min(1, "last name is required").max(80).optional(),
  timezone: z.string().optional(),
});

authRouter.post("/register", perAddress, perAccount, async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const result = await auth.register(body.email, body.password, body.timezone, body.first_name, body.last_name);
    ok(
      res,
      !result.requires_verification ? "Account created" : result.email_sent ? "Account created, check your email for the verification link" : "Account created, verify your email to continue",
      result,
      201
    );
  } catch (e) {
    next(e);
  }
});

authRouter.post("/login", perAddress, perAccount, async (req, res, next) => {
  try {
    const body = z.object({ email: z.string().email(), password: z.string().max(200) }).parse(req.body);
    ok(res, "Signed in", await auth.login(body.email, body.password));
  } catch (e) {
    next(e);
  }
});

authRouter.post("/refresh", perSession, async (req, res, next) => {
  try {
    const body = z.object({ refresh_token: z.string() }).parse(req.body);
    const payload = verifyToken(body.refresh_token);
    if (payload.typ !== "refresh") throw unauthenticated("Refresh token required");
    const user = await get("SELECT suspended, session_version FROM users WHERE id = ?", payload.sub);
    if (!user || !isCurrentSession(payload, user)) throw unauthenticated();
    if (user.suspended) throw new AppError("SUSPENDED", 403, "Account suspended");
    ok(res, "Token refreshed", { access_token: signAccessToken(payload.sub, payload.sid, user.session_version), refresh_token: signRefreshToken(payload.sub, payload.sid, user.session_version), token_type: "bearer" });
  } catch (e) {
    next(e);
  }
});

authRouter.post("/verify-email", perAddress, async (req, res, next) => {
  try {
    const token = z.object({ token: z.string() }).parse(req.body).token;
    ok(res, "Email verified, you can sign in now", await auth.verifyEmail(token));
  } catch (e) {
    next(e);
  }
});

authRouter.post("/resend-verification", perAddress, perAccount, async (req, res, next) => {
  try {
    const body = z.object({ email: z.string().email() }).parse(req.body);
    ok(res, "If that account exists, a new link was sent", await auth.resendVerification(body.email));
  } catch (e) {
    next(e);
  }
});

/** Says the same thing whether or not the address has an account. */
authRouter.post("/forgot-password", perAddress, perAccount, async (req, res, next) => {
  try {
    const body = z.object({ email: z.string().email("value is not a valid email") }).parse(req.body);
    ok(res, "If that account exists, a link to choose a new password is on its way", await auth.requestPasswordReset(body.email));
  } catch (e) {
    next(e);
  }
});

authRouter.post("/reset-password", perAddress, async (req, res, next) => {
  try {
    const body = z.object({ token: z.string().min(1).max(200), password: newPassword }).parse(req.body);
    ok(res, "Password changed, sign in with the new one", await auth.resetPassword(body.token, body.password));
  } catch (e) {
    next(e);
  }
});

/**
 * Local-mode convenience: read the latest verification token (dev console equivalent of MailPit).
 * It would hand any caller the ability to activate an account they do not own, so it does not
 * exist on a hosted deployment, whatever MODE says.
 */
authRouter.get("/dev-token", async (req, res, next) => {
  try {
    if (config.hosted) throw notFound("Resource");
    const email = z.object({ email: z.string().email() }).parse(req.query).email;
    const user = await get("SELECT email, verification_token, verified FROM users WHERE email = ?", email.toLowerCase());
    ok(res, "dev", { email, verified: !!user?.verified, verification_token: user?.verification_token ?? null });
  } catch (e) {
    next(e);
  }
});

authRouter.get("/me", requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    ok(res, "Current user", await auth.me(req.userId!));
  } catch (e) {
    next(e);
  }
});
