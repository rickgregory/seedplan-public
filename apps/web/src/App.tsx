import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { HomePage } from "./components/HomePage";
import { discardUnsaved, hasUnsaved, useTent } from "./hooks";

// Every page but Home loads when first opened, so the first screen arrives sooner.
const SeedsPage = lazy(() => import("./components/SeedsPage").then((m) => ({ default: m.SeedsPage })));
const TentPage = lazy(() => import("./components/TentPage").then((m) => ({ default: m.TentPage })));
const IrrigationPage = lazy(() => import("./components/IrrigationPage").then((m) => ({ default: m.IrrigationPage })));
const SettingsPage = lazy(() => import("./components/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const PlannerPage = lazy(() => import("./components/PlannerPage").then((m) => ({ default: m.PlannerPage })));
const WeatherPage = lazy(() => import("./components/WeatherPage").then((m) => ({ default: m.WeatherPage })));
const CropsPage = lazy(() => import("./components/CropsPage").then((m) => ({ default: m.CropsPage })));
const GardenPage = lazy(() => import("./components/garden/GardenPage").then((m) => ({ default: m.GardenPage })));

const TABS = [
  ["home", "Home"], ["planner", "Planting plan"], ["garden", "Garden map"], ["weather", "Weather & climate"], ["tent", "Grow tent"], ["irrigation", "Irrigation"],
  ["seeds", "Seed inventory"], ["crops", "Plant profiles"], ["settings", "Settings"],
] as const;
type Tab = (typeof TABS)[number][0];
/** Each tab has its own address (#tent, #crops/kale), so refresh, Back and bookmarks work without server routing. */
function readRoute(): { tab: Tab; arg: string | null } {
  const [id, arg] = window.location.hash.slice(1).split("/");
  const tab = TABS.find(([t]) => t === id)?.[0] ?? "home";
  return { tab, arg: arg ? decodeURIComponent(arg) : null };
}
function useRoute() {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    let here = window.location.href;
    const moved = () => {
      if (hasUnsaved() && !confirm("Leave without saving your changes?")) { window.history.pushState(null, "", here); return; }
      discardUnsaved();
      here = window.location.href;
      setRoute(readRoute());
      window.scrollTo(0, 0);
    };
    /** Selections within a tab rewrite the address without adding history. */
    const rewrote = () => { here = window.location.href; };
    const leaving = (e: BeforeUnloadEvent) => { if (hasUnsaved()) e.preventDefault(); };
    window.addEventListener("hashchange", moved);
    window.addEventListener("seedplan:address", rewrote);
    window.addEventListener("beforeunload", leaving);
    return () => { window.removeEventListener("hashchange", moved); window.removeEventListener("seedplan:address", rewrote); window.removeEventListener("beforeunload", leaving); };
  }, []);
  return route;
}
const visit = (hash: string) => { window.location.hash = hash; };

/** The gateway monitor is its own page next to the app; it only exists in the deployed (sub-path) build. */
const MONITOR_URL = import.meta.env.BASE_URL === "/" ? null : `${import.meta.env.BASE_URL}monitor/`;

/** Where the tab row scrolls sideways (tablet widths): keeps the open tab in view and marks the edges with more past them. */
function useTabRow(tab: Tab) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = ref.current!;
    const mark = () => {
      nav.toggleAttribute("data-more-before", nav.scrollLeft > 1);
      nav.toggleAttribute("data-more-after", nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1);
    };
    const reveal = () => {
      const on = nav.querySelector(".on");
      if (on && nav.scrollWidth > nav.clientWidth) {
        const row = nav.getBoundingClientRect(), at = on.getBoundingClientRect(), edge = 40;
        if (at.left < row.left + edge) nav.scrollLeft += at.left - row.left - edge;
        else if (at.right > row.right - edge) nav.scrollLeft += at.right - row.right + edge;
      }
      mark();
    };
    const resized = new ResizeObserver(reveal);
    resized.observe(nav);
    nav.addEventListener("scroll", mark);
    reveal();
    return () => { resized.disconnect(); nav.removeEventListener("scroll", mark); };
  }, [tab]);
  return ref;
}

export function App() {
  const { tab, arg } = useRoute();
  const title = TABS.find(([id]) => id === tab)![1];
  useEffect(() => { document.title = `${title} · Seedplan`; }, [title]);
  /** Phones only: the menu is collapsed behind a button (CSS keeps it always visible on wider screens). */
  const [menu, setMenu] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const tabRow = useTabRow(tab);
  /** Focus goes back to the menu button first, so it isn't lost when the menu it was in is hidden. */
  const closeMenu = () => { toggle.current?.focus(); setMenu(false); };
  useEffect(() => {
    if (!menu) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") closeMenu(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [menu]);
  const tent = useTent(60_000);
  const alerts = tent.data?.alerts ?? [];
  const openCrop = (id: string) => visit(`crops/${encodeURIComponent(id)}`);
  const go = (t: Tab) => { if (menu) closeMenu(); if (t !== tab) visit(t); else window.scrollTo(0, 0); };
  const badge = alerts.length > 0 && <span className="chip bad" style={{ marginLeft: 8 }}>{alerts.length}</span>;
  return (
    <>
      <header>
        <h1>🌱 Seedplan</h1>
        <button ref={toggle} className="menu-toggle" aria-expanded={menu} aria-controls="main-menu" onClick={() => setMenu(!menu)}>
          <span aria-hidden="true">{menu ? "✕" : "☰"}</span> {title}{!menu && badge}
        </button>
        <nav ref={tabRow} id="main-menu" className={menu ? "open" : ""}>
          {TABS.map(([id, label]) => (
            <button key={id} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => go(id)}>{label}{id === "tent" && badge}</button>
          ))}
          {MONITOR_URL && <a href={MONITOR_URL}>Monitors</a>}
        </nav>
      </header>
      {alerts.length > 0 && tab !== "tent" && (
        <div role="alert">
          <button type="button" className="alertbar" onClick={() => go("tent")}>
            ⚠ {tent.data?.name ?? "Grow tent"}: {alerts.map((a) => a.label).join(", ")} <span>— {alerts[0].detail}</span>
          </button>
        </div>
      )}
      <main><Suspense fallback={<p className="mute">Loading…</p>}>{tab === "home" ? <HomePage openCrop={openCrop} /> : tab === "tent" ? <TentPage /> : tab === "irrigation" ? <IrrigationPage /> : tab === "settings" ? <SettingsPage /> : tab === "planner" ? <PlannerPage openCrop={openCrop} /> : tab === "weather" ? <WeatherPage /> : tab === "garden" ? <GardenPage arg={arg} /> : tab === "seeds" ? <SeedsPage openCrop={openCrop} /> : <CropsPage focus={arg} />}</Suspense></main>
    </>
  );
}
