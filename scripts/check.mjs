/** `./install.sh --check`: says whether Seedplan is installed and running here, and what to do next. Changes nothing. */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];
const ok = (text) => console.log(`ok       ${text}`);
const info = (text) => console.log(`-        ${text}`);
const problem = (text, fix) => { console.log(`PROBLEM  ${text}`); problems.push(fix); };

const inUse = (port) => new Promise((done) => {
  const s = net.connect(port, "localhost").on("connect", () => { s.destroy(); done(true); }).on("error", () => done(false));
});
const get = async (url) => {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); return r.ok ? await r.text() : null; } catch { return null; }
};

const [major, minor] = process.versions.node.split(".").map(Number);
if (major > 22 || (major === 22 && minor >= 13)) ok(`Node.js ${process.version}`);
else problem(`Node.js ${process.version} is too old`, "Install Node.js 22.13 or later from https://nodejs.org");

const installed = ["tsx/dist/cli.mjs", "vite/bin/vite.js"].every((f) => fs.existsSync(path.join(root, "node_modules", f)));
if (installed) ok("Seedplan is installed");
else problem("Seedplan isn't installed", "Run ./install.sh (on Windows, npm install)");

const service = fs.existsSync(path.join(os.homedir(), ".config/systemd/user/seedplan-api.service"));
if (service) info("Set up as a service on this server");

let status = null;
try { status = JSON.parse(await get("http://127.0.0.1:8787/api/auth/status")); } catch { /* something else answered */ }
const api = typeof status?.required === "boolean";
if (api) ok("The API is running on port 8787");
else if (await inUse(8787)) problem("Another program is using port 8787", "Stop whatever is using port 8787");
else if (service) problem("The service isn't running", "See why with: journalctl --user -u seedplan-api.service -n 30 --no-pager");
else info("The API isn't running");

let web = false;
if (service || (api && status.required)) {
  if (api && !status.setUp) problem("No password is set, so nobody can sign in", "Have the person who owns this Seedplan run npm run password in a terminal");
  else if (api) ok("A password is set");
} else {
  web = /<title>Seedplan/i.test(await get("http://localhost:5173/") ?? "");
  if (web) ok("The web app is running at http://localhost:5173");
  else if (await inUse(5173)) problem("Another program is using port 5173", "Stop whatever is using port 5173");
  else if (api) problem("The API is running without the web app", "Stop it, then run npm start, which runs both");
  else info("The web app isn't running");
}

console.log("");
if (problems.length) {
  console.log(`To do:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exitCode = 1;
} else console.log(web ? "Seedplan is ready: open http://localhost:5173" : api ? "Seedplan is running." : "Ready to start: npm start");
