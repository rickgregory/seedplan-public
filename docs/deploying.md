# Deploying to a home server

One way to run Seedplan on a Linux server on your home network, using nginx and systemd. The examples assume the repo is at `/srv/seedplan`, owned by your own user, and served at `http://your-server.local/seedplan/`; change these to suit.

A deployed Seedplan always asks for a login. On a home network it can run over plain HTTP; to reach it from anywhere else, follow [Putting it on the internet](#putting-it-on-the-internet) as well.

## First-time setup
Needs git, nginx and Node 22.13 or later on the server.

**With the install script:** it does the steps below, tells you what it will change, and asks before it starts. Run it as your own user, not with sudo:
```bash
sudo mkdir -p /srv/seedplan && sudo chown "$USER" /srv/seedplan
git clone https://github.com/rickgregory/seedplan-public.git /srv/seedplan
cd /srv/seedplan
./install.sh --server
```
Options:
- `--dry-run` shows what it would change, then stops.
- `--hosts NAMES` sets the names and addresses you'll open Seedplan by, separated by commas.
- `--yes` skips the questions and uses the suggested answers.

The script adds Seedplan to nginx's default site on Debian and Ubuntu. With any other nginx setup it gives you the one line to add yourself. Service and nginx files that already exist are left as they are.

**By hand:**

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
5. **Set the password**, as the same user the service runs as. Nobody can sign in until you do:
```bash
cd /srv/seedplan
npm run password
```
   If the service sets `SEEDPLAN_DB`, set it here too: the command prints the database it's using, and it must be the one the service uses.
6. **Open `http://your-server.local/seedplan/`**, sign in, and carry on from step 2 of [Setting it up](../README.md#setting-it-up). A page that loads but shows errors usually means the name you used isn't in `SEEDPLAN_ALLOWED_HOSTS`.

## Putting it on the internet
You need a domain name that points at your home, and to be able to forward ports on your router. The login is only as private as the connection, so Seedplan refuses visitors from outside your home network unless they come by HTTPS.

*These steps haven't been tried from start to finish on a real domain. If something doesn't match what you see, trust nginx's and Certbot's own instructions, and please open an issue.*

1. **Get it working at home first**, with a password of its own that you use nowhere else.
2. **Point the name at your home:** a DNS record for, say, `garden.example.com` with your public address (use your DNS provider's dynamic DNS if that address changes).
3. **Forward ports 80 and 443** on the router to the server, **and nothing else for Seedplan**. In particular never forward 8787 (the API), 8788 (the weather station receiver) or 51827 (Apple Home).
4. **Give the name its own nginx server block**, for example in `/etc/nginx/sites-available/garden`, linked from `sites-enabled`:
```nginx
server {
    listen 80;
    listen [::]:80;
    server_name garden.example.com;
    include /etc/nginx/snippets/apps/seedplan.conf;
}
```
5. **Get a certificate** with [Certbot](https://certbot.eff.org) and its nginx plugin. It adds HTTPS to that block, sends plain HTTP to it, and renews the certificate by itself:
```bash
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d garden.example.com
sudo certbot renew --dry-run
```
6. **Tell Seedplan the name:** add `garden.example.com` to `SEEDPLAN_ALLOWED_HOSTS` in the service file, then:
```bash
systemctl --user daemon-reload && systemctl --user restart seedplan-api.service
```
7. **Check it from outside**, on a phone with Wi-Fi turned off. `https://garden.example.com/seedplan/` should ask you to sign in, and `http://` should turn into `https://`.
8. **Then tell browsers to insist on HTTPS:** uncomment the `Strict-Transport-Security` line in `/etc/nginx/snippets/apps/seedplan.conf` and reload nginx. It covers everything on that host name for a year, so skip it if anything else there needs plain HTTP.
9. **Add a passkey** under **Settings → Login**, at the `https://` address. A passkey works only at the name where you added it.

**Before you leave it running:**
- [ ] Only 80 and 443 are forwarded, and the server's firewall doesn't let 8787 in.
- [ ] The password is long and used nowhere else.
- [ ] The server's own updates, nginx and Node install themselves or are on your calendar, and you update Seedplan now and then.
- [ ] Backups are kept somewhere other than the server. They hold any API keys saved in Settings and your Apple Home pairing keys, so keep them private.

**Another proxy (Caddy, Traefik, a tunnel)** works if it runs on the same computer as Seedplan and passes on the original `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`. Seedplan only believes those headers from its own computer, and refuses sign-ins without them. Let it wait several minutes for an answer, since AI lookups can take that long.

**"Seedplan needs HTTPS when it's reached from outside your home network"**, while you're at home, means your browser reached the server at a public address, often a public IPv6 one. Use the `https://` address, or the server's local name or IPv4 address.

## The login
- **Lost the password?** Run `npm run password` on the server again. It signs out every browser and keeps passkeys and access tokens.
- **Think someone got in?** `npm run password -- --revoke-all` removes every passkey and access token too. Then replace any API keys saved in Settings with your provider.
- **Failed sign-ins** are in the service's journal with the address they came from. After 5 from one address each further try has to wait, up to 15 minutes.
- **What it protects:** everything the API serves. The page itself (the app's code, with none of your data) loads for anyone.

## How it fits together
- **Web:** nginx serves the static build from `apps/web/dist/` (the gateway monitor is in `dist/monitor/`) at `/seedplan/` and proxies `/seedplan/api/` to the API on `127.0.0.1:8787` (`/etc/nginx/snippets/apps/seedplan.conf`).
- **API:** a *user-level* systemd service, `seedplan-api.service` (`~/.config/systemd/user/`), running `tsx src/index.ts` from `apps/server` with `NODE_ENV=production` and `SEEDPLAN_ALLOWED_HOSTS` set to the host names/addresses the site is reached by (otherwise the API's Host check returns 403 behind nginx). It restarts automatically and starts at boot (lingering is enabled). No sudo is needed to restart it.
- **Node:** 22.13 or later. Older versions have no `node:sqlite`, so check which Node both your shell and the service use.
- **Data:** the SQLite database lives at `apps/server/data/seedplan.db` and is *not* in git. Curated plant data reloads from `crops.json` / `varieties.json` on every start, but never overwrites profiles you've edited in the app. `water.json` and `hardiness.json` fill in watering needs and winter hardiness that a profile is missing.
- **Apple Home:** if you use it, the pairing keys are in `apps/server/data/homekit/`, also not in git. They go with the database: losing either means pairing again, so back up both.

**Web server config:** the nginx snippet is kept in [`deploy/nginx-seedplan.conf`](../deploy/nginx-seedplan.conf). It compresses the built JavaScript and CSS and lets browsers keep them. It only needs installing when that file changes, and it needs sudo (run on the server). Include it from your nginx `server` block:
```bash
mkdir -p ~/backups
cp /etc/nginx/snippets/apps/seedplan.conf ~/backups/seedplan.nginx.bak   # if it's already installed
sudo mkdir -p /etc/nginx/snippets/apps
sudo cp /srv/seedplan/deploy/nginx-seedplan.conf /etc/nginx/snippets/apps/seedplan.conf
sudo nginx -t && sudo systemctl reload nginx
```
If `nginx -t` reports a problem, copy the backup back; the running server is unchanged until a reload succeeds.

## Environment variables
None are needed on your own computer. Set them in the shell or the service file. API keys can also go in a file named `.env` in the repo root, one `NAME=value` per line (git ignores it). Keep that file private: `chmod 600 .env`.

| Variable | What it does |
|---|---|
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` | Key for the AI provider, if you'd rather not save it in Settings. A variable with another name is read only if `config.json` names it (see [AI features](../README.md#ai-features-and-choosing-the-provider)) |
| `SEEDPLAN_ALLOWED_HOSTS` | Names and addresses people use to reach a deployed Seedplan, separated by commas. Include the port only if it's part of the address, as in `your-server.local:8080`. Any other name gets a 403 |
| `SEEDPLAN_DB` | Use a different database file. Change the path in the backup command under [Updating](#updating) to match |
| `SEEDPLAN_HOMEKIT_DIR` | Keep the Apple Home pairing keys in a different folder, normally `apps/server/data/homekit`. Change it in the backup command too |
| `SEEDPLAN_API` | The Seedplan address `npm run packets` sends photos to |
| `SEEDPLAN_TOKEN` | Access token for `npm run packets`, if that Seedplan has a login |
| `PORT` | API port, normally 8787. The web app's proxy and the nginx example expect 8787, so change those too |

## Updating
**Coming from a version without a login?** After the update everyone is locked out until you run `npm run password` on the server. The Mac app and `npm run packets` then need an access token from **Settings → Login**. Install the new nginx snippet as well.

**Settings an update can affect:**
- An AI provider or ntfy server at a plain `http://` address outside your home network is no longer used until you change it to `https://`. **Settings** says so for the AI provider.
- An API key in a variable named only under **Settings → AI provider → Advanced** is no longer read. Use `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, or name the variable in `config.json`.
- If AI lookups stop after a minute with a 504 error, install the [nginx snippet](#how-it-fits-together) again. It now waits up to 10 minutes.

On the server:
```bash
cd /srv/seedplan
# 1. back up the database (safe while the service is running) and any Apple Home pairing keys
mkdir -p ~/backups && chmod 700 ~/backups   # private: backups hold API keys and pairing keys
node -e "const {DatabaseSync}=require('node:sqlite'); new DatabaseSync('apps/server/data/seedplan.db').exec(\"VACUUM INTO '$HOME/backups/seedplan-$(date +%Y%m%d-%H%M%S).db'\")"
if [ -d apps/server/data/homekit ]; then cp -a apps/server/data/homekit ~/backups/homekit-$(date +%Y%m%d-%H%M%S); fi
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
curl -s http://localhost/seedplan/api/auth/status                               # JSON with "required":true,"setUp":true
```
- A `status=143` line in the journal right after a restart is just the old process being stopped; it's normal.
- The static files go live at step 4 while the API still runs the old code until step 5, so do the two steps back to back.
- **Roll back:** `git checkout <previous-commit>`, repeat steps 4–5, and restore the database from `~/backups/` (stop the service, copy the backup over `apps/server/data/seedplan.db`, delete any `seedplan.db-wal`/`-shm` next to it, start the service) if a newer version changed it.
- **Restoring Apple Home:** if the pairing keys were lost, stop the service, copy the `homekit-…` backup to `apps/server/data/homekit`, restore the database saved with it, and start the service.
- **Weather station receiver:** it is off by default. If you enable it (Settings → Weather station) it opens port 8788, which nginx doesn't proxy. Allow that port in the server's firewall and point the gateway at the server's address.
