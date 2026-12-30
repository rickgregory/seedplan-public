# Development notes

How the code is organized, for anyone changing it. To install and use Seedplan, start with the [README](../README.md).

## Layout
- `packages/core` – platform-agnostic TypeScript: schemas, CSV, Open-Meteo parsing, climate and forecast refinement, the planner, and a typed `ApiClient`. It has **no Node or DOM APIs**, so a future React Native app can reuse it unchanged.
- `apps/server` – Fastify + built-in `node:sqlite`. Persistence, caching of weather responses, Enrich (LLM), settings. Curated plant data lives in `apps/server/data/`: `crops.json`, `varieties.json`, `water.json` (watering needs for other common crops) and `hardiness.json` (winter hardiness); the database file `apps/server/data/seedplan.db` is created on first run and seeded from `seed-inventory.csv`, a sample inventory. Replace that file before the first run, or delete the sample seeds in the app.
- `apps/monitor` – the small view-only gateway monitor page (see [Gateway monitor](../README.md#gateway-monitor)).
- `apps/tent-mac` – the Mac app that shows the grow tent in the menu bar (see [Grow tent in the Mac menu bar](../README.md#grow-tent-in-the-mac-menu-bar)). Swift, built with its own script, not part of the npm workspace.
- `apps/web` – Vite + React UI (light green-and-gold theme; palette variables in `packages/core/theme.css`, shared with the gateway monitor). Logic is in hooks; components only render.
- `config.json` – the starting location (Seattle), used until one is saved in Settings. It can also hold frost dates and the AI provider, never API keys. Anything saved in Settings takes precedence. To read the AI key from a variable other than `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, set `llm.apiKeyEnv` here.

## Security rules to keep
- **Changes from other sites:** with a login, `protect()` in `apps/server/src/auth.ts` requires the page's own origin. Without one, `crossSite()` there accepts changes only from ports 5173 and 5174 on this computer or from programs that send no `Origin`. So both dev servers use fixed ports, and no `GET` route may change anything.
- **Outgoing addresses** typed in Settings are checked with `apps/server/src/hosts.ts` (AI provider, ntfy) or `validateGatewayHost` (the gateway), and those requests don't follow redirects.
- **References:** use `StoredLink` in schemas, so an old profile with a bad link still loads, `badLinks` when saving one, and `safeHref` when showing a link.

## Commands
- `npm run dev:server` and `npm run dev:web` – the two halves of `npm start`, in separate terminals. The server restarts when its code changes.
- `npm run dev:monitor` – the gateway monitor on <http://localhost:5174>. It proxies `/api` to the server.
- `npm test` and `npm run typecheck`
