// Data hooks hold all fetching/state logic; components only render. Portable to React Native as-is.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, blankFields, mergeDraft, resolveProfile, sameValue, suggestDate, suggestEnd, suggestStart } from "@seedplan/core";
import type { Box, Companion, PlanWindow, PlantMethod, Planting, PlantingInput, PlantingStatus } from "@seedplan/core";
import type { FrostTonight, IrrigationSuggestions, BedsView, GardenDoc, LibraryItem, ShapeClass, GardenSummary, PlantBy, ProfileFields, VpdRange, VpdHistory, IrrigationStatus, TentStatus, YardView, StationView, SettingsView, ClimateView, ChillView, PlanView, CropProfile, SeedView, VarietyProfile, WeatherView, WeeklyView } from "@seedplan/core";
import { api } from "./api";

/** The last answer for the slower, larger views, so going back to a tab shows it at once while it is fetched again. */
const kept = new Map<string, { data: unknown; at: number }>();

function useLoad<T>(fn: () => Promise<T>, initial: T, keep?: string) {
  const [last] = useState(() => (keep ? (kept.get(keep) as { data: T; at: number } | undefined) : undefined));
  const [data, setData] = useState<T>(last ? last.data : initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!last);
  /** When the data on screen was fetched; it stays up if a later refresh fails. */
  const [loadedAt, setLoadedAt] = useState<number | null>(last?.at ?? null);
  const reload = useCallback(async () => {
    try {
      const next = await fn(), at = Date.now();
      if (keep) kept.set(keep, { data: next, at });
      setData(next); setLoadedAt(at); setError(null); return true;
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
    finally { setLoading(false); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void reload();
    const again = () => void reload(); // whatever failed while signed out
    window.addEventListener("seedplan:signedin", again);
    return () => window.removeEventListener("seedplan:signedin", again);
  }, [reload]);
  return { data, error, loading, loadedAt, reload };
}

/** Forms holding edits that haven't been saved, so leaving them can ask first. */
const unsaved = new Set<symbol>();
export const hasUnsaved = () => unsaved.size > 0;
export const discardUnsaved = () => unsaved.clear();
export function useUnsaved(dirty: boolean) {
  const [id] = useState(() => Symbol());
  useEffect(() => { if (dirty) unsaved.add(id); else unsaved.delete(id); return () => { unsaved.delete(id); }; }, [dirty, id]);
}

/**
 * An editable copy of a stored value. A refresh keeps whatever the user has changed; `adopt` (after a save or reset)
 * takes the stored value as it now is.
 */
export function useDraft<T>(stored: T) {
  const [draft, setDraft] = useState(stored);
  const base = useRef(stored);
  const [adopted, setAdopted] = useState(0);
  useEffect(() => {
    const before = base.current;
    if (sameValue(before, stored)) return;
    base.current = stored;
    setDraft((d) => mergeDraft(d, before, stored));
  }, [stored]);
  useEffect(() => { if (adopted) { base.current = stored; setDraft(stored); } }, [adopted]); // eslint-disable-line react-hooks/exhaustive-deps
  const adopt = useCallback(() => setAdopted((n) => n + 1), []);
  const dirty = !sameValue(draft, stored);
  useUnsaved(dirty);
  return { draft, setDraft, adopt, dirty };
}

export const useSeeds = () => useLoad<SeedView[]>(() => api.seeds(), [], "seeds");
export const useCrops = () => useLoad<CropProfile[]>(() => api.crops(), []);
export const useVarieties = () => useLoad<VarietyProfile[]>(() => api.varieties(), []);
export const useWeather = () => useLoad<WeatherView | null>(() => api.weather(), null, "weather");
export const useClimate = () => useLoad<ClimateView | null>(() => api.climate(), null, "climate");
export const useWeekly = () => useLoad<WeeklyView | null>(() => api.weekly(), null, "weekly");
export const useChill = () => useLoad<ChillView | null>(() => api.chill(), null, "chill");
export const usePlan = () => useLoad<PlanView | null>(() => api.plan(), null, "plan");
/** Plant-by dates for the profile being edited; waits for typing to pause. */
export function usePlantBy(p: ProfileFields) {
  const [r, set] = useState<{ dates: PlantBy[] | null; error: string | null }>({ dates: null, error: null });
  const key = JSON.stringify(p);
  useEffect(() => {
    if (blankFields(p).length) { set({ dates: null, error: "Fill in the blank fields to see dates" }); return; }
    let live = true;
    const t = setTimeout(() => api.plantBy(p).then(
      (dates) => live && set({ dates, error: null }),
      (e) => live && set({ dates: null, error: e instanceof Error ? e.message : String(e) })), 300);
    return () => { live = false; clearTimeout(t); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}
export const useSettings = () => useLoad<SettingsView | null>(() => api.settings(), null);
export const useStation = () => useLoad<StationView | null>(() => api.station(), null);
/** Grow-tent status, refreshed every `everyMs` (alerts should show up without reloading the page). */
export function useTent(everyMs = 30_000) {
  const r = useLoad<TentStatus | null>(() => api.tent(), null);
  useEffect(() => { const t = setInterval(() => void r.reload(), everyMs); return () => clearInterval(t); }, [r.reload, everyMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

export function useIrrigation(everyMs = 15_000) {
  const r = useLoad<IrrigationStatus | null>(() => api.irrigation(), null);
  useEffect(() => { const t = setInterval(() => void r.reload(), everyMs); return () => clearInterval(t); }, [r.reload, everyMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

/** Rules suggested from the garden map; asked for again whenever the zones change. */
export function useZoneSuggestions(zones: unknown) {
  const r = useLoad<IrrigationSuggestions | null>(() => api.irrigationSuggestions(), null);
  const key = JSON.stringify(zones ?? null);
  useEffect(() => { void r.reload(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

export function useTentVpd(range: VpdRange, everyMs = 5 * 60_000) {
  const r = useLoad<VpdHistory | null>(() => api.tentVpd(range), null);
  useEffect(() => { const t = setInterval(() => void r.reload(), everyMs); return () => clearInterval(t); }, [r.reload, everyMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

/** The frost check for tonight, looked at again every 15 minutes. */
export function useFrostTonight() {
  const r = useLoad<FrostTonight | null>(() => api.frostTonight(), null);
  useEffect(() => { const t = setInterval(() => void r.reload(), 15 * 60_000); return () => clearInterval(t); }, [r.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}
export function useYard(everyMs = 60_000) {
  const r = useLoad<YardView | null>(() => api.yard(), null);
  useEffect(() => { const t = setInterval(() => void r.reload(), everyMs); return () => clearInterval(t); }, [r.reload, everyMs]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}

// ---- Garden map ----

export const useGardens = () => useLoad<GardenSummary[] | null>(() => api.gardens(), null);
export const useShapeClasses = () => useLoad<ShapeClass[] | null>(() => api.shapeClasses(), null);
export const useLibrary = () => useLoad<LibraryItem[] | null>(() => api.library(), null);
export const useBeds = () => useLoad<BedsView | null>(() => api.beds(), null);

export const useCompanions = () => useLoad<Companion[]>(() => api.companions(), []);
export const usePlantings = (gardenId: number) => useLoad<Planting[] | null>(() => api.plantings(gardenId), null);

/** Every planting window for a profile; `windows` is null while it's being fetched. Without a profile there are none. */
export function useWindows(profile: ProfileFields | null) {
  const key = profile ? JSON.stringify(profile) : "";
  const [r, set] = useState<{ key: string; windows: PlanWindow[] | null; error: string | null }>({ key: "", windows: [], error: null });
  useEffect(() => {
    if (!profile) { set({ key, windows: [], error: null }); return; }
    let live = true;
    set({ key, windows: null, error: null });
    api.windows(profile).then(
      (v) => live && set({ key, windows: v.windows, error: null }),
      (e) => live && set({ key, windows: [], error: e instanceof Error ? e.message : String(e) }));
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return r.key === key ? r : { key, windows: null, error: null };
}

/** The planting being added or changed. `undefined` (or null) means "still following the suggestion". */
export type PlantingDraft = {
  id: number | null; shapeId: string; seedId: number | null; cropId: string | null; name: string; patch: Box;
  method: PlantMethod | null; spacing: string | null; date: string | null; startDate: string | null; endDate: string | null; stays: boolean;
  status: PlantingStatus; startedOn: string | null; plantedOn: string | null; removedOn: string | null; notes: string;
};
export const newPlanting = (shapeId: string, patch: Box): PlantingDraft => ({ id: null, shapeId, seedId: null, cropId: null, name: "", patch, method: null, spacing: null, date: null, startDate: null, endDate: null, stays: false, status: "planned", startedOn: null, plantedOn: null, removedOn: null, notes: "" });
export const editPlanting = (p: Planting): PlantingDraft => ({
  id: p.id, shapeId: p.shapeId, seedId: p.seedId, cropId: p.cropId, name: p.name, patch: p.patch, method: p.method, spacing: p.spacingIn === null ? "" : String(p.spacingIn),
  date: p.date, startDate: p.startDate, endDate: p.endDate, stays: p.endDate === null, status: p.status, startedOn: p.startedOn, plantedOn: p.plantedOn, removedOn: p.removedOn, notes: p.notes,
});

/** The draft with its suggestions filled in: what would be saved, and what the form and the map show. */
export function usePlantingDraft(seeds: SeedView[], crops: CropProfile[], today: string) {
  const [state, set] = useState<{ draft: PlantingDraft; initial: PlantingDraft } | null>(null);
  const d = state?.draft ?? null;
  const seed = d?.seedId != null ? seeds.find((s) => s.id === d.seedId) ?? null : null;
  const crop = d && !seed && d.cropId ? crops.find((c) => c.id === d.cropId) ?? null : null;
  const profile = seed?.profile ?? (crop ? resolveProfile(crop) : null);
  const w = useWindows(profile);
  const dirty = !!state && !sameValue(state.draft, state.initial);
  useUnsaved(dirty);
  let value: PlantingInput | null = null, end: { date: string; how: string } | null = null;
  if (d) {
    const windows = w.windows ?? [];
    const method: PlantMethod = d.method ?? (!profile || !d.seedId ? "transplant" : profile.directSow ? "direct" : "indoors");
    const date = d.date ?? suggestDate(profile, windows, method, today);
    end = suggestEnd(profile, windows, method, date || today);
    const spacing = d.spacing === null ? profile?.spacingIn ?? null : Number(d.spacing) > 0 ? Number(d.spacing) : null;
    value = {
      shapeId: d.shapeId, seedId: d.seedId, cropId: seed?.cropId ?? d.cropId, name: d.name, patch: d.patch, method, spacingIn: spacing,
      date, startDate: method === "indoors" ? d.startDate ?? suggestStart(profile, date || today, today) : null,
      endDate: d.stays ? null : d.endDate ?? (date ? end?.date ?? null : null),
      status: d.status, startedOn: d.startedOn, plantedOn: d.plantedOn, removedOn: d.removedOn, notes: d.notes,
    };
  }
  return {
    draft: d, value, seed, profile, windows: w.windows, windowsError: w.error, suggestedEnd: end, dirty,
    open: useCallback((draft: PlantingDraft) => set({ draft, initial: draft }), []),
    update: useCallback((patch: Partial<PlantingDraft>) => set((s) => s && { ...s, draft: { ...s.draft, ...patch } }), []),
    close: useCallback(() => set(null), []),
  };
}
export type PlantingForm = ReturnType<typeof usePlantingDraft>;

export function useMediaQuery(query: string) {
  const [on, set] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query), changed = () => set(m.matches);
    changed();
    m.addEventListener("change", changed);
    return () => m.removeEventListener("change", changed);
  }, [query]);
  return on;
}

export type SaveState = "saved" | "saving" | "failed" | "conflict";
const SAVE_AFTER_MS = 700, UNDO_DEPTH = 100;
/** Saves still on their way when their canvas was closed, so reopening it waits for them. */
const closingSaves = new Map<number, Promise<unknown>>();
type History = { past: GardenDoc[]; doc: GardenDoc; future: GardenDoc[] };

/** One canvas being edited: undo and redo, and saving by itself shortly after each change. */
export function useGardenDoc(id: number) {
  const [history, setHistory] = useState<History | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [save, setSave] = useState<{ state: SaveState; error?: string }>({ state: "saved" });
  const [generation, setGeneration] = useState(0);
  const s = useRef({ latest: null as GardenDoc | null, saved: null as GardenDoc | null, revision: 0, sending: null as Promise<void> | null, stopped: false });

  useEffect(() => {
    let live = true;
    void (async () => {
      await closingSaves.get(id);
      try {
        const g = await api.garden(id);
        if (!live) return;
        const doc: GardenDoc = { name: g.name, widthIn: g.widthIn, heightIn: g.heightIn, nodes: g.nodes };
        Object.assign(s.current, { latest: doc, saved: doc, revision: g.revision, stopped: false });
        setHistory({ past: [], doc, future: [] }); setSave({ state: "saved" }); setLoadError(null);
      } catch (e) { if (live) setLoadError(e instanceof Error ? e.message : String(e)); }
    })();
    return () => { live = false; };
  }, [id, generation]);

  /** Send what's newest until nothing is left to send. Only one save is in flight, so revisions stay in step. */
  const flush = useCallback((): Promise<void> => {
    const c = s.current;
    if (c.sending) return c.sending;
    if (c.stopped || !c.latest || c.latest === c.saved) return Promise.resolve();
    const run = async () => {
      setSave({ state: "saving" });
      try {
        while (!c.stopped && c.latest && c.latest !== c.saved) {
          const doc = c.latest;
          c.revision = (await api.saveGarden(id, { ...doc, revision: c.revision })).revision;
          c.saved = doc;
        }
        setSave({ state: "saved" });
      } catch (e) {
        const conflict = e instanceof ApiError && e.status === 409;
        if (conflict) c.stopped = true;
        setSave({ state: conflict ? "conflict" : "failed", error: e instanceof Error ? e.message : String(e) });
      }
    };
    c.sending = run().finally(() => { c.sending = null; });
    return c.sending;
  }, [id]);

  const doc = history?.doc ?? null;
  useEffect(() => {
    if (!doc) return;
    s.current.latest = doc;
    if (doc === s.current.saved) return;
    const t = setTimeout(() => void flush(), SAVE_AFTER_MS);
    return () => clearTimeout(t);
  }, [doc, flush]);
  // Leaving the canvas saves straight away; closing the browser tab with a change still unsent asks first.
  useEffect(() => {
    const c = s.current;
    const leaving = (e: BeforeUnloadEvent) => { if (c.latest !== c.saved) { void flush(); e.preventDefault(); } };
    window.addEventListener("beforeunload", leaving);
    return () => {
      window.removeEventListener("beforeunload", leaving);
      closingSaves.set(id, (c.sending ?? Promise.resolve()).then(flush));
    };
  }, [id, flush]);
  // Only a save that can't get through is worth interrupting navigation for.
  useUnsaved(save.state === "failed" || save.state === "conflict");

  const change = useCallback((fn: (d: GardenDoc) => GardenDoc) => setHistory((h) => {
    if (!h) return h;
    const next = fn(h.doc);
    return sameValue(next, h.doc) ? h : { past: [...h.past.slice(1 - UNDO_DEPTH), h.doc], doc: next, future: [] };
  }), []);
  const undo = useCallback(() => setHistory((h) => (h?.past.length ? { past: h.past.slice(0, -1), doc: h.past[h.past.length - 1], future: [h.doc, ...h.future] } : h)), []);
  const redo = useCallback(() => setHistory((h) => (h?.future.length ? { past: [...h.past, h.doc], doc: h.future[0], future: h.future.slice(1) } : h)), []);
  /** Drop what's here and take the stored canvas (after a conflict). */
  const reload = useCallback(() => { s.current.latest = s.current.saved; setHistory(null); setGeneration((n) => n + 1); }, []);
  /** Stop saving, e.g. because the canvas is being deleted. */
  const stop = useCallback(async () => { s.current.stopped = true; await s.current.sending; s.current.latest = s.current.saved; }, []);

  return { doc, loadError, save, change, undo, redo, canUndo: !!history?.past.length, canRedo: !!history?.future.length, retry: flush, reload, stop };
}
