/**
 * Sign in to a deployment and keep the access token in backend/prodtok (it lives 15 minutes).
 *   JAMS_EMAIL=… JAMS_PASSWORD=… npx tsx scripts/get-prodtok.ts
 * The file is ignored by git; the password belongs in the environment, never in here.
 */
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.JAMS_API ?? "https://backend-v0-3aeu-omega.vercel.app/api/v1";
const { JAMS_EMAIL: email, JAMS_PASSWORD: password } = process.env;
if (!email || !password) {
  console.error("Set JAMS_EMAIL and JAMS_PASSWORD first.");
  process.exit(1);
}

const res = await fetch(`${BASE}/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password }) });
const json = await res.json();
const token = json?.data?.access_token;
if (!token) {
  console.error("Sign-in failed:", json?.message ?? res.status);
  process.exit(1);
}
fs.writeFileSync(path.join(process.cwd(), "prodtok"), token, { mode: 0o600 });
console.log("Saved to prodtok.");
