import type { CurrentConditions, DailyWeather, Place } from "./openmeteo";
import type { FrostStats, MonthlySummary } from "./climate";
import type { ChillSummary } from "./chill";
import type { RefinedDay, Bias } from "./refine";
import type { BedTime, NextAction, PlanWindow, PlantOutRule, SlotBounds } from "./planner";
import type { PlantBy } from "./plantby";
import type { PlanNews } from "./news";
import type { Decision, ZoneBed, ZoneConfig } from "./irrigation";
import type { SuggestedRules, ZoneSuggestion } from "./zonesuggest";
import type { VpdStage } from "./vpd";
import type { WeekRow } from "./weekly";
import type { GatewaySnapshot } from "./gateway";
import type { Bed, BedsView, YardView } from "./beds";
import type { Garden, GardenDoc, GardenInput, GardenSummary } from "./garden";
import type { LibraryInput, LibraryItem, LibraryUpdate, ShapeClass, ShapeClassInput } from "./library";
import type { FrostAlertSettings, FrostTonight } from "./frostwatch";
import type { Harvest } from "./harvest";
import type { PestReminder } from "./pests";
import type { GardenMark, GardenTask, Planting, PlantingAction, PlantingInput } from "./plantings";
import type { Companion, CompanionInput } from "./advice";
import type { CropProfile, ProfileFields, ResolvedProfile, SeedInput, VarietyProfile } from "./schemas";

// core is compiled without DOM lib so it stays portable to React Native; declare the fetch subset we use.
type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) =>
  Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;
declare const fetch: FetchLike;

export type SeedView = SeedInput & {
  id: number;
  cropId: string | null;
  varietyId: string | null;
  profile: ResolvedProfile | null;
  needsData: boolean;
  varietyNeedsData: boolean;
  warning: string | null;
};

export type ImportPreview = {
  applied: boolean;
  added: SeedInput[];
  changed: { id: number; before: SeedInput; after: SeedInput; fields: string[] }[];
  unchanged: number;
  summary: { added: number; changed: number; unchanged: number };
};

export type LocationInfo = { name: string; zip?: string; lat: number; lon: number; timezone: string };
export type WeatherView = {
  location: LocationInfo; today: string; current: CurrentConditions; /** current.soil comes from your own probe. */ soilMeasured: boolean; forecastModels: string[];
  past: DailyWeather[]; forecast: DailyWeather[]; popMax: Record<string, number | null>; weatherCode: Record<string, number>;
  anomaly: { tmin: number; tmax: number; soil: number }; bias: Bias; refined: RefinedDay[];
};
export type ClimateView = {
  location: LocationInfo; historyYears: number; frost: { light: FrostStats; hard: FrostStats };
  monthly: (MonthlySummary & { gddEndOfMonth: number })[]; note: string;
};

export type WeeklyView = { today: string; year: number; historyYears: number; weeks: WeekRow[] };

export type ChillView = ChillSummary & { today: string };

export type PlanSeed = {
  seedId: number; plant: string; variety: string; cropId: string | null;
  windows: PlanWindow[]; next: NextAction[]; needsData: boolean; reviewed: boolean;
  /** How much of a bed's year its shortest-held planting takes; `long` when that is two slots or more. */
  bedTime?: BedTime;
};
export type PlanView = { today: string; location: LocationInfo; frost: { light: FrostStats; hard: FrostStats }; /** This year's and next year's slot changeovers. */ slots: SlotBounds[]; seeds: PlanSeed[]; news: PlanNews; /** From the garden map: plantings due, and planned dates for the calendar. */ garden: { tasks: GardenTask[]; marks: GardenMark[] }; /** Covers due on, or able to come off, in the coming month. */ pests: PestReminder[] };

