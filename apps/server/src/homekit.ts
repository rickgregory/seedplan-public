import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import { Accessory, Bridge, Categories, Characteristic, HAPStorage, HAPStatus, HapStatusError, MDNSAdvertiser, Service, uuid } from "@homebridge/hap-nodejs";
import { moisturePct, sensorLabel, type GatewaySnapshot, type HomeKitSettings } from "@seedplan/core";
import { getBeds } from "./beds";
import { DATA_DIR, type Db } from "./db";
import { getMonitorConfig } from "./gateway-monitor";
import { getSetting, setSetting } from "./settings";
import { ALERT_LABELS, activeAlerts, getTentConfig, type AlertKey, type TentService } from "./tent";

/**
 * A HomeKit bridge for Apple's Home app, **read-only**: it publishes the grow tent and soil moisture sensors, and optionally
 * Seedplan's alerts. Nothing in it can be switched, so Siri and automations can't change anything here (irrigation in particular is left out).
 *
 * HomeKit's own protocol handles pairing and encryption. The pairing keys live in `data/homekit/`, which is not in git.
 */
export type HomeKitConfig = {
  enabled: boolean;
  port: number;
  /** Also publish alerts. HomeKit has no alert type, so each one appears in Home as a sensor of its own. */
  alerts: boolean;
};
export const DEFAULT_HOMEKIT: HomeKitConfig = { enabled: false, port: 51827, alerts: false };
export const getHomeKitConfig = (db: Db): HomeKitConfig => ({ ...DEFAULT_HOMEKIT, ...(getSetting<Partial<HomeKitConfig>>(db, "homekit") ?? {}) });

export function saveHomeKitConfig(db: Db, body: Record<string, unknown>): HomeKitConfig {
  const cur = getHomeKitConfig(db);
  const port = body.port === undefined ? cur.port : Number(body.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("port must be between 1024 and 65535");
  const flag = (k: "enabled" | "alerts") => (body[k] === undefined ? cur[k] : body[k] === true);
  const next = { enabled: flag("enabled"), port, alerts: flag("alerts") };
  setSetting(db, "homekit", next);
  return next;
}

type Identity = { username: string; pincode: string };
/** HomeKit refuses setup codes that are trivially guessable. */
const WEAK_PINS = new Set(["12345678", "87654321", ...Array.from({ length: 10 }, (_, d) => String(d).repeat(8))]);

export function newIdentity(): Identity {
  const mac = randomBytes(6);
  mac[0] = (mac[0] | 0x02) & 0xfe; // locally administered, unicast
  let digits: string;
  do digits = String(randomInt(0, 100_000_000)).padStart(8, "0"); while (WEAK_PINS.has(digits));
  return { username: [...mac].map((b) => b.toString(16).padStart(2, "0")).join(":").toUpperCase(), pincode: `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}` };
}
function getIdentity(db: Db): Identity {
  const saved = getSetting<Identity>(db, "homekitIdentity");
  if (saved) return saved;
  const made = newIdentity();
  setSetting(db, "homekitIdentity", made);
  return made;
}

// ---------------- what to publish ----------------
/**
 * One accessory in the Home app. A property that is present declares that service; `null` means "we don't know right now",
 * which Home shows as No Response rather than repeating an old number.
 */
export type HomeKitItem = {
  /** Stable forever: HomeKit keys rooms and automations to it. */
  id: string;
  name: string;
  tempC?: number | null;
  humidity?: number | null;
  /** An alert, shown as a contact sensor: true = the alert is on ("open"). */
  alert?: boolean;
  lowBattery?: boolean;
};

const SOIL_STALE_MS = 15 * 60_000;

/** HomeKit allows only letters, numbers, spaces and apostrophes in names, starting and ending with a letter or number. */
export const homeKitName = (s: string) =>
  s.replace(/[’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60).replace(/^'+|[' ]+$/g, "") || "Sensor";

export function homeKitItems(db: Db, tent: Pick<TentService, "status">, gateway: GatewaySnapshot, now: number): HomeKitItem[] {
  const out: HomeKitItem[] = [];
  const cfg = getTentConfig(db), { alerts } = getHomeKitConfig(db);
  if (cfg.enabled) {
    const s = tent.status(), cur = s.now && !s.now.stale ? s.now : null;
    const channel = cfg.tempField?.match(/^temp(\d)f$/)?.[1];
    const sensor = channel ? gateway.sensors.find((x) => x.model === "wh31" && x.channel === +channel && x.listed) : undefined;
    out.push({
      id: "tent", name: homeKitName(cfg.name),
      tempC: cur?.tempF === null || cur?.tempF === undefined ? null : Math.round(((cur.tempF - 32) / 1.8) * 10) / 10,
      humidity: cur?.humidity === null || cur?.humidity === undefined ? null : Math.round(cur.humidity),
      ...(sensor && sensor.battery.state !== "unknown" ? { lowBattery: sensor.battery.state === "low" } : {}),
    });
    const on = new Set(activeAlerts(db).map((a) => a.key));
    const keys: AlertKey[] = ["temp", "humidity", ...(cfg.vpdAlerts ? (["vpdLow", "vpdHigh"] as const) : []), ...(cfg.lightField || s.light ? (["light"] as const) : []), "stale"];
    if (alerts) for (const key of keys) out.push({ id: `tent-alert:${key}`, name: homeKitName(`${cfg.name} ${ALERT_LABELS[key]}`), alert: on.has(key) });
  }

  for (const s of gateway.sensors) {
    if (s.model !== "wh51") continue;
    const fresh = s.lastSeen !== null && now - s.lastSeen <= SOIL_STALE_MS, pct = fresh ? moisturePct(s.readings) : null;
    const label = s.friendlyName ?? s.bed ?? sensorLabel(s);
    out.push({
      id: `soil:${s.key}`, name: homeKitName(/soil/i.test(label) ? label : `${label} soil`), humidity: pct === null ? null : Math.min(100, Math.max(0, Math.round(pct))),
      ...(s.battery.state !== "unknown" ? { lowBattery: s.battery.state === "low" } : {}),
    });
  }

  if (alerts && getMonitorConfig(db).alerts) {
    const active = (db.prepare("SELECT key FROM gateway_alerts WHERE active = 1").all() as { key: string }[]).map((r) => r.key);
    for (const bed of getBeds(db)) {
      if (bed.lowMoisture === null || !gateway.sensors.some((s) => s.model === "wh51" && bed.sensorKeys.includes(s.key))) continue;
      out.push({ id: `bed-alert:${bed.id}`, name: homeKitName(`${bed.name} soil is dry`), alert: active.some((k) => k.startsWith(`soil:${bed.id}:`)) });
    }
  }
  return out;
}

// ---------------- HAP objects ----------------
const noResponse = () => new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);

