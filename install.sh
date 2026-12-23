#!/usr/bin/env bash
# Sets up Seedplan. Run it from a copy of the repo:
#   ./install.sh            on your own computer
#   ./install.sh --server   on a Linux home server, with nginx and systemd (docs/deploying.md)
#   ./install.sh --check    says what's installed and running, and changes nothing
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./install.sh
       ./install.sh --server [--hosts NAMES] [--dry-run | --yes]
       ./install.sh --check

  (no options)    install Seedplan to use on this computer
  --server        run it as a service behind nginx on this Linux server; asks before changing the system
  --hosts NAMES   with --server: the names and addresses you'll open it by, separated by commas
  --dry-run       with --server: show what would change, then stop. Doesn't use sudo
  --yes           with --server: don't ask, use the suggested answers
  --check         say whether Seedplan is installed and running here, and what to do next
EOF
}
say() { printf '\n%s\n' "$*"; }
die() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }

server='' hosts='' yes='' dry='' check=''
while [ $# -gt 0 ]; do
  case "$1" in
    --server) server=1 ;;
    --hosts) [ $# -ge 2 ] || { usage >&2; exit 2; }; hosts=$2; shift ;;
    --yes) yes=1 ;;
    --dry-run) dry=1 ;;
    --check) check=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done
if [ -z "$server" ] && [ -n "$hosts$yes$dry" ]; then usage >&2; exit 2; fi
if [ -n "$check" ] && [ -n "$server" ]; then usage >&2; exit 2; fi
if [ -n "$dry" ] && [ -n "$yes" ]; then usage >&2; exit 2; fi

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
cd "$repo"

[ "$(id -u)" -ne 0 ] || die "run this as your own user, not root or with sudo. It asks for sudo when it needs it."
if ! has node || ! has npm; then die "Seedplan needs Node.js 22.13 or later. Get it from https://nodejs.org, then run this again."; fi
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' ||
  die "Seedplan needs Node.js 22.13 or later, and this is $(node --version). Get a newer one from https://nodejs.org, then run this again."

[ -z "$check" ] || exec node scripts/check.mjs

if [ -z "$server" ]; then
  say "Installing what Seedplan needs…"
  npm ci --no-audit --no-fund
  say "Installed. To start Seedplan:

  npm start

Then open http://localhost:5173 and set your location under Settings → Location."
  exit 0
fi

# ---- Server ----
service=seedplan-api.service
unit_dir="$HOME/.config/systemd/user"
unit="$unit_dir/$service"
snippet=/etc/nginx/snippets/apps/seedplan.conf
include="include $snippet;"
site=/etc/nginx/sites-enabled/default

[ "$(uname -s)" = Linux ] || die "--server is for Linux with systemd and nginx. Run ./install.sh by itself to use Seedplan on this computer."
export PATH="$PATH:/usr/sbin:/sbin" # where Debian keeps nginx
for c in systemctl loginctl nginx sudo curl; do has "$c" || die "$c isn't installed. Install it, then run this again."; done
# These paths go into the service and nginx files, where a space or symbol would need quoting.
node_bin=$(node -p process.execPath)
for p in "$repo" "$node_bin"; do
  case "$p" in *[!A-Za-z0-9._/+-]*) die "this path has a space or symbol in it: $p. Move it somewhere simpler, such as /srv/seedplan." ;; esac
done
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" # not set after su
if systemctl --user is-active --quiet "$service"; then
  die "Seedplan is already running here. To update it, see \"Updating\" in docs/deploying.md. To set the password, run: npm run password"
fi
if node -e 'require("node:net").connect(8787, "127.0.0.1").on("connect", () => process.exit(0)).on("error", () => process.exit(1))'; then
  die "something else is already using port 8787, which Seedplan needs."
fi

if [ -e "$unit" ]; then
  [ -z "$hosts" ] || die "$unit already exists. Change SEEDPLAN_ALLOWED_HOSTS there, or delete the file, then run this again without --hosts."
else
  if [ -z "$hosts" ]; then
    name=$(uname -n); name=${name%%.*}
    # Which of our addresses faces the network. This only reads the routing table; nothing is sent.
    address=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' || true)
    hosts="$name.local,$name${address:+,$address}"
    if [ -z "$yes$dry" ] && [ -t 0 ]; then
      say "Which names and addresses will you type in a browser to reach this server? Any other is refused."
      read -r -p "Separate them with commas [$hosts]: " answer
      hosts=${answer:-$hosts}
    fi
  fi
  hosts=$(printf %s "$hosts" | tr -d ' ')
  case "$hosts" in ''|*[!A-Za-z0-9.,:_-]*) die "list only names or addresses separated by commas, such as garden.local,192.168.0.10 (no http://)." ;; esac
fi

if [ -n "$dry" ]; then
  nginx_conf=$(grep -Rhs '' /etc/nginx/nginx.conf /etc/nginx/conf.d /etc/nginx/sites-enabled || true)
else
  say "Checking nginx (sudo may ask for your password)…"
  sudo -v || die "this needs sudo. Run it in a terminal, where you can type your password."
  nginx_conf=$(sudo nginx -T 2>/dev/null) || die "nginx reports a problem with its settings. Run sudo nginx -t to see it, fix it, then run this again."