export type FrostOverrideSetting = { light?: { lastSpring?: string; firstFall?: string }; hard?: { lastSpring?: string; firstFall?: string } };
export type LlmSettings = {
  provider: "anthropic" | "openai-compatible"; model: string; baseUrl?: string; keyEnv: string;
  /** A key (or a keyless local endpoint) is available. The key itself is never sent to the browser. */
  configured: boolean; source: "settings" | "config" | "default"; keySource: "settings" | "env" | null;
  /** Why the saved provider can't be used, or null. It has to be replaced or reset. */
  error: string | null;
};
export type SettingsView = {
  location: LocationInfo; locationSource: "settings" | "config";
  frost: {
    override: FrostOverrideSetting; source: "settings" | "config" | "none";
    /** Medians from weather history alone (null until history has loaded). */
    history: { light: { lastSpring: string; firstFall: string }; hard: { lastSpring: string; firstFall: string } } | null;
  };
  /** When tender plants can go out (see PlantOutRule). */
  plantOut: PlantOutRule;
  llm: LlmSettings;
  station: StationSettings;
  tent: TentSettings;
  homekit: HomeKitSettings;
  /** Saving the AI provider removed the saved key, because the provider or endpoint changed. */
  keyDropped?: boolean;
  /** Saving the tent settings removed the ntfy topic, because the server changed. */
  ntfyTopicDropped?: boolean;
};
export type HomeKitSettings = {
  enabled: boolean; port: number; alerts: boolean; running: boolean; error: string | null; paired: boolean;
  /** The code to type into the Home app; null once paired or while the bridge is off. */
  setupCode: string | null;
  /** Names of the accessories being published. */
  accessories: string[];
};
export type StationSettings = {
  enabled: boolean; port: number; soilTempChannel: number | null; soilMoistureChannel: number | null;
  paired: boolean; passkeyHint: string | null; listening: boolean; error: string | null; lastReportAt: number | null;
  /** A gateway that has contacted the receiver but isn't paired yet. */
  unpaired: { passkeyHint: string; ip: string; stationType: string; at: number } | null;
  endpoint: { addresses: string[]; port: number; path: string };
};
export type TentAlert = { key: "temp" | "humidity" | "light" | "stale" | "vpdLow" | "vpdHigh"; label: string; since: number | null; detail: string; notifiedAt: number | null };
export type TentStatus = {
  enabled: boolean; name: string;
  /** Names of the gateway sensors feeding the tent (those the gateway monitor knows). */
  sensors: string[];
  thresholds: { minTempF: number; minHumidity: number; minLightHours: number; staleMinutes: number; vpdAlerts: boolean; vpdStage: VpdStage; minVpd: number; maxVpd: number; leafOffsetF: number };
  now: { at: number; ageSec: number; stale: boolean; tempF: number | null; humidity: number | null; light: number | null; lightOn: boolean | null; /** Leaf VPD when a leaf offset is set, otherwise the same as air VPD. */ vpdKpa: number | null; airVpdKpa: number | null } | null;
  /** Lit hours in the trailing 24 h; `ready` once a full day of data exists. */
  light: { hours24: number; historyHours: number; ready: boolean } | null;
  alerts: TentAlert[];
  history: { t: number; tempF: number | null; humidity: number | null; lightOn: number | null; vpdKpa: number | null; airVpdKpa: number | null }[];
};
export type TentSettings = {
  enabled: boolean; name: string; tempField?: string; humidityField?: string; lightField?: string; lightOnAbove: number;
  minTempF: number; minHumidity: number; minLightHours: number; sustainMinutes: number; staleMinutes: number; renotifyHours: number;
  vpdAlerts: boolean; vpdStage: VpdStage; minVpd: number; maxVpd: number; leafOffsetF: number; vpdSustainMinutes: number;
  /** Secrets are write-only: only whether they're set (and the last few characters) come back. */
  notify: { provider: "ntfy" | "pushover" | null; ntfyServer: string; ntfyTopicSet: boolean; ntfyTopicHint: string | null; pushoverSet: boolean; configured: boolean };
  /** Numeric fields in the latest Ecowitt report, to pick sensors from. */
  fields: { name: string; value: number }[];
};
export type TentInput = Partial<Omit<TentSettings, "notify" | "fields">> & {
  notify?: { provider?: string | null; ntfyServer?: string; ntfyTopic?: string; pushoverUser?: string; pushoverToken?: string; clear?: boolean };
};
export type StationInput = { enabled?: boolean; port?: number; soilTempChannel?: number | null; soilMoistureChannel?: number | null };
export type StationDay = { date: string; tmin: number | null; tmax: number | null; soil: number | null; soilMin: number | null; soilMax: number | null; moisture: number | null; rainIn: number | null; complete: boolean; readings: number };
export type StationView = {
  configured: boolean; at: number | null; ageSec: number | null; stale: boolean;
  /** Names of the soil sensors in use, where the gateway monitor knows them. */
  sensors: { soilTemp: string | null; soilMoisture: string | null };
  current: {
    tempF: number | null; humidity: number | null; windMph: number | null; gustMph: number | null; windDir: number | null; pressureIn: number | null;
    rainTodayIn: number | null; rainRateIn: number | null; solarWm2: number | null; uv: number | null; soilTempF: number | null; soilMoisture: number | null; indoorTempF: number | null;
  } | null;
  days: StationDay[];
  frost: { year: number; since: string | null; days: number; light: { lastSpring: string | null; firstFall: string | null }; hard: { lastSpring: string | null; firstFall: string | null } };
  /** Mean (station − forecast model) over complete days both have; null until there are some. */
  comparison: { days: number; tmin: number | null; tmax: number | null; soil: number | null } | null;
};
export type LlmInput = { provider: string; model?: string; baseUrl?: string; apiKeyEnv?: string; apiKey?: string; clearKey?: boolean };

