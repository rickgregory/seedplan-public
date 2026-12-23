/** `npm run password`: sets the login password, or replaces a lost one. Run it on the server, as the user Seedplan runs as. */
import path from "node:path";
import readline from "node:readline";
import { Writable } from "node:stream";
import "./env";
import { DATA_DIR, openDb } from "./db";
import { MIN_PASSWORD, checkNewPassword, isSetUp, revokeAll, setPassword } from "./auth";

const args = process.argv.slice(2);
if (args.some((a) => a !== "--revoke-all")) {
  console.log("Usage: npm run password [-- --revoke-all]\n\n  --revoke-all   also remove every passkey and access token, if someone else may have got in");
  process.exit(args.includes("--help") || args.includes("-h") ? 0 : 2);
}
if (!process.stdin.isTTY) { console.error("Run this in a terminal, so the password can be typed without being shown."); process.exit(2); }

const ask = (prompt: string) => new Promise<string>((done) => {
  process.stdout.write(prompt);
  const rl = readline.createInterface({ input: process.stdin, output: new Writable({ write: (_c, _e, next) => next() }), terminal: true });
  rl.on("SIGINT", () => { console.log("\nNothing changed."); process.exit(130); });
  rl.question("", (answer) => { rl.close(); process.stdout.write("\n"); done(answer); });
});

const file = path.resolve(process.env.SEEDPLAN_DB || path.join(DATA_DIR, "seedplan.db"));
const db = openDb(file), had = isSetUp(db);
console.log(`Database: ${file}`);
console.log(had ? "This replaces the password and signs out every browser." : `Choose a password of at least ${MIN_PASSWORD} characters.`);
try {
  const password = checkNewPassword(await ask("New password: "));
  if ((await ask("Again: ")) !== password) throw new Error("Those didn't match");
  if (args.includes("--revoke-all")) revokeAll(db);
  await setPassword(db, password);
  console.log(`Password ${had ? "changed" : "set"}.${args.includes("--revoke-all") ? " Passkeys and access tokens removed." : ""} You can sign in now.`);
} catch (e) { console.error(`${e instanceof Error ? e.message : e}. Nothing changed.`); process.exitCode = 1; }
finally { db.close(); }
