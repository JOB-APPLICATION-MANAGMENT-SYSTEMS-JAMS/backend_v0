import express from "express";
import cors from "cors";
import { apiRouter, apiIndex } from "./routes/index";
import { errorHandler } from "./core/errors";
import { requestContext, startRateLimitSweeper } from "./core/middleware";
import { config } from "./core/config";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // one proxy (the host's own) sits in front, so req.ip is the caller and not that proxy
  app.set("trust proxy", config.hosted ? 1 : false);
  if (config.hosted && !process.env.JWT_SECRET) console.warn("[jams] JWT_SECRET is not set; signing sessions with a key derived from DATABASE_URL. Set JWT_SECRET on the deployment.");
  app.use(
    cors({
      origin: config.webOrigin === "*" ? true : config.webOrigin.split(",").map((s) => s.trim()),
      // auth is a Bearer header (never a cookie) → credentialed CORS is only enabled
      // when WEB_ORIGIN pins the callers; the wildcard dev default stays credential-free
      credentials: config.webOrigin !== "*",
    })
  );
  // 8mb: the pitch preview uploads files/CVs as base64 JSON (§19.1 attachments)
  app.use(express.json({ limit: "8mb" }));
  app.use(requestContext);
  startRateLimitSweeper();

  app.use("/api/v1", apiRouter);
  // convenience: docs-style index listing (replaces FastAPI /docs for humans)
  app.get("/", (_req, res) => res.json(apiIndex()));
  app.use((_req, res) => res.status(404).json({ status: "failure", status_code: 404, message: "Route not found", error: { code: "NOT_FOUND" } }));
  app.use(errorHandler);
  return app;
}
