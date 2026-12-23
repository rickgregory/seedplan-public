/** `npm start`: runs the API and the web app together on this computer. Ctrl-C stops both. */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = (file) => path.join(root, "node_modules", file);
const tsx = bin("tsx/dist/cli.mjs"), vite = bin("vite/bin/vite.js");
if (!fs.existsSync(tsx) || !fs.existsSync(vite)) { console.error("Seedplan isn't installed yet. Run ./install.sh (or npm install) first."); process.exit(1); }

// The web app expects the API on 8787, and the API only takes changes from a page on 5173.
const API = 8787, WEB = 5173;
const inUse = (port) => new Promise((done) => {
  const s = net.connect(port, "localhost").on("connect", () => { s.destroy(); done(true); }).on("error", () => done(false));
});
for (const port of [API, WEB]) if (await inUse(port)) {
  console.error(`Port ${port} is already in use. Seedplan may already be running: try http://localhost:${WEB}`);
  process.exit(1);
}

const children = [];
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const c of children) c.kill("SIGTERM");
}
function run(name, app, args, env = {}) {
  const child = spawn(process.execPath, args, { cwd: path.join(root, "apps", app), stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, ...env } });
  children.push(child);
  child.on("exit", (code) => {
    if (!stopping) console.error(`\nThe ${name} stopped, so Seedplan is closing.`);
    stop(code || 1);
  });
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => stop(0));

run("API", "server", [tsx, "src/index.ts", "--local"], { PORT: String(API) });
run("web app", "web", [vite, "--port", String(WEB), "--strictPort"]);
