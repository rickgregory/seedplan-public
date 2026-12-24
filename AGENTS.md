# Instructions for AI agents

Seedplan is a garden planner that runs on the user's own computer or home server. It can also open real irrigation valves. For anything not covered here, see [README.md](README.md), [docs/deploying.md](docs/deploying.md) and, for the code, [docs/development.md](docs/development.md).

## Setting it up
Run `./install.sh --check` first, and again whenever something looks wrong. It changes nothing, says what to do next, and exits 1 if there's a problem.

**On the user's own computer** (the default; choose this unless they ask for a server):
1. `./install.sh` (on Windows, `npm install`). It needs Node.js 22.13 or later. If Node is missing or too old, ask before installing it.
2. `npm start` in the background: it runs until it's stopped. It needs ports 8787 and 5173, and they can't be changed.
3. `./install.sh --check` should end with "Seedplan is ready" (on Windows, `node scripts/check.mjs`).
4. Send the user to <http://localhost:5173> to set their location under **Settings → Location**. Every date is for Seattle until they do.

**On a Linux home server** (only when asked; needs nginx and systemd):
1. Clone to `/srv/seedplan`. nginx usually can't read a home folder.
2. `./install.sh --server --dry-run`, and show the user the list of changes and the names it will answer to.
3. Have the user run `./install.sh --server --hosts …` in their own terminal. It asks for their sudo password, their approval and a new login password. Use `--yes` only after they've approved the dry run's list.
4. `./install.sh --check` should end with "Seedplan is running."

To update a server, follow "Updating" in [docs/deploying.md](docs/deploying.md). It backs up the database first.

## Leave to the user
- **Passwords:** `npm run password` needs a real terminal. Don't choose, type or ask for the password.
- **Access tokens:** on a copy with a login, `npm run packets` and the Mac app each need one. The user creates it under **Settings → Login** and enters it themselves; don't ask for it in the chat.
- **API keys:** they go in **Settings** or in `.env`, never in `config.json`, a commit or the chat. The planner, weather and garden map need none.
- **Opening it to the internet:** router ports, DNS and certificates.

## Never
- Forward or open port 8787, or make the API listen on anything but `127.0.0.1`.
- Use `npm start`, `npm run dev:server` or `--local` on a server to get around the login.
- Delete, replace or commit `apps/server/data/seedplan.db`. It holds all the user's data.
- Delete, replace or commit `apps/server/data/homekit/`. It holds the Apple Home pairing keys, and losing them means pairing again.
- Start watering, or turn on automatic watering, unless the user asks for exactly that.

## Changing the code
- `packages/core`: planting, weather and watering logic, which does no I/O, and the API client (`api-client.ts`). `apps/server`: the Fastify API and SQLite. `apps/web`: the React app. `apps/monitor`: the gateway monitor. `apps/tent-mac`: a Swift menu bar app, built separately.
- Tests sit beside the code as `*.test.ts`. Before you finish, run `npm run typecheck`, `npm test` and `npm run build:deploy`.
- To try changes without touching the user's data, set `SEEDPLAN_DB` to a temporary file.
