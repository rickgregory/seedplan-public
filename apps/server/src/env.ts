import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./db";

// Minimal .env loader (no dependency). Real environment variables win.
const file = path.resolve(DATA_DIR, "../../../.env");
if (fs.existsSync(file)) for (const l of fs.readFileSync(file, "utf8").split("\n")) {
  const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