/** Make an accessory's services and values match the item. */
export function applyItem(acc: Accessory, item: HomeKitItem) {
  const info = acc.getService(Service.AccessoryInformation)!;
  info.setCharacteristic(Characteristic.Manufacturer, "Seedplan").setCharacteristic(Characteristic.Model, item.alert === undefined ? "Sensor" : "Alert").setCharacteristic(Characteristic.SerialNumber, item.id.slice(0, 64));

  const service = (type: typeof Service.TemperatureSensor | typeof Service.HumiditySensor | typeof Service.ContactSensor | typeof Service.Battery, wanted: boolean) => {
    const have = acc.getService(type);
    if (!wanted) { if (have) acc.removeService(have); return undefined; }
    return have ?? acc.addService(new (type as new (name: string) => Service)(item.name));
  };
  const put = (s: Service, type: typeof Characteristic.CurrentTemperature | typeof Characteristic.CurrentRelativeHumidity, value: number | null) => {
    s.getCharacteristic(type).updateValue(value === null ? noResponse() : value);
  };
  const temp = service(Service.TemperatureSensor, item.tempC !== undefined);
  if (temp) put(temp, Characteristic.CurrentTemperature, item.tempC!);
  const hum = service(Service.HumiditySensor, item.humidity !== undefined);
  if (hum) put(hum, Characteristic.CurrentRelativeHumidity, item.humidity!);
  const contact = service(Service.ContactSensor, item.alert !== undefined);
  contact?.getCharacteristic(Characteristic.ContactSensorState).updateValue(item.alert ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED : Characteristic.ContactSensorState.CONTACT_DETECTED);
  const batt = service(Service.Battery, item.lowBattery !== undefined);
  batt?.getCharacteristic(Characteristic.StatusLowBattery).updateValue(item.lowBattery ? Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW : Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL);
}