export type IrrigationMode = "off" | "advise" | "automatic";
export type IrrigationZoneStatus = {
  zone: ZoneConfig; moisturePct: number | null; sensorNames: string[]; dataAgeMin: number | null; decision: Decision;
  running: { runId: number; endsAt: number; source: string } | null;
  lastRun: { startedAt: number; minutes: number; source: string; status: string } | null;
  minutesToday: number;
  notes: string[];
};
export type IrrigationStatus = {
  config: { gateway: { host: string; user?: string; hasPassword: boolean } | null; mode: IrrigationMode; paused: boolean; verified: boolean; failures: number; zones: ZoneConfig[] };
  zones: IrrigationZoneStatus[];
  /** Named soil-moisture sensors by channel, to pick from. */
  soilSensors: { channel: number; name: string }[];
  log: { id: number; ts: number; zone_id: string | null; kind: string; detail: string }[];
  maxDailyMinutes: number;
};
export type IrrigationSuggestions = {
  /** Every bed on every canvas, to link zones to. */
  beds: (ZoneBed & { label: string })[];
  /** By zone id, for zones linked to a bed. */
  zones: Record<string, ZoneSuggestion>;
};
export type GatewayValve = { id: number; model: number; nickname: string | null; online: boolean; battery: number | null; signal: number | null; running: boolean | null };

export type VpdRange = "24h" | "30d";
export type VpdHistory = {
  range: VpdRange; hours: number; bucketMinutes: number; now: number; minVpd: number; maxVpd: number; leafOffsetF: number;
  /** One value per period; periods without readings are absent. */
  points: { t: number; vpd: number; airVpd: number; min: number; max: number; tempF: number; humidity: number; samples: number }[];
};

/** A request the server refused; `status` tells a conflict (409) from other failures. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** What the login screen needs; answered without a login. */
export type AuthStatus = {
  /** False only for local development. */
  required: boolean;
  /** A password has been set on the server. */
  setUp: boolean;
  signedIn: boolean;
  /** Reached over HTTPS. */
  secure: boolean;
  /** At least one passkey works at this address. */
  passkeys: boolean;
};
/** What an access token may do: read the grow tent, or add seed packets. */
export type TokenScope = "tent" | "packets";
export type AuthDetails = {
  canAddPasskey: boolean;
  sessions: { id: number; created: number; lastSeen: number; agent: string; current: boolean }[];
  passkeys: { id: string; name: string; site: string; created: number; lastUsed: number | null }[];
  tokens: { id: number; name: string; scope: TokenScope; created: number; lastUsed: number | null }[];
};

