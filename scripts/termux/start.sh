#!/data/data/com.termux/files/usr/bin/sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REPO_DIR="$(CDPATH= cd -- "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_DIR"

if [ ! -f "$REPO_DIR/.env" ]; then
  echo "ERROR: .env not found in $REPO_DIR." >&2
  echo "Copy .env.example to .env and configure it first (or run scripts/termux/setup.sh)." >&2
  exit 1
fi

mkdir -p "$REPO_DIR/logs" "$REPO_DIR/data"

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock || echo "WARNING: Failed to acquire termux-wake-lock." >&2
fi

run_pm2() {
  if [ -n "${PREFIX:-}" ] && [ -f "$PREFIX/bin/pm2" ]; then
    node "$PREFIX/bin/pm2" "$@"
  else
    pm2 "$@"
  fi
}

run_pm2 startOrRestart ecosystem.termux.config.cjs --update-env
run_pm2 save
run_pm2 status nova-whatsapp

echo ""
echo "View logs with: pm2 logs nova-whatsapp --lines 40"