/** Add, update and remove bridged accessories so the bridge matches the list. */
export function syncBridge(bridge: Bridge, items: HomeKitItem[]) {
  const have = new Map(bridge.bridgedAccessories.map((a) => [a.UUID, a]));
  for (const item of items) {
    const id = uuid.generate(`seedplan:${item.id}`);
    const existing = have.get(id);
    have.delete(id);
    if (existing) { applyItem(existing, item); continue; } // the name is left alone, so a rename made in the Home app stays
    const acc = new Accessory(item.name, id);
    applyItem(acc, item);
    bridge.addBridgedAccessory(acc);
  }
  for (const gone of have.values()) bridge.removeBridgedAccessory(gone);
}

// ---------------- service ----------------
const portFree = (port: number) => new Promise<void>((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", (e: NodeJS.ErrnoException) => reject(new Error(e.code === "EADDRINUSE" ? `Port ${port} is already in use` : e.message)));
  probe.listen(port, () => probe.close(() => resolve()));
});

let storageDir: string | null = null;
/** The library keeps one storage location per process and it must be chosen before first use. */
function useStorage(dir: string) {
  if (storageDir) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  HAPStorage.setCustomStoragePath(dir);
  storageDir = dir;
}

export function createHomeKit(db: Db, deps: { tent: Pick<TentService, "status">; gateway: () => GatewaySnapshot }, opts: { dir?: string; now?: () => number; advertiser?: MDNSAdvertiser } = {}) {
  const now = opts.now ?? Date.now;
  const dir = opts.dir ?? (process.env.SEEDPLAN_HOMEKIT_DIR || path.join(DATA_DIR, "homekit"));
  let running: { bridge: Bridge; port: number } | null = null, error: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const items = () => homeKitItems(db, deps.tent, deps.gateway(), now());

  /** One start/stop at a time. */
  const queue = <T>(fn: () => Promise<T>): Promise<T> => { const run = chain.then(fn); chain = run.catch(() => undefined); return run; };

  function sync() {
    if (!running) return;
    try { syncBridge(running.bridge, items()); } catch (e) { console.warn("homekit sync:", e instanceof Error ? e.message : e); }
  }
  async function shutdown(forget = false) {
    if (timer) { clearInterval(timer); timer = null; }
    const r = running;
    running = null;
    if (r) await (forget ? r.bridge.destroy() : r.bridge.unpublish()).catch((e) => console.warn("homekit stop:", e instanceof Error ? e.message : e));
  }
  async function start() {
    const cfg = getHomeKitConfig(db);
    error = null;
    if (!cfg.enabled) return shutdown();
    if (running?.port === cfg.port) return sync();
    await shutdown();
    let bridge: Bridge | null = null;
    try {
      await portFree(cfg.port);
      useStorage(dir);
      const identity = getIdentity(db);
      bridge = new Bridge("Seedplan", uuid.generate(`seedplan:bridge:${identity.username}`));
      bridge.getService(Service.AccessoryInformation)!.setCharacteristic(Characteristic.Manufacturer, "Seedplan").setCharacteristic(Characteristic.Model, "Garden bridge");
      syncBridge(bridge, items()); // everything must be there before publishing, or HomeKit forgets the rooms of anything missing
      // On Linux, share the system's Avahi daemon when it's there instead of running a second mDNS responder.
      const advertiser = opts.advertiser ?? (process.platform === "linux" && fs.existsSync("/run/avahi-daemon/socket") ? MDNSAdvertiser.AVAHI : MDNSAdvertiser.CIAO);
      await bridge.publish({ username: identity.username, pincode: identity.pincode, port: cfg.port, category: Categories.BRIDGE, advertiser });
      running = { bridge, port: cfg.port };
      timer = setInterval(sync, 15_000);
      timer.unref?.();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      await bridge?.unpublish().catch(() => undefined);
    }
  }

  return {
    /** Start, stop or restart so the bridge matches the saved settings. */
    apply: () => queue(start),
    stop: () => queue(() => shutdown()),
    sync,
    /** Forget every paired Apple device and issue a new setup code. */
    reset: () => queue(async () => {
      await shutdown(true);
      setSetting(db, "homekitIdentity", newIdentity());
      await start();
    }),
    settingsView(): HomeKitSettings {
      const cfg = getHomeKitConfig(db);
      const paired = !!running?.bridge._accessoryInfo?.paired();
      return {
        enabled: cfg.enabled, port: cfg.port, alerts: cfg.alerts, running: !!running, error, paired,
        // The setup code is only useful, and only shown, while nothing is paired.
        setupCode: running && !paired ? getIdentity(db).pincode : null,
        accessories: running ? items().map((i) => i.name) : [],
      };
    },
  };
}
export type HomeKitService = ReturnType<typeof createHomeKit>;
