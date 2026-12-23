# Deploying to a home server

One way to run Seedplan on a Linux server on your home network, using nginx and systemd. The examples assume the repo is at `/srv/seedplan`, owned by your own user, and served at `http://your-server.local/seedplan/`; change these to suit.

**There is no login, so don't expose it to the internet.**

## First-time setup
Needs git, nginx and Node 22.13 or later on the server.

1. **Get the code and build it:**
```bash
sudo mkdir -p /srv/seedplan && sudo chown "$USER" /srv/seedplan
git clone https://github.com/rickgregory/seedplan-public.git /srv/seedplan
cd /srv/seedplan
npm install
npm run build:deploy
```
2. **Create the service** as `~/.config/systemd/user/seedplan-api.service`. Replace `/usr/bin/node` with what `command -v node` prints, and list every name or address you'll type in a browser to reach the server:
```ini
[Unit]
Description=Seedplan API

[Service]
WorkingDirectory=/srv/seedplan/apps/server
Environment=NODE_ENV=production
Environment=SEEDPLAN_ALLOWED_HOSTS=your-server.local,192.168.0.10
ExecStart=/usr/bin/node /srv/seedplan/node_modules/tsx/dist/cli.mjs src/index.ts
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```
3. **Start it, now and at every boot:**
```bash
sudo loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now seedplan-api.service
```
4. **Install the nginx snippet** (see *Web server config* below) and add `include /etc/nginx/snippets/apps/seedplan.conf;` inside your nginx `server` block. If the repo isn't at `/srv/seedplan`, change the paths in the snippet first.
5. **Open `http://your-server.local/seedplan/`** and carry on from step 2 of [Setting it up](../README.md#setting-it-up). A page that loads but shows errors usually means the name you used isn't in `SEEDPLAN_ALLOWED_HOSTS`.

## How it fits together
- **Web:** nginx serves the static build from `apps/web/dist/` (the gateway monitor is in `dist/monitor/`) at `/seedplan/` and proxies `/seedplan/api/` to the API on `127.0.0.1:8787` (`/etc/nginx/snippets/apps/seedplan.conf`).
- **API:** a *user-level* systemd service, `seedplan-api.service` (`~/.config/systemd/user/`), running `tsx src/index.ts` from `apps/server` with `NODE_ENV=production` and `SEEDPLAN_ALLOWED_HOSTS` set to the host names/addresses the site is reached by (otherwise the API's Host check returns 403 behind nginx). It restarts automatically and starts at boot (lingering is enabled). No sudo is needed to restart it.
- **Node:** 22.13 or later. Older versions have no `node:sqlite`, so check which Node both your shell and the service use.
- **Data:** the SQLite database lives at `apps/server/data/seedplan.db` and is *not* in git. Curated plant data reloads from `crops.json` / `varieties.json` on every start, but never overwrites profiles you've edited in the app.

**Web server config:** the nginx snippet is kept in [`deploy/nginx-seedplan.conf`](../deploy/nginx-seedplan.conf). It compresses the built JavaScript and CSS and lets browsers keep them. It only needs installing when that file changes, and it needs sudo (run on the server). Include it from your nginx `server` block:
```bash
mkdir -p ~/backups
cp /etc/nginx/snippets/apps/seedplan.conf ~/backups/seedplan.nginx.bak   # if it's already installed
sudo mkdir -p /etc/nginx/snippets/apps
sudo cp /srv/seedplan/deploy/nginx-seedplan.conf /etc/nginx/snippets/apps/seedplan.conf
sudo nginx -t && sudo systemctl reload nginx
```
If `nginx -t` reports a problem, copy the backup back; the running server is unchanged until a reload succeeds.

## Updating
On the server:
```bash
cd /srv/seedplan
# 1. back up the database (safe while the service is running)
mkdir -p ~/backups
node -e "const {DatabaseSync}=require('node:sqlite'); new DatabaseSync('apps/server/data/seedplan.db').exec(\"VACUUM INTO '$HOME/backups/seedplan-$(date +%Y%m%d-%H%M%S).db'\")"
# 2. get the code
git pull --ff-only
npm install
# 3. verify before touching the live service
npm test && npm run typecheck
# 4. build the web app and gateway monitor for the /seedplan/ path prefix
npm run build:deploy
# 5. restart the API (nginx serves the new static files immediately)
systemctl --user restart seedplan-api.service
```
Then check it:
```bash
systemctl --user is-active seedplan-api.service             # active
journalctl --user -u seedplan-api.service -n 20 --no-pager  # "seedplan server on http://127.0.0.1:8787"
curl -s -o /dev/null -w "%{http_code}\n" http://localhost/seedplan/            # 200
curl -s http://localhost/seedplan/api/plan | head -c 200                        # JSON
```
- A `status=143` line in the journal right after a restart is just the old process being stopped; it's normal.
- The static files go live at step 4 while the API still runs the old code until step 5, so do the two steps back to back.
- **Roll back:** `git checkout <previous-commit>`, repeat steps 4–5, and restore the database from `~/backups/` (stop the service, copy the backup over `apps/server/data/seedplan.db`, delete any `seedplan.db-wal`/`-shm` next to it, start the service) if a newer version changed it.
- **Weather station receiver:** it is off by default. If you enable it (Settings → Weather station) it opens port 8788, which nginx doesn't proxy. Allow that port in the server's firewall and point the gateway at the server's address.
