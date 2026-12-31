import type { NextFunction, Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { rateLimited } from "./errors";

/** Attach a request id (§41.1 improvement) and log method/path/status/ms. */
export function requestContext(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  const given = req.headers["x-request-id"];
  const rid = typeof given === "string" && /^[\w-]{8,64}$/.test(given) ? given : randomUUID();
  res.setHeader("X-Request-Id", rid);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  // answers belong to one person; the few public files say otherwise themselves
  res.setHeader("Cache-Control", "no-store");
  res.on("finish", () => {
    if (configQuiet(req.path)) return;
    console.log(`[api] ${req.method} ${req.path} → ${res.statusCode} ${Date.now() - start}ms (${rid.slice(0, 8)})`);
  });
  next();
}

const configQuiet = (p: string) => p === "/healthz" || p.startsWith("/tracking/");

/** In-memory sliding-window limiter (§33.4 route classes); each server instance counts for itself. */
const buckets = new Map<string, { hits: number[]; windowMs: number }>();

/**
 * Counted per signed-in person where there is one. An address alone is a poor key
 * here: everybody who comes through the website reaches the API from the same few
 * addresses, so one busy person would lock out the rest.
 */
const personOrAddress = (req: Request) => (req as Request & { userId?: string }).userId ?? req.ip ?? "local";

export function rateLimit(scope: string, max: number, windowMs: number, keyOf: (req: Request) => string = personOrAddress) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${scope}:${keyOf(req)}`;
    const now = Date.now();
    const hits = (buckets.get(key)?.hits ?? []).filter((t) => now - t < windowMs);
    buckets.set(key, { hits, windowMs });
    res.setHeader("X-RateLimit-Limit", String(max));
    if (hits.length >= max) {
      const retryAfter = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
      res.setHeader("X-RateLimit-Remaining", "0");
      res.setHeader("Retry-After", String(retryAfter));
      return next(rateLimited(retryAfter, "Too many requests"));
    }
    hits.push(now);
    res.setHeader("X-RateLimit-Remaining", String(max - hits.length));
    next();
  };
}

/** Periodic sweep so idle buckets don't leak. */
export function startRateLimitSweeper() {
  setInterval(() => {
    const now = Date.now();
    for (const [key, b] of buckets) if (!b.hits.some((t) => now - t < b.windowMs)) buckets.delete(key);
  }, 5 * 60_000).unref();
}
