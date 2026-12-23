import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CONFIRM, TOKEN_ROUTES, revokeAll } from "./auth";
import { DAY, HOUR, MIN, PASS, SITE, app, cookieOf, db, from, login, send, signedIn, split, via, wait } from "./auth-testkit";

describe("confirming risky changes", () => {
  it("asks again after 10 minutes, on every route listed", async () => {
    const cookie = await signedIn(); wait(10 * MIN);
    for (const r of CONFIRM) { const { method, url } = split(r), res = await send(method, url, from({ cookie }), {}); expect([res.statusCode, res.json().code], r).toEqual([403, "reauth"]); }
    expect((await login("wrong password", from({ cookie }))).statusCode).toBe(401);
    expect((await send("PUT", "/api/irrigation/paused", from({ cookie }), { paused: false })).json().code).toBe("reauth");
    const again = await login(PASS, from({ cookie }));
    expect(again.statusCode).toBe(200); expect(again.headers["set-cookie"]).toBeUndefined();
    expect((await send("PUT", "/api/irrigation/paused", from({ cookie }), { paused: false })).statusCode).toBe(200);
  });
  it("never stands in the way of stopping or pausing water", async () => {
    const cookie = await signedIn(); wait(DAY);
    expect((await send("PUT", "/api/irrigation/paused", from({ cookie }), { paused: true })).statusCode).toBe(200);
    expect((await send("POST", "/api/irrigation/zones/1/stop", from({ cookie }), {})).json().code).toBeUndefined();
  });
});

describe("access tokens", () => {
  const make = async (cookie: string, scope: string) => (await send("POST", "/api/auth/tokens", from({ cookie }), { name: scope, scope })).json().token as string;
  it("reach only the route they're for", async () => {
    const cookie = await signedIn();
    for (const scope of ["tent", "packets"] as const) {
      const token = await make(cookie, scope), authorization = `Bearer ${token}`;
      for (const r of app.auth.routes.filter((r) => !/^OPTIONS /.test(r))) {
        const { method, url } = split(r), res = await send(method, url, via({ authorization }), method === "GET" || method === "HEAD" ? undefined : {});
        if (r.replace(/^HEAD /, "GET ") === TOKEN_ROUTES[scope]) expect([401, 403], r).not.toContain(res.statusCode); else expect(res.statusCode, r).toBe(403);
      }
      expect(JSON.stringify(db.prepare("SELECT * FROM auth_tokens").all())).not.toContain(token);
    }
  });
  it("don't gain anything from a cookie, and stop working when removed", async () => {
    const cookie = await signedIn(), authorization = `Bearer ${await make(cookie, "tent")}`;
    expect((await send("GET", "/api/seeds", via({ authorization, cookie }))).statusCode).toBe(403);
    const { tokens } = (await send("GET", "/api/auth", via({ cookie }))).json();
    expect(tokens[0]).toMatchObject({ name: "tent", scope: "tent" }); expect(tokens[0]).not.toHaveProperty("hash");
    await send("DELETE", `/api/auth/tokens/${tokens[0].id}`, from({ cookie }));
    expect((await send("GET", "/api/tent", via({ authorization }))).statusCode).toBe(401);
  });
  it("aren't accepted over plain HTTP from the internet", async () => {
    const authorization = `Bearer ${await make(await signedIn(), "tent")}`;
    expect((await send("GET", "/api/tent", via({ authorization, "x-forwarded-proto": "http" }))).statusCode).toBe(403);
  });
});

