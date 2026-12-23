import { describe, expect, it } from "vitest";
import { Accessory, Bridge, Characteristic, Service, uuid } from "@homebridge/hap-nodejs";
import type { GatewaySensor, GatewaySnapshot } from "@seedplan/core";
import { openDb } from "./db";
import { homeKitItems, homeKitName, newIdentity, saveHomeKitConfig, syncBridge } from "./homekit";
import { buildApp } from "./index";
import { createTentService, ingestReading, getTentConfig, saveTentConfig } from "./tent";

const NOW = Date.UTC(2026, 11, 3, 18);
const soil = (over: Partial<GatewaySensor> = {}): GatewaySensor => ({
  key: "wh51-12345", id: "12345", model: "wh51", name: "Soil moisture CH1", channel: 1, battery: { raw: "4", state: "ok", volts: 1.4 }, signal: 4, rssi: -50,
  readings: [{ label: "Moisture", value: "37%" }], listed: true, firstSeen: NOW, lastSeen: NOW, status: "ok", ...over,
});
const snapshot = (sensors: GatewaySensor[]): GatewaySnapshot => ({ configured: true, host: "x", alertsEnabled: true, notifyConfigured: false, now: NOW, checkedAt: NOW, reachable: true, lastReachableAt: NOW, error: null, gateway: null, valves: [], sensors });
const setup = () => {
  const db = openDb(":memory:");
  saveTentConfig(db, { enabled: true, name: "Citrus tent", tempField: "temp1f", humidityField: "humidity1" });
  return { db, tent: createTentService(db, { now: () => NOW }) };
};

describe("homekit", () => {
  it("leaves alerts out unless asked for", () => {
    const { db, tent } = setup();
    expect(homeKitItems(db, tent, snapshot([soil()]), NOW).filter((i) => i.alert !== undefined)).toEqual([]);
  });

  it("publishes the tent in Celsius with its alerts, and soil moisture as humidity", () => {
    const { db, tent } = setup();
    saveHomeKitConfig(db, { alerts: true });
    ingestReading(db, getTentConfig(db), { tempF: 68, humidity: 55.4 }, NOW);
    db.prepare("INSERT INTO tent_alerts (key, active, since) VALUES ('humidity', 1, ?)").run(NOW);
    const items = homeKitItems(db, tent, snapshot([soil({ friendlyName: "Lemon pot" })]), NOW);
    expect(items[0]).toMatchObject({ id: "tent", name: "Citrus tent", tempC: 20, humidity: 55 });
    expect(items.filter((i) => i.alert).map((i) => i.name)).toEqual(["Citrus tent Low humidity"]);
    expect(items.map((i) => i.id)).toContain("tent-alert:vpdHigh");
    expect(items.map((i) => i.id)).not.toContain("tent-alert:light");
    expect(items.find((i) => i.id.startsWith("soil:"))).toMatchObject({ name: "Lemon pot soil", humidity: 37, lowBattery: false });
  });

  it("reports no value rather than a stale one", () => {
    const { db, tent } = setup();
    ingestReading(db, getTentConfig(db), { tempF: 68, humidity: 55 }, NOW - 3600_000);
    const items = homeKitItems(db, tent, snapshot([soil({ lastSeen: NOW - 3600_000 })]), NOW);
    expect(items[0]).toMatchObject({ tempC: null, humidity: null });
    expect(items.find((i) => i.id.startsWith("soil:"))!.humidity).toBeNull();
  });

  it("keeps accessories across syncs, updates values and removes what's gone", () => {
    const bridge = new Bridge("Seedplan", uuid.generate("test"));
    syncBridge(bridge, [{ id: "tent", name: "Tent", tempC: 20, humidity: 50 }, { id: "tent-alert:temp", name: "Cold", alert: false }]);
    const [tent] = bridge.bridgedAccessories as Accessory[];
    syncBridge(bridge, [{ id: "tent", name: "Tent", tempC: 22, humidity: 50 }]);
    expect(bridge.bridgedAccessories).toEqual([tent]);
    expect(tent.getService(Service.TemperatureSensor)!.getCharacteristic(Characteristic.CurrentTemperature).value).toBe(22);
  });

  it("answers a read of an unknown value with an error, and recovers", async () => {
    const bridge = new Bridge("Seedplan", uuid.generate("test3"));
    syncBridge(bridge, [{ id: "tent", name: "Tent", tempC: null }]);
    const c = bridge.bridgedAccessories[0].getService(Service.TemperatureSensor)!.getCharacteristic(Characteristic.CurrentTemperature);
    await expect(c.handleGetRequest()).rejects.toBeDefined();
    syncBridge(bridge, [{ id: "tent", name: "Tent", tempC: 21 }]);
    await expect(c.handleGetRequest()).resolves.toBe(21);
  });

  it("offers nothing that can be written to", () => {
    const bridge = new Bridge("Seedplan", uuid.generate("test2"));
    syncBridge(bridge, [{ id: "tent", name: "Tent", tempC: 20, humidity: 50, lowBattery: true }, { id: "alert", name: "Cold", alert: true }]);
    const writable = bridge.bridgedAccessories.flatMap((a) => a.services).filter((s) => s.UUID !== Service.AccessoryInformation.UUID)
      .flatMap((s) => s.characteristics).filter((c) => c.props.perms.includes("pw" as never) && c.UUID !== Characteristic.ConfiguredName.UUID);
    expect(writable).toEqual([]);
  });

  it("cleans names and makes valid setup codes", () => {
    expect(homeKitName("Lemon (pot) — 50% soil!")).toBe("Lemon pot 50 soil");
    expect(homeKitName("—")).toBe("Sensor");
    const id = newIdentity();
    expect(id.pincode).toMatch(/^\d{3}-\d{2}-\d{3}$/);
    expect(id.username).toMatch(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
  });

  it("is off by default and rejects bad ports", async () => {
    const db = openDb(":memory:");
    const app = buildApp(db);
    expect(app.homekit.settingsView()).toMatchObject({ enabled: false, running: false, port: 51827, setupCode: null });
    expect(() => saveHomeKitConfig(db, { port: 80 })).toThrow();
    const res = await app.inject({ method: "PUT", url: "/api/settings/homekit", headers: { host: "localhost" }, payload: { port: 80 } });
    expect(res.statusCode).toBe(400);
  });
});