fi
nginx_user=$(awk '$1 == "user" { sub(/;.*/, "", $2); print $2; exit }' <<<"$nginx_conf")
if [ -z "$dry" ] && [ -n "$nginx_user" ] && ! sudo -u "$nginx_user" test -r "$repo/package.json"; then
  die "nginx (user $nginx_user) can't read files in $repo, probably because your home folder is private. Move the repo to /srv/seedplan and run this again from there."
fi

# Only Debian and Ubuntu's own default site is simple enough to edit safely.
nginx_plan=manual
if grep -qE "^[[:space:]]*include[[:space:]]+$snippet;" <<<"$nginx_conf"; then nginx_plan="done"
elif [ -f "$site" ] && [ "$(grep -cE '^[[:space:]]*server_name _;' "$site")" = 1 ]; then nginx_plan=edit; fi

say "This will:
  - build Seedplan in $repo
  - $([ -e "$unit" ] && echo "keep the service you already have, $unit" || echo "add a service, $unit")
  - $([ -e "$snippet" ] && echo "keep the nginx settings you already have, $snippet" || echo "add nginx settings, $snippet (sudo)")"
[ "$nginx_plan" != manual ] || echo "  - leave one line for you to add to your nginx server block"
[ "$nginx_plan" != edit ] || echo "  - add a line to nginx's default site that includes them, keeping a backup (sudo)"
echo "  - start Seedplan now and whenever the server starts (sudo)"
[ -e "$unit" ] || echo "It will answer only to: $hosts"
if [ -n "$dry" ]; then
  say "Nothing was changed. This didn't check whether nginx can read $repo; the install does that before it changes anything.
To go ahead, run this in a terminal:

  ./install.sh --server$([ -e "$unit" ] || echo " --hosts $hosts")"
  exit 0
fi
if [ -z "$yes" ]; then
  [ -t 0 ] || die "run this in a terminal, or add --yes."
  read -r -p "Go ahead? [y/N] " answer
  case "$answer" in [Yy]|[Yy][Ee][Ss]) ;; *) die "nothing was changed." ;; esac
fi

say "Building…"
npm ci --no-audit --no-fund
npm run build:deploy

if [ ! -e "$unit" ]; then
  mkdir -p "$unit_dir"
  cat > "$unit" <<EOF
[Unit]
Description=Seedplan API

[Service]
WorkingDirectory=$repo/apps/server
Environment=NODE_ENV=production
Environment=SEEDPLAN_ALLOWED_HOSTS=$hosts
ExecStart=$node_bin $repo/node_modules/tsx/dist/cli.mjs src/index.ts
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
fi

say "Setting up nginx…"
if [ ! -e "$snippet" ]; then
  sudo mkdir -p "$(dirname "$snippet")"
  sed "s|/srv/seedplan/|$repo/|g" deploy/nginx-seedplan.conf | sudo tee "$snippet" >/dev/null
fi
if [ "$nginx_plan" = edit ]; then
  real=$(readlink -f "$site")
  backup="$real.before-seedplan"
  sudo cp -p "$real" "$backup"
  sudo sed -i -E "s|^([[:space:]]*)server_name _;.*|&\n\1$include|" "$real"
  if ! sudo nginx -t; then
    sudo cp -p "$backup" "$real"
    die "nginx didn't accept the change, so its default site is back as it was."
  fi
else
  sudo nginx -t || die "nginx reports a problem with its settings (above). Fix it, then run this again."
fi
sudo systemctl reload-or-restart nginx

say "Starting Seedplan…"
sudo loginctl enable-linger "$(id -un)"
for _ in $(seq 20); do [ -S "$XDG_RUNTIME_DIR/bus" ] && break; sleep 0.5; done
systemctl --user daemon-reload
systemctl --user enable --now "$service"

base=http://localhost/seedplan
[ "$nginx_plan" != manual ] || base=http://127.0.0.1:8787
status=''
for _ in $(seq 30); do
  status=$(curl -fsS -m 5 "$base/api/auth/status" 2>/dev/null) && break
  sleep 1
done
case "$status" in
  *'"setUp":'*) ;;
  *) die "Seedplan didn't answer at $base. To see why: journalctl --user -u $service -n 30 --no-pager" ;;
esac

case "$status" in *'"setUp":false'*)
  if [ -t 0 ]; then
    say "Choose the password for signing in."
    npm run --silent password || say "No password yet. Nobody can sign in until you run: npm run password"
  else
    say "Nobody can sign in until you set a password. In a terminal, run: npm run password"
  fi ;;
esac

if [ "$nginx_plan" = manual ]; then
  say "Seedplan is running. One step is left: add this line inside your nginx server block, then run
sudo nginx -t && sudo systemctl reload nginx

    $include"
fi
first=$(sed -n 's/^Environment=SEEDPLAN_ALLOWED_HOSTS=\([^,]*\).*/\1/p' "$unit")
say "Open http://${first:-your-server.local}/seedplan/ and set your location under Settings → Location.
Before reaching it from outside your home, follow \"Putting it on the internet\" in docs/deploying.md."