export class ApiClient {
  constructor(private baseUrl = "", private f: FetchLike = (u, i) => fetch(u, i)) {}

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.f(this.baseUrl + path, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      let msg = `${method} ${path} failed (${res.status})`;
      try { const j = (await res.json()) as { error?: string; message?: string }; msg = j.error ?? j.message ?? msg; } catch { /* keep default */ }
      throw new ApiError(msg, res.status);
    }
    return (await res.json()) as T;
  }

  authStatus = () => this.req<AuthStatus>("GET", "/api/auth/status");
  login = (password: string) => this.req<{ ok: true }>("POST", "/api/auth/login", { password });
  logout = () => this.req<{ ok: true }>("POST", "/api/auth/logout");
  logoutAll = () => this.req<{ ok: true }>("POST", "/api/auth/logout-all");
  auth = () => this.req<AuthDetails>("GET", "/api/auth");
  changePassword = (password: string) => this.req<AuthDetails>("PUT", "/api/auth/password", { password });
  endSession = (id: number) => this.req<AuthDetails>("DELETE", `/api/auth/sessions/${id}`);
  createToken = (name: string, scope: TokenScope) => this.req<{ token: string; details: AuthDetails }>("POST", "/api/auth/tokens", { name, scope });
  deleteToken = (id: number) => this.req<AuthDetails>("DELETE", `/api/auth/tokens/${id}`);
  /** Passkey options and answers are WebAuthn JSON, passed between the browser and the server as they are. */
  passkeyLoginOptions = () => this.req<unknown>("POST", "/api/auth/passkeys/login-options");
  passkeyLogin = (answer: unknown) => this.req<{ ok: true }>("POST", "/api/auth/passkeys/login", { answer });
  passkeyAddOptions = () => this.req<unknown>("POST", "/api/auth/passkeys/add-options");
  passkeyAdd = (name: string, answer: unknown) => this.req<AuthDetails>("POST", "/api/auth/passkeys/add", { name, answer });
  deletePasskey = (id: string) => this.req<AuthDetails>("DELETE", `/api/auth/passkeys/${encodeURIComponent(id)}`);

  settings = () => this.req<SettingsView>("GET", "/api/settings");
  saveFrost = (o: FrostOverrideSetting) => this.req<SettingsView>("PUT", "/api/settings/frost", o);
  savePlantOut = (o: Partial<PlantOutRule>) => this.req<SettingsView>("PUT", "/api/settings/plant-out", o);
  saveLocation = (l: LocationInfo) => this.req<SettingsView>("PUT", "/api/settings/location", l);
  resetLocation = () => this.req<SettingsView>("DELETE", "/api/settings/location");
  searchPlaces = (q: string) => this.req<Place[]>("GET", `/api/location/search?q=${encodeURIComponent(q)}`);
  resetFrost = () => this.req<SettingsView>("DELETE", "/api/settings/frost");
  saveLlm = (i: LlmInput) => this.req<SettingsView>("PUT", "/api/settings/llm", i);
  resetLlm = () => this.req<SettingsView>("DELETE", "/api/settings/llm");
  testLlm = () => this.req<{ ok: boolean; reply?: string; error?: string }>("POST", "/api/settings/llm/test");
  tentVpd = (range: VpdRange = "30d") => this.req<VpdHistory>("GET", `/api/tent/vpd?range=${range}`);
  tent = () => this.req<TentStatus>("GET", "/api/tent");
  saveTent = (i: TentInput) => this.req<SettingsView>("PUT", "/api/settings/tent", i);
  testTent = () => this.req<{ ok: boolean; error?: string }>("POST", "/api/settings/tent/test");
  irrigation = () => this.req<IrrigationStatus>("GET", "/api/irrigation");
  irrigationGateway = (g: { host: string; user?: string; password?: string; clearPassword?: boolean }) => this.req<IrrigationStatus>("PUT", "/api/irrigation/gateway", g);
  irrigationSuggestions = () => this.req<IrrigationSuggestions>("GET", "/api/irrigation/suggestions");
  /** Applies a suggestion; refused if it's no longer what was shown. */
  irrigationApply = (id: string, seen: SuggestedRules) => this.req<IrrigationStatus>("POST", `/api/irrigation/zones/${id}/apply-suggestion`, seen);
  irrigationDiscover = () => this.req<GatewayValve[]>("GET", "/api/irrigation/discover");
  irrigationSaveZone = (id: string, z: Omit<ZoneConfig, "id">) => this.req<IrrigationStatus>("PUT", `/api/irrigation/zones/${id}`, z);
  irrigationDeleteZone = (id: string) => this.req<IrrigationStatus>("DELETE", `/api/irrigation/zones/${id}`);
  irrigationMode = (mode: IrrigationMode) => this.req<IrrigationStatus>("PUT", "/api/irrigation/mode", { mode });
  irrigationPaused = (paused: boolean) => this.req<IrrigationStatus>("PUT", "/api/irrigation/paused", { paused });
  irrigationVerify = (b: { confirm?: boolean; revoke?: boolean }) => this.req<IrrigationStatus>("POST", "/api/irrigation/verify", b);
  irrigationWater = (id: string, minutes: number) => this.req<{ minutes: number; status: IrrigationStatus }>("POST", `/api/irrigation/zones/${id}/water`, { minutes, confirm: true });
  irrigationStop = (id: string) => this.req<IrrigationStatus>("POST", `/api/irrigation/zones/${id}/stop`);
  gateway = () => this.req<GatewaySnapshot>("GET", "/api/gateway");
  saveGateway = (g: { host?: string; alerts?: boolean }) => this.req<GatewaySnapshot>("PUT", "/api/settings/gateway", g);
  renameGatewaySensor = (key: string, name: string) => this.req<GatewaySnapshot>("PUT", `/api/gateway/sensors/${encodeURIComponent(key)}`, { name });
  forgetGatewaySensor = (key: string) => this.req<GatewaySnapshot>("DELETE", `/api/gateway/sensors/${encodeURIComponent(key)}`);
  frostTonight = () => this.req<FrostTonight>("GET", "/api/frost");
  markPest = (r: PestReminder, done: boolean) => this.req<{ ok: true }>("POST", "/api/pests/marks", { action: r.action, pest: r.pest, gen: r.gen, year: r.year, plantingIds: r.plants.map((p) => p.plantingId), done });
  frostAlerts = () => this.req<FrostAlertSettings>("GET", "/api/frost/alerts");
  saveFrostAlerts = (alerts: boolean) => this.req<FrostAlertSettings>("PUT", "/api/frost/alerts", { alerts });
  yard = () => this.req<YardView>("GET", "/api/yard");
  beds = () => this.req<BedsView>("GET", "/api/beds");
  addBed = (b: { name: string }) => this.req<BedsView>("POST", "/api/beds", b);
  saveBed = (id: string, b: Partial<Omit<Bed, "id">>) => this.req<BedsView>("PUT", `/api/beds/${encodeURIComponent(id)}`, b);
  deleteBed = (id: string) => this.req<BedsView>("DELETE", `/api/beds/${encodeURIComponent(id)}`);
  gardens = () => this.req<GardenSummary[]>("GET", "/api/gardens");
  garden = (id: number) => this.req<Garden>("GET", `/api/gardens/${id}`);
  addGarden = (g: GardenInput) => this.req<Garden>("POST", "/api/gardens", g);
  /** A copy of the canvas and its drawing, beds included, without plantings or sensor-bed links. */
  duplicateGarden = (id: number, name: string) => this.req<Garden>("POST", `/api/gardens/${id}/duplicate`, { name });
  saveGarden = (id: number, g: GardenDoc & { revision: number }) => this.req<Garden>("PUT", `/api/gardens/${id}`, g);
  deleteGarden = (id: number) => this.req<GardenSummary[]>("DELETE", `/api/gardens/${id}`);
  /** Shapes saved to the library (not the built-in ones). */
  library = () => this.req<LibraryItem[]>("GET", "/api/library");
  addToLibrary = (item: LibraryInput) => this.req<LibraryItem[]>("POST", "/api/library", item);
  saveLibraryItem = (id: string, item: LibraryUpdate) => this.req<LibraryItem[]>("PUT", `/api/library/${encodeURIComponent(id)}`, item);
  shapeClasses = () => this.req<ShapeClass[]>("GET", "/api/shape-classes");
  addShapeClass = (c: ShapeClassInput) => this.req<ShapeClass[]>("POST", "/api/shape-classes", c);
  saveShapeClass = (id: string, c: ShapeClassInput) => this.req<ShapeClass[]>("PUT", `/api/shape-classes/${encodeURIComponent(id)}`, c);
  deleteShapeClass = (id: string) => this.req<ShapeClass[]>("DELETE", `/api/shape-classes/${encodeURIComponent(id)}`);
  deleteFromLibrary = (id: string) => this.req<LibraryItem[]>("DELETE", `/api/library/${encodeURIComponent(id)}`);
  plantings = (gardenId: number) => this.req<Planting[]>("GET", `/api/gardens/${gardenId}/plantings`);
  addPlanting = (gardenId: number, p: PlantingInput) => this.req<Planting>("POST", `/api/gardens/${gardenId}/plantings`, p);
  savePlanting = (id: number, p: PlantingInput) => this.req<Planting>("PUT", `/api/plantings/${id}`, p);
  deletePlanting = (id: number) => this.req<{ ok: true }>("DELETE", `/api/plantings/${id}`);
  addHarvest = (id: number, h: Harvest) => this.req<Planting>("POST", `/api/plantings/${id}/harvests`, h);
  removeHarvest = (id: number, h: Harvest) => this.req<Planting>("POST", `/api/plantings/${id}/harvests/remove`, h);
  advancePlanting = (id: number, step: { action: PlantingAction; date: string; seeds?: number }) => this.req<Planting>("POST", `/api/plantings/${id}/advance`, step);
  companions = () => this.req<Companion[]>("GET", "/api/companions");
  addCompanion = (c: CompanionInput) => this.req<Companion>("POST", "/api/companions", c);
  saveCompanion = (id: number, c: CompanionInput) => this.req<Companion>("PUT", `/api/companions/${id}`, c);
  reviewCompanion = (id: number) => this.req<Companion>("POST", `/api/companions/${id}/review`);
  deleteCompanion = (id: number) => this.req<{ ok: true }>("DELETE", `/api/companions/${id}`);
  /** Asks the AI provider about pairs among the plants placed on the map. */
  suggestCompanions = () => this.req<{ added: number; message: string }>("POST", "/api/companions/suggest");
  /** Planting windows for a profile, used to date plantings on the map. */
  windows = (p: ProfileFields) => this.req<{ today: string; windows: PlanWindow[] }>("POST", "/api/windows", p);
  station = () => this.req<StationView>("GET", "/api/station");
  saveStation = (i: StationInput) => this.req<SettingsView>("PUT", "/api/settings/station", i);
  pairStation = (passkey?: string) => this.req<SettingsView>("POST", "/api/settings/station/pair", passkey ? { passkey } : {});
  saveHomeKit = (h: { enabled?: boolean; port?: number; alerts?: boolean }) => this.req<SettingsView>("PUT", "/api/settings/homekit", h);
  resetHomeKit = () => this.req<SettingsView>("POST", "/api/settings/homekit/reset");
  unpairStation = () => this.req<SettingsView>("DELETE", "/api/settings/station/pair");
  location = () => this.req<LocationInfo>("GET", "/api/location");
  weather = () => this.req<WeatherView>("GET", "/api/weather");
  climate = () => this.req<ClimateView>("GET", "/api/climate");
  weekly = () => this.req<WeeklyView>("GET", "/api/weekly");
  chill = () => this.req<ChillView>("GET", "/api/chill");
  plan = () => this.req<PlanView>("GET", "/api/plan");
  /** Plant-by dates for a profile as currently edited (it needn't be saved). */
  plantBy = (p: ProfileFields) => this.req<PlantBy[]>("POST", "/api/plantby", p);
  /** Plant-by dates for many profiles, keyed as sent; a profile that can't be worked out gets an error instead. */
  plantByMany = (ps: Record<string, ProfileFields>) => this.req<Record<string, PlantBy[] | { error: string }>>("POST", "/api/plantby/batch", ps);
  refined = (days = 365) => this.req<RefinedDay[]>("GET", `/api/refined?days=${days}`);

  seeds = () => this.req<SeedView[]>("GET", "/api/seeds");
  addSeed = (s: Partial<SeedInput> & { plant: string }) => this.req<{ id: number }>("POST", "/api/seeds", s);
  updateSeed = (id: number, s: SeedInput) => this.req<{ ok: true }>("PUT", `/api/seeds/${id}`, s);
  deleteSeed = (id: number) => this.req<{ ok: true }>("DELETE", `/api/seeds/${id}`);
  importCsv = (csv: string, apply: boolean) => this.req<ImportPreview>("POST", "/api/seeds/import", { csv, apply });
  exportCsvUrl = () => this.baseUrl + "/api/seeds/export.csv";

  crops = () => this.req<CropProfile[]>("GET", "/api/crops");
  varieties = () => this.req<VarietyProfile[]>("GET", "/api/varieties");
  saveCrop = (c: CropProfile) => this.req<CropProfile>("PUT", `/api/crops/${c.id}`, c);
  saveVariety = (v: VarietyProfile) => this.req<VarietyProfile>("PUT", `/api/varieties/${v.id}`, v);
  reviewCrop = (id: string) => this.req<{ ok: true }>("POST", `/api/crops/${id}/review`);
  reviewVariety = (id: string) => this.req<{ ok: true }>("POST", `/api/varieties/${id}/review`);
  resetCurated = () => this.req<{ ok: true }>("POST", "/api/curated/reset");
  fillHarvest = () => this.req<{ filled: { id: string; harvestDays: { min: number; max: number } }[]; failed: { id: string; error: string }[]; message?: string }>("POST", "/api/harvest/fill");
  fillWater = () => this.req<{ filled: { id: string }[]; failed: { id: string; error: string }[]; message?: string }>("POST", "/api/water/fill");
  enrich = (seedId: number) => this.req<{ crop: CropProfile; variety?: VarietyProfile }>("POST", "/api/enrich", { seedId });
}