/** Just enough of an authenticator to answer the browser's side of WebAuthn. */
function authenticator(origin = `https://${SITE}`, rp = SITE) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), id = randomBytes(16), b64 = (b: Buffer) => b.toString("base64url");
  const j = publicKey.export({ format: "jwk" }), bytes = (b: Buffer) => Buffer.concat([Buffer.from([0x58, b.length]), b]), text = (s: string) => Buffer.concat([Buffer.from([0x60 + s.length]), Buffer.from(s)]);
  const cose = Buffer.concat([Buffer.from([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21]), bytes(Buffer.from(j.x!, "base64url")), Buffer.from([0x22]), bytes(Buffer.from(j.y!, "base64url"))]);
  const auth = (flags: number, more = Buffer.alloc(0)) => Buffer.concat([createHash("sha256").update(rp).digest(), Buffer.from([flags, 0, 0, 0, 0]), more]);
  const client = (type: string, challenge: string) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const wrap = (response: object) => ({ id: b64(id), rawId: b64(id), type: "public-key", clientExtensionResults: {}, response });
  return {
    create: (challenge: string, flags = 0x45) => {
      const data = auth(flags, Buffer.concat([Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]));
      return wrap({ clientDataJSON: b64(client("webauthn.create", challenge)), transports: ["internal"], attestationObject: b64(Buffer.concat([Buffer.from([0xa3]), text("fmt"), text("none"), text("attStmt"), Buffer.from([0xa0]), text("authData"), bytes(data)])) });
    },
    get: (challenge: string, flags = 0x05) => {
      const data = auth(flags), c = client("webauthn.get", challenge);
      return wrap({ clientDataJSON: b64(c), authenticatorData: b64(data), signature: b64(createSign("sha256").update(Buffer.concat([data, createHash("sha256").update(c).digest()])).sign(privateKey)) });
    },
  };
}
describe("passkeys", () => {
  const P = "/api/auth/passkeys";
  async function add(cookie: string, key = authenticator()) {
    const o = (await send("POST", `${P}/add-options`, from({ cookie }))).json();
    return { key, o, res: await send("POST", `${P}/add`, from({ cookie }), { name: "Laptop", answer: key.create(o.challenge) }) };
  }
  const challenge = async () => (await send("POST", `${P}/login-options`, from())).json().challenge as string;
  const use = (answer: unknown, headers = from()) => send("POST", `${P}/login`, headers, { answer });

  it("sign in, and confirm risky changes", async () => {
    const cookie = await signedIn(), { key, res } = await add(cookie);
    expect(res.json().passkeys).toMatchObject([{ name: "Laptop", site: SITE }]);
    expect((await send("GET", "/api/auth/status", via())).json().passkeys).toBe(true);
    const r = await use(key.get(await challenge()));
    expect(r.statusCode).toBe(200);
    expect((await send("GET", "/api/seeds", via({ cookie: cookieOf(r) }))).statusCode).toBe(200);
    wait(HOUR);
    expect((await use(key.get(await challenge()), from({ cookie }))).statusCode).toBe(200);
    expect((await send("POST", `${P}/add-options`, from({ cookie }))).statusCode).toBe(200);
  });
  it("answer a challenge once, in time, and only for its purpose", async () => {
    const cookie = await signedIn(), { key } = await add(cookie), c = await challenge();
    expect((await use(key.get(c))).statusCode).toBe(200);
    expect((await use(key.get(c))).statusCode).toBe(401);
    const late = await challenge(); wait(5 * MIN); expect((await use(key.get(late))).statusCode).toBe(401);
    const other = (await send("POST", `${P}/add-options`, from({ cookie }))).json().challenge;
    expect((await use(key.get(other))).statusCode).toBe(401);
    expect((await use(key.get("made-up"))).statusCode).toBe(401);
  });
  it("need the owner present, the right site and a known key", async () => {
    const cookie = await signedIn(), { key } = await add(cookie);
    expect((await use(key.get(await challenge(), 0x01))).statusCode).toBe(401); // touched, but nobody verified
    expect((await use(authenticator().get(await challenge()))).statusCode).toBe(401);
    expect((await add(cookie, authenticator("https://evil.example"))).res.statusCode).toBe(400);
    expect((await add(cookie, authenticator(undefined, "evil.example"))).res.statusCode).toBe(400);
    for (const answer of [undefined, null, {}, "x"]) expect((await use(answer)).statusCode).toBe(401);
  });
  it("aren't offered over plain HTTP", async () => {
    const http = from({ "x-forwarded-proto": "http", "x-forwarded-for": "192.168.1.5", origin: `http://${SITE}` });
    expect((await send("POST", `${P}/login-options`, http)).statusCode).toBe(400);
  });
  it("go away with --revoke-all, and so do tokens", async () => {
    const cookie = await signedIn(), { key } = await add(cookie);
    await send("POST", "/api/auth/tokens", from({ cookie }), { name: "Mac", scope: "tent" });
    revokeAll(db);
    expect((await use(key.get(await challenge()))).statusCode).toBe(401);
    expect(db.prepare("SELECT count(*) n FROM auth_tokens").get()).toEqual({ n: 0 });
  });
});
