import { ABS_MAX_RUN_MINUTES } from "@seedplan/core";

/**
 * Client for an Ecowitt gateway's local HTTP API (GW1200 / GW2000 / GW3000) controlling IoT valves (WFC01, WFC02).
 *
 * The API is undocumented by Ecowitt; the request shapes below follow the community project `ecowitt-controller` (MIT),
 * whose source comments say they were verified on real WFC01/WFC02 hardware:
 *   GET  /get_iot_device_list
 *   POST /parse_quick_cmd_iot   {"command":[{"cmd":"quick_run","id":N,"model":M,"always_on":0,"val_type":1,"val":MINUTES}]}
 *   POST /parse_quick_cmd_iot   {"command":[{"cmd":"quick_stop","id":N,"model":M}]}
 * `val_type` 0 = seconds, 1 = minutes. Minutes must be sent as val_type 1 (a large seconds count makes the gateway fall back
 * to a ~3 minute default). We ONLY ever send timed runs (always_on 0), never "stay on".
 * Treat every response as unverified until you've done a supervised test run on your own hardware.
 */
export type GatewayConfig = { host: string; user?: string; password?: string };

/**
 * Read-only endpoints the gateway monitor may fetch. Deliberately a closed list: some responses (device info) contain
 * passwords, so callers must pick out the fields they need, and settings endpoints that exist mainly to return secrets are left out.
 */
export type GatewayReadPath = "get_version" | "get_device_info" | "get_livedata_info" | `get_sensors_info?page=${number}`;

export type ValveInfo = {
  id: number; model: number; nickname: string | null; online: boolean; battery: number | null; signal: number | null;
  /** null when the gateway doesn't report it. */
  running: boolean | null;
};

type FetchFn = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: "error" | "follow" | "manual" }) =>
  Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** Only RFC 1918 LAN addresses or .local/single-label hostnames: this setting must never point the server at the open internet or loopback/metadata. */
export function validateGatewayHost(host: string): string {
  const h = host.trim();
  const m = h.match(/^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/);
  if (!m) throw new Error("Gateway address must be an IP address or hostname (optionally :port).");
  const name = m[1];
  const lower = name.toLowerCase();
  const ip = name.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ip) {
    const octets = [ip[1], ip[2], ip[3], ip[4]];
    if (octets.some((o) => o.length > 1 && o.startsWith("0"))) throw new Error("Not a valid IP address.");
    const nums = octets.map(Number);
    if (nums.some((n) => n > 255)) throw new Error("Not a valid IP address.");
    const [a, b] = nums;
    const lan = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    if (!lan) throw new Error("The gateway must be on your local network (192.168.x.x, 10.x.x.x or 172.16–31.x.x).");
  } else {
    // Reject numeric/hex/shorthand IPv4 bypasses (e.g. 134744072, 0x08080808, 10.1) and localhost.
    if (lower === "localhost" || lower === "localhost.local" || /^0x[0-9a-f]+$/i.test(lower) || /^\d+(\.\d+)*$/.test(lower)) {
      throw new Error("The gateway must be on your local network (192.168.x.x, 10.x.x.x or 172.16–31.x.x).");
    }
    const singleLabel = /^[A-Za-z][A-Za-z0-9-]{0,61}[A-Za-z0-9]?$/.test(name) && !name.endsWith("-");
    const dotLocal = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.local$/i.test(name);
    if (!singleLabel && !dotLocal) {
      throw new Error("Use an IP address on your local network, a single-word hostname, or a .local name.");
    }
  }
  if (m[2] && (+m[2] < 1 || +m[2] > 65535)) throw new Error("Invalid port.");
  return h;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class GatewayClient {
  private chain: Promise<unknown> = Promise.resolve();
  private lastCallEnd = 0;
  constructor(private cfg: GatewayConfig, private fetchFn: FetchFn = (u, i) => fetch(u, i), private timeoutMs = 8000, private minGapMs = 350) {
    validateGatewayHost(cfg.host);
    if (cfg.user && cfg.user.includes(":")) throw new Error("Gateway user must not contain ':'.");
  }

  /** One request at a time per gateway, with a small gap, as the gateway is a tiny embedded web server. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => {
      const wait = this.lastCallEnd + this.minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      try { return await fn(); } finally { this.lastCallEnd = Date.now(); }
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async request(path: string, body?: unknown): Promise<string> {
    const headers: Record<string, string> = {};
    if (this.cfg.user && this.cfg.password) headers.authorization = `Basic ${Buffer.from(`${this.cfg.user}:${this.cfg.password}`).toString("base64")}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(`http://${this.cfg.host}/${path}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ctl.signal, redirect: "error" });
      const text = await res.text();
      if (!res.ok) throw new Error(`Gateway answered HTTP ${res.status} for /${path}`);
      return text;
    } catch (e) {
      if ((e as Error).name === "AbortError") throw new Error(`Gateway ${this.cfg.host} did not answer within ${this.timeoutMs / 1000} s`);
      throw e instanceof Error ? e : new Error(String(e));
    } finally { clearTimeout(t); }
  }

  async getJson(path: GatewayReadPath): Promise<unknown> {
    const text = await this.serial(() => this.request(path));
    // Never pass the parser's own message on: it quotes the response, which can contain secrets.
    try { return JSON.parse(text); } catch { throw new Error(`Gateway returned something that isn't JSON for /${path.split("?")[0]}`); }
  }

  async listValves(): Promise<ValveInfo[]> {
    const text = await this.serial(() => this.request("get_iot_device_list"));
    let j: { command?: Record<string, unknown>[] };
    try { j = JSON.parse(text); } catch { throw new Error("Gateway returned something that isn't JSON for the device list (is this an IoT-capable gateway?)"); }
    if (!Array.isArray(j.command)) throw new Error("Gateway device list had no 'command' array (is this an IoT-capable gateway: GW1200, GW2000 or GW3000?)");
    return j.command.map((d) => ({
      id: Number(d.id), model: Number(d.model),
      nickname: typeof d.nickname === "string" ? d.nickname : null,
      online: Number(d.rfnet_state) === 1,
      battery: d.battery === undefined ? null : Number(d.battery), signal: d.signal === undefined ? null : Number(d.signal),
      running: d.iot_running === undefined ? null : Number(d.iot_running) === 1,
    })).filter((d) => Number.isInteger(d.id) && Number.isInteger(d.model));
  }

  /** Start a TIMED run; the device closes itself when the time is up. */
  async run(id: number, model: number, minutes: number): Promise<void> {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > ABS_MAX_RUN_MINUTES) throw new Error(`Refusing to send a run of ${minutes} minutes (allowed 1–${ABS_MAX_RUN_MINUTES}).`);
    await this.serial(() => this.request("parse_quick_cmd_iot", { command: [{ always_on: 0, val_type: 1, val: minutes, cmd: "quick_run", id, model }] }));
  }

  async stop(id: number, model: number): Promise<void> {
    await this.serial(() => this.request("parse_quick_cmd_iot", { command: [{ cmd: "quick_stop", id, model }] }));
  }
}
